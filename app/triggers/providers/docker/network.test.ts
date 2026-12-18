import Dockerode from 'dockerode';
import { Logger } from 'pino';
import {
    buildHelperNetworkAndHostConfig,
    buildMultiNetworkFallbackPlan,
    createContainerWithMultiNetworkFallback,
    getEndpointIPv4Address,
    isDockerGeneratedMacAddress,
    resolveTlsCertBinds,
    sanitizeEndpointConfig,
    sanitizeHelperEndpointConfig,
    shouldForwardMacAddress,
} from './network';

const createMockLog = (): Logger =>
    ({
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    }) as unknown as Logger;

describe('docker network helpers', () => {
    describe('MAC and IP helpers', () => {
        test('getEndpointIPv4Address returns IPAddress, falls back to IPAMConfig, or undefined', () => {
            expect(getEndpointIPv4Address(undefined)).toBeUndefined();
            expect(getEndpointIPv4Address(null)).toBeUndefined();
            expect(
                getEndpointIPv4Address({
                    IPAddress: '172.18.0.5',
                    IPAMConfig: { IPv4Address: '172.18.0.9' },
                }),
            ).toBe('172.18.0.5');
            expect(
                getEndpointIPv4Address({
                    IPAddress: '',
                    IPAMConfig: { IPv4Address: '172.18.0.9' },
                }),
            ).toBe('172.18.0.9');
        });

        test('isDockerGeneratedMacAddress and shouldForwardMacAddress evaluate derived MACs', () => {
            expect(
                isDockerGeneratedMacAddress('02:42:ac:12:00:05', '172.18.0.5'),
            ).toBe(true);
            expect(
                isDockerGeneratedMacAddress('de:ad:be:ef:00:01', '172.18.0.5'),
            ).toBe(false);
            expect(
                isDockerGeneratedMacAddress('02:42:ac:12:00:05', '999.0.0.1'),
            ).toBe(false);
            expect(
                shouldForwardMacAddress('de:ad:be:ef:00:01', '172.18.0.5'),
            ).toBe(true);
            expect(
                shouldForwardMacAddress('02:42:ac:12:00:05', '172.18.0.5'),
            ).toBe(false);
        });
    });

    describe('sanitizeEndpointConfig and sanitizeHelperEndpointConfig', () => {
        test('sanitizeEndpointConfig preserves LinkLocalIPs, DriverOpts, Links, IPAMConfig, custom MAC, and non-id aliases', () => {
            const sanitized = sanitizeEndpointConfig(
                {
                    IPAMConfig: { IPv4Address: '172.20.0.10' },
                    Links: ['db:db'],
                    DriverOpts: { opt: 'val' },
                    MacAddress: 'de:ad:be:ef:00:01',
                    Aliases: ['abcdef123456', 'wud'],
                    LinkLocalIPs: ['169.254.0.1'],
                } as Dockerode.EndpointSettings,
                'abcdef1234567890',
            ) as Dockerode.EndpointSettings & { LinkLocalIPs?: string[] };

            expect(sanitized).toEqual({
                IPAMConfig: { IPv4Address: '172.20.0.10' },
                Links: ['db:db'],
                DriverOpts: { opt: 'val' },
                MacAddress: 'de:ad:be:ef:00:01',
                Aliases: ['wud'],
                LinkLocalIPs: ['169.254.0.1'],
            });
        });

        test('sanitizeHelperEndpointConfig strips IPAMConfig, MacAddress, LinkLocalIPs, and Aliases while keeping Links and DriverOpts', () => {
            const sanitized = sanitizeHelperEndpointConfig(
                {
                    IPAMConfig: { IPv4Address: '172.20.0.10' },
                    Links: ['proxy:proxy'],
                    DriverOpts: { mtu: '1500' },
                    MacAddress: 'de:ad:be:ef:00:01',
                    Aliases: ['wud', 'abcdef123456'],
                    LinkLocalIPs: ['169.254.0.1'],
                } as Dockerode.EndpointSettings,
                'abcdef1234567890',
            );

            expect(sanitized).toEqual({
                Links: ['proxy:proxy'],
                DriverOpts: { mtu: '1500' },
            });
        });

        test('sanitizeHelperEndpointConfig returns empty object when endpointConfig is undefined', () => {
            expect(sanitizeHelperEndpointConfig(undefined, 'id')).toEqual({});
        });
    });

    describe('buildMultiNetworkFallbackPlan', () => {
        test('returns null when EndpointsConfig is missing or has at most one network', () => {
            expect(buildMultiNetworkFallbackPlan({}, 'id')).toBeNull();
            expect(
                buildMultiNetworkFallbackPlan(
                    {
                        NetworkingConfig: {
                            EndpointsConfig: { only_net: {} },
                        },
                    },
                    'id',
                ),
            ).toBeNull();
        });

        test('prefers bridge when NetworkMode is default and bridge is present', () => {
            const plan = buildMultiNetworkFallbackPlan(
                {
                    HostConfig: { NetworkMode: 'default' },
                    NetworkingConfig: {
                        EndpointsConfig: {
                            proxy_net: { Aliases: ['app'] },
                            bridge: { Aliases: ['bridge-alias'] },
                            extra_net: {},
                        },
                    },
                },
                'container-1234',
            );

            expect(plan).not.toBeNull();
            expect(plan?.primaryNetwork).toBe('bridge');
            expect(plan?.secondaryNetworks.map((n) => n.networkName)).toEqual([
                'proxy_net',
                'extra_net',
            ]);
        });

        test('falls back to first network when NetworkMode is default and bridge is absent', () => {
            const plan = buildMultiNetworkFallbackPlan(
                {
                    HostConfig: { NetworkMode: 'default' },
                    NetworkingConfig: {
                        EndpointsConfig: {
                            net_alpha: { Aliases: ['alpha'] },
                            net_beta: { Aliases: ['beta'] },
                        },
                    },
                },
                'container-1234',
            );

            expect(plan?.primaryNetwork).toBe('net_alpha');
            expect(plan?.secondaryNetworks.map((n) => n.networkName)).toEqual([
                'net_beta',
            ]);
        });
    });

    describe('createContainerWithMultiNetworkFallback', () => {
        test('aligns primary HostConfig.NetworkMode when NetworkMode is default and bridge is absent', async () => {
            const log = createMockLog();
            const originalHostConfig = { NetworkMode: 'default' };
            const createContainerMock = jest
                .fn()
                .mockRejectedValueOnce(
                    new Error(
                        'Container cannot be connected to network endpoints',
                    ),
                )
                .mockResolvedValueOnce({
                    id: 'new-id',
                    remove: jest.fn(),
                });
            const connectMock = jest.fn().mockResolvedValue(undefined);
            const dockerApi = {
                createContainer: createContainerMock,
                getNetwork: jest.fn(() => ({ connect: connectMock })),
            } as unknown as Dockerode;

            const container = await createContainerWithMultiNetworkFallback(
                dockerApi,
                {
                    Image: 'getwud/wud:latest',
                    HostConfig: originalHostConfig,
                    NetworkingConfig: {
                        EndpointsConfig: {
                            net_a: {},
                            net_b: {},
                        },
                    },
                },
                { Id: 'old-id' },
                'wud-self-update',
                log,
                { multinetworkfallback: true },
            );

            expect(container.id).toBe('new-id');
            expect(originalHostConfig.NetworkMode).toBe('default');
            expect(
                createContainerMock.mock.calls[1][0].HostConfig?.NetworkMode,
            ).toBe('net_a');
            expect(
                Object.keys(
                    createContainerMock.mock.calls[1][0].NetworkingConfig
                        ?.EndpointsConfig ?? {},
                ),
            ).toEqual(['net_a']);
            expect(connectMock).toHaveBeenCalledWith({
                Container: 'new-id',
                EndpointConfig: {},
            });
        });

        test('keeps HostConfig.NetworkMode as default when bridge is present', async () => {
            const log = createMockLog();
            const createContainerMock = jest
                .fn()
                .mockRejectedValueOnce(
                    new Error(
                        'Container cannot be connected to network endpoints',
                    ),
                )
                .mockResolvedValueOnce({ id: 'new-id' });
            const connectMock = jest.fn().mockResolvedValue(undefined);
            const dockerApi = {
                createContainer: createContainerMock,
                getNetwork: jest.fn(() => ({ connect: connectMock })),
            } as unknown as Dockerode;

            await createContainerWithMultiNetworkFallback(
                dockerApi,
                {
                    HostConfig: { NetworkMode: 'default' },
                    NetworkingConfig: {
                        EndpointsConfig: {
                            net_a: {},
                            bridge: {},
                        },
                    },
                },
                { Id: 'old-id' },
                'wud-self-update',
                log,
                { multinetworkfallback: true },
            );

            expect(
                createContainerMock.mock.calls[1][0].HostConfig?.NetworkMode,
            ).toBe('default');
            expect(
                Object.keys(
                    createContainerMock.mock.calls[1][0].NetworkingConfig
                        ?.EndpointsConfig ?? {},
                ),
            ).toEqual(['bridge']);
        });

        test('cleans up partially created container when cleanupOnFailure is true and secondary connect fails', async () => {
            const log = createMockLog();
            const removeMock = jest.fn().mockResolvedValue(undefined);
            const createContainerMock = jest
                .fn()
                .mockRejectedValueOnce(
                    new Error(
                        'Container cannot be connected to network endpoints',
                    ),
                )
                .mockResolvedValueOnce({
                    id: 'partial-id',
                    remove: removeMock,
                });
            const dockerApi = {
                createContainer: createContainerMock,
                getNetwork: jest.fn(() => ({
                    connect: jest
                        .fn()
                        .mockRejectedValue(new Error('network connect boom')),
                })),
            } as unknown as Dockerode;

            await expect(
                createContainerWithMultiNetworkFallback(
                    dockerApi,
                    {
                        HostConfig: { NetworkMode: 'net_a' },
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {}, net_b: {} },
                        },
                    },
                    { Id: 'old-id' },
                    'wud-self-update',
                    log,
                    { multinetworkfallback: true, cleanupOnFailure: true },
                ),
            ).rejects.toThrow('network connect boom');

            expect(removeMock).toHaveBeenCalledWith({ force: true });
        });

        test('still rethrows connectError if cleanupOnFailure remove rejects or remove is missing', async () => {
            const log = createMockLog();
            const removeMock = jest
                .fn()
                .mockRejectedValue(new Error('remove failed'));
            const createContainerMock = jest
                .fn()
                .mockRejectedValueOnce(
                    new Error(
                        'Container cannot be connected to network endpoints',
                    ),
                )
                .mockResolvedValueOnce({
                    id: 'partial-id',
                    remove: removeMock,
                })
                .mockRejectedValueOnce(
                    new Error(
                        'Container cannot be connected to network endpoints',
                    ),
                )
                .mockResolvedValueOnce({
                    id: 'partial-id-2',
                });
            const dockerApi = {
                createContainer: createContainerMock,
                getNetwork: jest.fn(() => ({
                    connect: jest
                        .fn()
                        .mockRejectedValue(new Error('connect failed')),
                })),
            } as unknown as Dockerode;

            await expect(
                createContainerWithMultiNetworkFallback(
                    dockerApi,
                    {
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {}, net_b: {} },
                        },
                    },
                    { Id: 'old-id' },
                    'wud-self-update',
                    log,
                    { multinetworkfallback: true, cleanupOnFailure: true },
                ),
            ).rejects.toThrow('connect failed');
            expect(removeMock).toHaveBeenCalledWith({ force: true });
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining('Unable to clean up'),
            );

            await expect(
                createContainerWithMultiNetworkFallback(
                    dockerApi,
                    {
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {}, net_b: {} },
                        },
                    },
                    { Id: 'old-id' },
                    'wud-self-update',
                    log,
                    { multinetworkfallback: true, cleanupOnFailure: true },
                ),
            ).rejects.toThrow('connect failed');
        });

        test('rethrows primary create failure and single-network errors without fallback', async () => {
            const log = createMockLog();
            const dockerApiPrimaryFail = {
                createContainer: jest
                    .fn()
                    .mockRejectedValueOnce(
                        new Error(
                            'Container cannot be connected to network endpoints',
                        ),
                    )
                    .mockRejectedValueOnce(new Error('primary failed')),
            } as unknown as Dockerode;

            await expect(
                createContainerWithMultiNetworkFallback(
                    dockerApiPrimaryFail,
                    {
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {}, net_b: {} },
                        },
                    },
                    { Id: 'old-id' },
                    'wud-self-update',
                    log,
                    { multinetworkfallback: true },
                ),
            ).rejects.toThrow('primary failed');

            const dockerApiSingleNet = {
                createContainer: jest
                    .fn()
                    .mockRejectedValue(
                        new Error(
                            'Container cannot be connected to network endpoints',
                        ),
                    ),
            } as unknown as Dockerode;

            await expect(
                createContainerWithMultiNetworkFallback(
                    dockerApiSingleNet,
                    {
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {} },
                        },
                    },
                    { Id: 'old-id' },
                    'wud-self-update',
                    log,
                    { multinetworkfallback: true },
                ),
            ).rejects.toThrow(
                'Container cannot be connected to network endpoints',
            );
        });
    });

    describe('buildHelperNetworkAndHostConfig', () => {
        test('copies NetworkMode, non-empty DNS/ExtraHosts, and sanitized EndpointsConfig for bridge/custom networks', () => {
            const baseHostConfig: Dockerode.HostConfig = {
                AutoRemove: false,
                RestartPolicy: { Name: 'no' },
            };

            const result = buildHelperNetworkAndHostConfig(
                {
                    Id: 'abcdef1234567890',
                    HostConfig: {
                        NetworkMode: 'socket_proxy_net',
                        ExtraHosts: ['socket-proxy:10.0.0.5'],
                        Dns: ['1.1.1.1'],
                        DnsOptions: ['ndots:2'],
                        DnsSearch: ['internal.lan'],
                    } as Dockerode.HostConfig,
                    NetworkSettings: {
                        Networks: {
                            socket_proxy_net: {
                                IPAMConfig: { IPv4Address: '172.30.0.2' },
                                MacAddress: 'de:ad:be:ef:00:01',
                                Aliases: ['wud', 'abcdef123456'],
                                Links: ['proxy:proxy'],
                                DriverOpts: { com: '1' },
                                LinkLocalIPs: ['169.254.1.1'],
                            },
                        },
                    } as unknown as Dockerode.ContainerInspectInfo['NetworkSettings'],
                },
                baseHostConfig,
            );

            expect(baseHostConfig.NetworkMode).toBeUndefined();
            expect(result.HostConfig).toEqual({
                AutoRemove: false,
                RestartPolicy: { Name: 'no' },
                NetworkMode: 'socket_proxy_net',
                ExtraHosts: ['socket-proxy:10.0.0.5'],
                Dns: ['1.1.1.1'],
                DnsOptions: ['ndots:2'],
                DnsSearch: ['internal.lan'],
            });
            expect(result.NetworkingConfig).toEqual({
                EndpointsConfig: {
                    socket_proxy_net: {
                        Links: ['proxy:proxy'],
                        DriverOpts: { com: '1' },
                    },
                },
            });
        });

        test('copies ExtraHosts and DNS in host mode while omitting NetworkingConfig', () => {
            const result = buildHelperNetworkAndHostConfig(
                {
                    Id: 'wud-id',
                    HostConfig: {
                        NetworkMode: 'host',
                        ExtraHosts: ['docker-proxy:127.0.0.1'],
                        Dns: ['9.9.9.9'],
                        DnsOptions: [],
                        DnsSearch: [],
                    } as Dockerode.HostConfig,
                    NetworkSettings: {
                        Networks: {
                            host: {},
                        },
                    } as unknown as Dockerode.ContainerInspectInfo['NetworkSettings'],
                },
                { AutoRemove: false },
            );

            expect(result.HostConfig).toEqual({
                AutoRemove: false,
                NetworkMode: 'host',
                ExtraHosts: ['docker-proxy:127.0.0.1'],
                Dns: ['9.9.9.9'],
            });
            expect(result.NetworkingConfig).toBeUndefined();
        });

        test.each(['none', 'container:other', 'service:socket-proxy'])(
            'skips ExtraHosts, DNS settings, and NetworkingConfig when NetworkMode is %s',
            (networkMode) => {
                const result = buildHelperNetworkAndHostConfig(
                    {
                        Id: 'wud-id',
                        HostConfig: {
                            NetworkMode: networkMode,
                            ExtraHosts: ['a:1.2.3.4'],
                            Dns: ['8.8.8.8'],
                            DnsOptions: ['edns0'],
                            DnsSearch: ['corp.local'],
                        } as Dockerode.HostConfig,
                        NetworkSettings: {
                            Networks: {
                                should_be_ignored: {},
                            },
                        } as unknown as Dockerode.ContainerInspectInfo['NetworkSettings'],
                    },
                    { AutoRemove: false },
                );

                expect(result.HostConfig).toEqual({
                    AutoRemove: false,
                    NetworkMode: networkMode,
                });
                expect(result.NetworkingConfig).toBeUndefined();
            },
        );
    });

    describe('resolveTlsCertBinds', () => {
        test('resolves deduplicated :ro binds from Mounts using longest prefix match', () => {
            const log = createMockLog();
            const binds = resolveTlsCertBinds(
                {
                    Mounts: [
                        {
                            Type: 'bind',
                            Source: '/srv/wrong',
                            Destination: '/cert',
                            Mode: 'ro',
                            RW: false,
                            Propagation: 'rprivate',
                        },
                        {
                            Type: 'bind',
                            Source: '/srv/docker/certs',
                            Destination: '/certs/',
                            Mode: 'rw',
                            RW: true,
                            Propagation: 'rprivate',
                        },
                        {
                            Type: 'bind',
                            Source: '/srv/docker/override-key.pem',
                            Destination: '/certs/client/key.pem',
                            Mode: 'ro',
                            RW: false,
                            Propagation: 'rprivate',
                        },
                    ],
                },
                {
                    cafile: '/certs/ca.pem',
                    certfile: '/certs/../certs/cert.pem',
                    keyfile: '/certs/client/key.pem',
                },
                log,
            );

            expect(binds).toEqual([
                '/srv/docker/certs:/certs:ro',
                '/srv/docker/override-key.pem:/certs/client/key.pem:ro',
            ]);
            expect(log.warn).not.toHaveBeenCalled();
        });

        test('supports volume mounts and warns without failing on tmpfs mounts', () => {
            const log = createMockLog();
            const binds = resolveTlsCertBinds(
                {
                    Mounts: [
                        {
                            Type: 'volume',
                            Name: 'wud-ca-vol',
                            Source: '/var/lib/docker/volumes/wud-ca-vol/_data',
                            Destination: '/ca',
                            Mode: '',
                            RW: false,
                            Propagation: '',
                        },
                        {
                            Type: 'tmpfs',
                            Source: '',
                            Destination: '/run/secrets',
                            Mode: '',
                            RW: false,
                            Propagation: '',
                        },
                    ],
                },
                {
                    cafile: '/ca/ca.pem',
                    keyfile: '/run/secrets/key.pem',
                },
                log,
            );

            expect(binds).toEqual(['wud-ca-vol:/ca:ro']);
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining('tmpfs'),
            );
        });

        test('falls back to HostConfig.Mounts and HostConfig.Binds and never fails for baked certs', () => {
            const log = createMockLog();
            const binds = resolveTlsCertBinds(
                {
                    Mounts: [],
                    HostConfig: {
                        Mounts: [
                            {
                                Type: 'bind',
                                Source: '/host/ca-dir',
                                Target: '/etc/ssl/ca',
                            },
                            {
                                Type: 'tmpfs',
                                Source: '',
                                Target: '/tmp/tls',
                            },
                        ],
                        Binds: [
                            '/host/client:/etc/ssl/client:rw',
                            'C:\\certs:/win-certs:ro',
                        ],
                    } as Dockerode.HostConfig,
                },
                {
                    cafile: '/etc/ssl/ca/ca.pem',
                    certfile: '/etc/ssl/client/cert.pem',
                    keyfile: '/tmp/tls/key.pem',
                },
                log,
            );

            expect(binds).toEqual([
                '/host/ca-dir:/etc/ssl/ca:ro',
                '/host/client:/etc/ssl/client:ro',
            ]);
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining('tmpfs'),
            );

            const windowsAndBaked = resolveTlsCertBinds(
                {
                    HostConfig: {
                        Binds: ['C:\\certs:/win-certs:rw', 'invalidbind'],
                    } as Dockerode.HostConfig,
                },
                {
                    cafile: '/win-certs/ca.pem',
                    certfile: '/baked/in/image/cert.pem',
                },
                log,
            );
            expect(windowsAndBaked).toEqual(['C:\\certs:/win-certs:ro']);
            expect(resolveTlsCertBinds(undefined, {}, log)).toEqual([]);
        });
    });
});
