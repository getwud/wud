// @ts-nocheck
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    SELF_CONTAINER_ID_ENV,
    SELF_UPDATE_HELPER_NAME,
    SELF_UPDATE_PAYLOAD_ENV,
    SELF_UPDATE_PRUNE_LABEL,
    buildDockerOptionsFromPayload,
    buildTemporaryName,
    cleanupSelfUpdateHelper,
    getSelfContainerId,
    isRunningInContainer,
    isSelfContainer,
    readSelfUpdatePayload,
    runSelfUpdate,
    waitForHealthy,
} from './self';

const log = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
};

const FULL_ID =
    'd0478132ffc6a663a7e239467824ab14606cbd09039dbfed2403030187433c4d';
const SHORT_ID = FULL_ID.substring(0, 12);

const mountInfoWithId = (id) =>
    `571 covered /etc/hostname rw - ext4 /dev/sdc rw
572 covered /var/lib/docker/containers/${id}/hostname /etc/hostname rw - ext4 /dev/sdc rw`;

const dockerApiWithContainers = (containersById) => ({
    getContainer: (id) => {
        const container = containersById[id];
        if (!container) {
            return {
                inspect: () =>
                    Promise.reject(new Error(`No such container: ${id}`)),
            };
        }
        return container;
    },
});

describe('getSelfContainerId', () => {
    test('should return the explicitly declared container id', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            { [SELF_CONTAINER_ID_ENV]: FULL_ID },
            () => {
                throw new Error('mountinfo should not be read');
            },
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should accept a short declared container id', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            { [SELF_CONTAINER_ID_ENV]: SHORT_ID },
            () => '',
        );
        expect(id).toEqual(SHORT_ID);
    });

    test('should ignore a malformed declared container id and fall back to mountinfo', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            { [SELF_CONTAINER_ID_ENV]: 'not-a-container-id' },
            () => mountInfoWithId(FULL_ID),
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should resolve the container id from mountinfo', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () => mountInfoWithId(FULL_ID),
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should resolve the container id from mountinfo with a custom data-root', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () =>
                `572 covered /data/docker/containers/${FULL_ID}/hosts /etc/hosts rw - ext4 /dev/sdc rw`,
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should fall back to a hostname that resolves to a live container', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({
                [SHORT_ID]: {
                    inspect: () => Promise.resolve({ Id: FULL_ID }),
                },
            }),
            log,
            { HOSTNAME: SHORT_ID },
            () => 'no container id here',
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should reject a stale hostname pointing at a removed container', async () => {
        // The docker trigger clones Config.Hostname onto replacements, so a
        // container WUD already recreated carries the previous container's id.
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            { HOSTNAME: 'edbd3f68039d' },
            () => 'no container id here',
        );
        expect(id).toBeUndefined();
    });

    test('should reject a hostname resolving to a different container', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({
                abcdefabcdef: {
                    inspect: () =>
                        Promise.resolve({ Id: `999${FULL_ID.substring(3)}` }),
                },
            }),
            log,
            { HOSTNAME: 'abcdefabcdef' },
            () => 'no container id here',
        );
        expect(id).toBeUndefined();
    });

    test('should ignore a non hex hostname', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({
                plexserver: {
                    inspect: () => Promise.resolve({ Id: FULL_ID }),
                },
            }),
            log,
            { HOSTNAME: 'plexserver' },
            () => 'no container id here',
        );
        expect(id).toBeUndefined();
    });

    test('should return undefined when not running in a container', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () => {
                throw new Error('ENOENT');
            },
            () => {
                throw new Error('ENOENT');
            },
        );
        expect(id).toBeUndefined();
    });

    test('should resolve container id from Podman overlay-containers mountinfo', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () =>
                `123 120 0:42 / / var/lib/containers/storage/overlay-containers/${FULL_ID}/userdata/hosts rw`,
            () => '0::/',
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should resolve container id from cgroup v1 docker path', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () => 'no match',
            () => `12:memory:/docker/${FULL_ID}\n11:cpu:/docker/${FULL_ID}`,
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should resolve container id from cgroup v2 systemd docker scope', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () => 'no match',
            () => `0::/system.slice/docker-${FULL_ID}.scope\n`,
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should resolve container id from Podman libpod cgroup scope', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () => 'no match',
            () =>
                `0::/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-${FULL_ID}.scope/container\n`,
        );
        expect(id).toEqual(FULL_ID);
    });

    test('should resolve container id from Kubernetes cri-containerd cgroup scope', async () => {
        const id = await getSelfContainerId(
            dockerApiWithContainers({}),
            log,
            {},
            () => 'no match',
            () =>
                `0::/kubepods.slice/kubepods-burstable.slice/cri-containerd-${FULL_ID}.scope\n`,
        );
        expect(id).toEqual(FULL_ID);
    });
});

describe('isRunningInContainer', () => {
    test('returns true when /.dockerenv exists', () => {
        expect(
            isRunningInContainer(
                (p) => p === '/.dockerenv',
                () => '',
                () => '',
            ),
        ).toBe(true);
    });

    test('returns true when /run/.containerenv exists (Podman)', () => {
        expect(
            isRunningInContainer(
                (p) => p === '/run/.containerenv',
                () => '',
                () => '',
            ),
        ).toBe(true);
    });

    test('returns true when /proc/self/cgroup contains container markers', () => {
        expect(
            isRunningInContainer(
                () => false,
                () => `0::/system.slice/libpod-${FULL_ID}.scope`,
                () => '',
            ),
        ).toBe(true);
    });

    test('returns true when /proc/self/mountinfo contains container mount paths', () => {
        expect(
            isRunningInContainer(
                () => false,
                () => '0::/',
                () => mountInfoWithId(FULL_ID),
            ),
        ).toBe(true);
    });

    test('returns false on bare metal when no container indicators exist', () => {
        expect(
            isRunningInContainer(
                () => false,
                () => '0::/user.slice/user-1000.slice/session-1.scope',
                () => '29 1 8:1 / / rw - ext4 /dev/sda1 rw',
            ),
        ).toBe(false);
    });

    test('returns false safely when proc files throw', () => {
        expect(
            isRunningInContainer(
                () => {
                    throw new Error('EACCES');
                },
                () => {
                    throw new Error('ENOENT');
                },
                () => {
                    throw new Error('ENOENT');
                },
            ),
        ).toBe(false);
    });

    test('evaluates default filesystem readers without throwing', () => {
        expect(typeof isRunningInContainer()).toBe('boolean');
    });
});

describe('isSelfContainer', () => {
    test('should match identical ids', () => {
        expect(isSelfContainer(FULL_ID, FULL_ID)).toBe(true);
    });

    test('should match a full id against a short id', () => {
        expect(isSelfContainer(FULL_ID, SHORT_ID)).toBe(true);
    });

    test('should match a short id against a full id', () => {
        expect(isSelfContainer(SHORT_ID, FULL_ID)).toBe(true);
    });

    test('should not match different ids', () => {
        expect(isSelfContainer(FULL_ID, `999${FULL_ID.substring(3)}`)).toBe(
            false,
        );
    });

    test('should not match when the self id is unknown', () => {
        expect(isSelfContainer(FULL_ID, undefined)).toBe(false);
    });

    test('should not match when containerId is undefined', () => {
        expect(isSelfContainer(undefined, FULL_ID)).toBe(false);
    });
});

describe('buildTemporaryName', () => {
    test('should keep the original name as a prefix', () => {
        expect(buildTemporaryName('wud')).toMatch(/^wud-wud-self-update-\d+$/);
    });
});

describe('waitForHealthy', () => {
    test('should return true when the container reports healthy', async () => {
        const container = {
            inspect: () =>
                Promise.resolve({
                    State: { Running: true, Health: { Status: 'healthy' } },
                }),
        };
        expect(await waitForHealthy(container, 5000, log)).toBe(true);
    });

    test('should return false when the container reports unhealthy', async () => {
        const container = {
            inspect: () =>
                Promise.resolve({
                    State: { Running: true, Health: { Status: 'unhealthy' } },
                }),
        };
        expect(await waitForHealthy(container, 5000, log)).toBe(false);
    });

    test('should return false when the container is not running', async () => {
        const container = {
            inspect: () => Promise.resolve({ State: { Running: false } }),
        };
        expect(await waitForHealthy(container, 5000, log)).toBe(false);
    });

    test('should return true when there is no healthcheck and the container stays up', async () => {
        const container = {
            inspect: () => Promise.resolve({ State: { Running: true } }),
        };
        expect(await waitForHealthy(container, 50, log)).toBe(true);
    });

    test('should return false when there is no healthcheck and the container died', async () => {
        let call = 0;
        const container = {
            inspect: () => {
                call += 1;
                return Promise.resolve({ State: { Running: call === 1 } });
            },
        };
        expect(await waitForHealthy(container, 50, log)).toBe(false);
    });

    test('should return false when inspect fails', async () => {
        const container = {
            inspect: () => Promise.reject(new Error('gone')),
        };
        expect(await waitForHealthy(container, 50, log)).toBe(false);
    });

    test('should return false when the container never becomes healthy', async () => {
        const container = {
            inspect: () =>
                Promise.resolve({
                    State: { Running: true, Health: { Status: 'starting' } },
                }),
        };
        expect(await waitForHealthy(container, 1, log)).toBe(false);
    });
});

const buildSelfUpdateMocks = ({
    newContainerHealth = 'healthy',
    startFails = false,
    stopFails = false,
    renameFails = false,
} = {}) => {
    const calls = [];

    const oldContainer = {
        inspect: jest.fn(() =>
            Promise.resolve({
                Id: FULL_ID,
                Name: '/wud',
                State: { Running: true },
            }),
        ),
        stop: jest.fn(() => {
            calls.push('stop-old');
            return stopFails
                ? Promise.reject(new Error('cannot stop'))
                : Promise.resolve();
        }),
        remove: jest.fn(() => {
            calls.push('remove-old');
            return Promise.resolve();
        }),
        start: jest.fn(() => {
            calls.push('start-old');
            return Promise.resolve();
        }),
    };

    const newContainer = {
        inspect: jest.fn(() =>
            Promise.resolve({
                State: {
                    Running: true,
                    Health: { Status: newContainerHealth },
                },
            }),
        ),
        start: jest.fn(() => {
            calls.push('start-new');
            return startFails
                ? Promise.reject(new Error('cannot start'))
                : Promise.resolve();
        }),
        remove: jest.fn(() => {
            calls.push('remove-new');
            return Promise.resolve();
        }),
        rename: jest.fn(() => {
            calls.push('rename-new');
            return renameFails
                ? Promise.reject(new Error('cannot rename'))
                : Promise.resolve();
        }),
    };

    const dockerApi = {
        getContainer: jest.fn(() => oldContainer),
        createContainer: jest.fn((options) => {
            calls.push('create-new');
            newContainer.createOptions = options;
            return Promise.resolve(newContainer);
        }),
    };

    return { dockerApi, oldContainer, newContainer, calls };
};

const payload = {
    containerId: FULL_ID,
    createOptions: { name: 'wud', Image: 'getwud/wud:latest' },
    socketPath: '/var/run/docker.sock',
    healthTimeoutMs: 5000,
};

describe('runSelfUpdate', () => {
    test('should create the replacement before stopping the old container', async () => {
        const { dockerApi, calls } = buildSelfUpdateMocks();
        await runSelfUpdate(payload, dockerApi, log);
        expect(calls.indexOf('create-new')).toBeLessThan(
            calls.indexOf('stop-old'),
        );
    });

    test('should swap the containers in order on the happy path', async () => {
        const { dockerApi, calls } = buildSelfUpdateMocks();
        await runSelfUpdate(payload, dockerApi, log);
        expect(calls).toEqual([
            'create-new',
            'stop-old',
            'start-new',
            'remove-old',
            'rename-new',
        ]);
    });

    test('should create the replacement under a temporary name', async () => {
        const { dockerApi, newContainer } = buildSelfUpdateMocks();
        await runSelfUpdate(payload, dockerApi, log);
        expect(newContainer.createOptions.name).toMatch(
            /^wud-wud-self-update-\d+$/,
        );
        expect(newContainer.createOptions.Image).toEqual('getwud/wud:latest');
    });

    test('should rename the replacement to the original name', async () => {
        const { dockerApi, newContainer } = buildSelfUpdateMocks();
        await runSelfUpdate(payload, dockerApi, log);
        expect(newContainer.rename).toHaveBeenCalledWith({ name: 'wud' });
    });

    test('should roll back when the replacement cannot start', async () => {
        const { dockerApi, calls } = buildSelfUpdateMocks({ startFails: true });
        await expect(runSelfUpdate(payload, dockerApi, log)).rejects.toThrow(
            /Self-update failed/,
        );
        expect(calls).toEqual([
            'create-new',
            'stop-old',
            'start-new',
            'remove-new',
            'start-old',
        ]);
    });

    test('should roll back when the replacement never becomes healthy', async () => {
        const { dockerApi, calls } = buildSelfUpdateMocks({
            newContainerHealth: 'unhealthy',
        });
        await expect(runSelfUpdate(payload, dockerApi, log)).rejects.toThrow(
            /did not become healthy/,
        );
        expect(calls).toEqual([
            'create-new',
            'stop-old',
            'start-new',
            'remove-new',
            'start-old',
        ]);
    });

    test('should roll back without destroying anything when the old container cannot be stopped', async () => {
        const { dockerApi, calls, oldContainer } = buildSelfUpdateMocks({
            stopFails: true,
        });
        await expect(runSelfUpdate(payload, dockerApi, log)).rejects.toThrow(
            /unable to stop/,
        );
        // The old container never stopped, so it must not be started again and
        // must not be removed; only the unused replacement is cleaned up.
        expect(calls).toEqual(['create-new', 'stop-old', 'remove-new']);
        expect(oldContainer.start).not.toHaveBeenCalled();
        expect(oldContainer.remove).not.toHaveBeenCalled();
    });

    test('should not fail the update when the rename fails', async () => {
        const { dockerApi, calls } = buildSelfUpdateMocks({
            renameFails: true,
        });
        await expect(
            runSelfUpdate(payload, dockerApi, log),
        ).resolves.toBeUndefined();
        expect(calls).toContain('remove-old');
    });

    test('should fall back to sequential network attachment when multi-network create fails', async () => {
        const { dockerApi, oldContainer, newContainer, calls } =
            buildSelfUpdateMocks();
        const connectCalls = [];
        dockerApi.getNetwork = jest.fn((networkName) => ({
            connect: jest.fn((connectPayload) => {
                connectCalls.push({ networkName, connectPayload });
                return Promise.resolve();
            }),
        }));
        dockerApi.createContainer = jest
            .fn()
            .mockRejectedValueOnce(
                new Error(
                    'Container cannot be connected to network endpoints: net_a, net_b',
                ),
            )
            .mockResolvedValueOnce({ ...newContainer, id: 'new-temp-id' });

        const multiNetPayload = {
            ...payload,
            createOptions: {
                ...payload.createOptions,
                HostConfig: { NetworkMode: 'net_a' },
                NetworkingConfig: {
                    EndpointsConfig: {
                        net_a: { Aliases: ['wud'] },
                        net_b: { Aliases: ['wud-b'] },
                    },
                },
            },
        };

        await expect(
            runSelfUpdate(multiNetPayload, dockerApi, log),
        ).resolves.toBeUndefined();

        expect(dockerApi.createContainer).toHaveBeenCalledTimes(2);
        expect(
            Object.keys(
                dockerApi.createContainer.mock.calls[1][0].NetworkingConfig
                    .EndpointsConfig,
            ),
        ).toEqual(['net_a']);
        expect(connectCalls).toEqual([
            {
                networkName: 'net_b',
                connectPayload: {
                    Container: 'new-temp-id',
                    EndpointConfig: { Aliases: ['wud-b'] },
                },
            },
        ]);
        expect(calls).toEqual([
            'stop-old',
            'start-new',
            'remove-old',
            'rename-new',
        ]);
        expect(oldContainer.stop).toHaveBeenCalledTimes(1);
    });

    test('should not use multi-network fallback when multinetworkfallback is false', async () => {
        const { dockerApi, oldContainer } = buildSelfUpdateMocks();
        dockerApi.createContainer = jest
            .fn()
            .mockRejectedValueOnce(
                new Error(
                    'Container cannot be connected to network endpoints: net_a, net_b',
                ),
            );

        await expect(
            runSelfUpdate(
                {
                    ...payload,
                    multinetworkfallback: false,
                    createOptions: {
                        ...payload.createOptions,
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {}, net_b: {} },
                        },
                    },
                },
                dockerApi,
                log,
            ),
        ).rejects.toThrow('cannot be connected to network endpoints');

        expect(dockerApi.createContainer).toHaveBeenCalledTimes(1);
        expect(oldContainer.stop).not.toHaveBeenCalled();
    });

    test('should clean up partially created container if secondary network connect fails', async () => {
        const { dockerApi, oldContainer, newContainer } =
            buildSelfUpdateMocks();
        dockerApi.getNetwork = jest.fn(() => ({
            connect: jest.fn().mockRejectedValue(new Error('connect boom')),
        }));
        dockerApi.createContainer = jest
            .fn()
            .mockRejectedValueOnce(
                new Error(
                    'Container cannot be connected to network endpoints: net_a, net_b',
                ),
            )
            .mockResolvedValueOnce({ ...newContainer, id: 'partial-id' });

        await expect(
            runSelfUpdate(
                {
                    ...payload,
                    createOptions: {
                        ...payload.createOptions,
                        HostConfig: { NetworkMode: 'net_a' },
                        NetworkingConfig: {
                            EndpointsConfig: { net_a: {}, net_b: {} },
                        },
                    },
                },
                dockerApi,
                log,
            ),
        ).rejects.toThrow('connect boom');

        expect(newContainer.remove).toHaveBeenCalledWith({ force: true });
        expect(oldContainer.stop).not.toHaveBeenCalled();
    });
});

describe('buildDockerOptionsFromPayload', () => {
    test('returns socketPath options when only socketPath is set', () => {
        expect(
            buildDockerOptionsFromPayload({
                containerId: FULL_ID,
                createOptions: { Image: 'getwud/wud:latest' },
                socketPath: '/var/run/docker.sock',
                healthTimeoutMs: 5000,
            }),
        ).toEqual({ socketPath: '/var/run/docker.sock' });
    });

    test('returns host options without port or socketPath when host is set alone', () => {
        expect(
            buildDockerOptionsFromPayload({
                containerId: FULL_ID,
                createOptions: { Image: 'getwud/wud:latest' },
                host: 'socket-proxy',
                healthTimeoutMs: 5000,
            }),
        ).toEqual({ host: 'socket-proxy' });
    });

    test('reads mTLS files when host, port, and TLS cert paths are set and ignores socketPath', () => {
        const readFile = jest.fn((filePath) => Buffer.from(`pem:${filePath}`));
        const options = buildDockerOptionsFromPayload(
            {
                containerId: FULL_ID,
                createOptions: { Image: 'getwud/wud:latest' },
                socketPath: '/var/run/docker.sock',
                host: 'docker-tls.local',
                port: 2376,
                cafile: '/certs/ca.pem',
                certfile: '/certs/cert.pem',
                keyfile: '/certs/key.pem',
                healthTimeoutMs: 5000,
            },
            readFile,
        );

        expect(options).toEqual({
            host: 'docker-tls.local',
            port: 2376,
            ca: Buffer.from('pem:/certs/ca.pem'),
            cert: Buffer.from('pem:/certs/cert.pem'),
            key: Buffer.from('pem:/certs/key.pem'),
        });
        expect(options).not.toHaveProperty('socketPath');
        expect(readFile).toHaveBeenCalledTimes(3);
    });

    test('reads TLS files using default fs.readFileSync and throws when missing', () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wud-self-'));
        const caPath = path.join(tempDir, 'ca.pem');
        fs.writeFileSync(caPath, 'CA-DATA');
        try {
            const options = buildDockerOptionsFromPayload({
                containerId: FULL_ID,
                createOptions: { Image: 'getwud/wud:latest' },
                host: 'docker-tls.local',
                port: 2376,
                cafile: caPath,
                healthTimeoutMs: 5000,
            });
            expect(options.ca).toEqual(Buffer.from('CA-DATA'));
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }

        expect(() =>
            buildDockerOptionsFromPayload({
                containerId: FULL_ID,
                createOptions: { Image: 'getwud/wud:latest' },
                host: 'docker-tls.local',
                cafile: '/non-existent/ca.pem',
                healthTimeoutMs: 5000,
            }),
        ).toThrow();
    });

    test('throws when both host and socketPath are missing', () => {
        expect(() =>
            buildDockerOptionsFromPayload({
                containerId: FULL_ID,
                createOptions: { Image: 'getwud/wud:latest' },
                healthTimeoutMs: 5000,
            }),
        ).toThrow(
            'Invalid self-update payload: missing both host and socketPath',
        );
    });
});

describe('readSelfUpdatePayload', () => {
    test('should return undefined when no payload is set', () => {
        expect(readSelfUpdatePayload({})).toBeUndefined();
    });

    test('should parse the payload', () => {
        expect(
            readSelfUpdatePayload({
                [SELF_UPDATE_PAYLOAD_ENV]: JSON.stringify(payload),
            }),
        ).toEqual(payload);
    });
});

describe('cleanupSelfUpdateHelper', () => {
    const buildCleanupMocks = ({
        inspectResponses = [],
        removeContainerError = null,
        removeImageError = null,
        selfImageId = 'sha256:new-wud-image',
    } = {}) => {
        const helperRemove = jest.fn(() =>
            removeContainerError
                ? Promise.reject(removeContainerError)
                : Promise.resolve(),
        );
        const helperInspect = jest.fn();
        if (inspectResponses.length === 0) {
            helperInspect.mockRejectedValue(
                Object.assign(new Error('No such container'), {
                    statusCode: 404,
                }),
            );
        } else {
            inspectResponses.forEach((resp) => {
                if (resp instanceof Error) {
                    helperInspect.mockRejectedValueOnce(resp);
                } else {
                    helperInspect.mockResolvedValueOnce(resp);
                }
            });
            const last = inspectResponses[inspectResponses.length - 1];
            if (last instanceof Error) {
                helperInspect.mockRejectedValue(last);
            } else {
                helperInspect.mockResolvedValue(last);
            }
        }

        const imageRemove = jest.fn(() =>
            removeImageError
                ? Promise.reject(removeImageError)
                : Promise.resolve(),
        );

        const selfInspect = jest.fn(() =>
            Promise.resolve({ Id: FULL_ID, Image: selfImageId }),
        );

        const dockerApi = {
            getContainer: jest.fn((id) => {
                if (id === SELF_UPDATE_HELPER_NAME) {
                    return { inspect: helperInspect, remove: helperRemove };
                }
                if (id === FULL_ID) {
                    return { inspect: selfInspect };
                }
                return {
                    inspect: jest.fn(() =>
                        Promise.reject(new Error(`No such container: ${id}`)),
                    ),
                };
            }),
            getImage: jest.fn(() => ({ remove: imageRemove })),
        };

        return {
            dockerApi,
            helperInspect,
            helperRemove,
            imageRemove,
            selfInspect,
        };
    };

    test('should return false when helper container does not exist', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks();
        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(false);
        expect(helperRemove).not.toHaveBeenCalled();
        expect(imageRemove).not.toHaveBeenCalled();
    });

    test('should remove exited helper with code 0 and skip image prune when prune is false', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                    Config: { Labels: { 'wud.watch': 'false' } },
                },
            ],
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: false,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(helperRemove).toHaveBeenCalledWith({ force: true, v: true });
        expect(imageRemove).not.toHaveBeenCalled();
    });

    test('should remove exited helper with code 0 and prune old image when prune is true', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                    Config: { Labels: { 'wud.watch': 'false' } },
                },
            ],
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(helperRemove).toHaveBeenCalledWith({ force: true, v: true });
        expect(dockerApi.getImage).toHaveBeenCalledWith('sha256:old-wud-image');
        expect(imageRemove).toHaveBeenCalledTimes(1);
    });

    test('should prune old image when helper carries wud.selfupdate.prune=true label', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                    Config: {
                        Labels: {
                            'wud.watch': 'false',
                            [SELF_UPDATE_PRUNE_LABEL]: 'true',
                        },
                    },
                },
            ],
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: false,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(helperRemove).toHaveBeenCalledWith({ force: true, v: true });
        expect(dockerApi.getImage).toHaveBeenCalledWith('sha256:old-wud-image');
        expect(imageRemove).toHaveBeenCalledTimes(1);
    });

    test('should keep helper container and logs when exit code is non-zero', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 1 },
                    Config: {
                        Labels: {
                            'wud.watch': 'false',
                            [SELF_UPDATE_PRUNE_LABEL]: 'true',
                        },
                    },
                },
            ],
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(false);
        expect(helperRemove).not.toHaveBeenCalled();
        expect(imageRemove).not.toHaveBeenCalled();
    });

    test('should wait while helper is still running and clean up once it exits with code 0', async () => {
        const { dockerApi, helperInspect, helperRemove, imageRemove } =
            buildCleanupMocks({
                inspectResponses: [
                    {
                        Image: 'sha256:old-wud-image',
                        State: {
                            Running: true,
                            Status: 'running',
                            ExitCode: 0,
                        },
                        Config: { Labels: { 'wud.watch': 'false' } },
                    },
                    {
                        Image: 'sha256:old-wud-image',
                        State: {
                            Running: false,
                            Status: 'exited',
                            ExitCode: 0,
                        },
                        Config: { Labels: { 'wud.watch': 'false' } },
                    },
                ],
            });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                maxWaitMs: 500,
                pollIntervalMs: 5,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(helperInspect).toHaveBeenCalledTimes(2);
        expect(helperRemove).toHaveBeenCalledWith({ force: true, v: true });
        expect(imageRemove).toHaveBeenCalledTimes(1);
    });

    test('should skip cleanup without killing helper if it remains active past maxWaitMs', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: true, Status: 'running', ExitCode: 0 },
                },
            ],
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                maxWaitMs: 15,
                pollIntervalMs: 5,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(false);
        expect(helperRemove).not.toHaveBeenCalled();
        expect(imageRemove).not.toHaveBeenCalled();
    });

    test('should return false cleanly if helper disappears while polling', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: true, Status: 'running', ExitCode: 0 },
                },
                Object.assign(new Error('No such container'), {
                    statusCode: 404,
                }),
            ],
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                maxWaitMs: 500,
                pollIntervalMs: 5,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(false);
        expect(helperRemove).not.toHaveBeenCalled();
        expect(imageRemove).not.toHaveBeenCalled();
    });

    test('should skip pruning image if it is still used by the running WUD container', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:same-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                },
            ],
            selfImageId: 'sha256:same-wud-image',
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(helperRemove).toHaveBeenCalledWith({ force: true, v: true });
        expect(imageRemove).not.toHaveBeenCalled();
    });

    test('should handle image prune 404 and 409 errors gracefully', async () => {
        const notFound = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                },
            ],
            removeImageError: Object.assign(new Error('No such image'), {
                statusCode: 404,
            }),
        });
        await expect(
            cleanupSelfUpdateHelper(notFound.dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(notFound.imageRemove).toHaveBeenCalledTimes(1);

        const conflict = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                },
            ],
            removeImageError: Object.assign(new Error('image in use'), {
                statusCode: 409,
            }),
        });
        await expect(
            cleanupSelfUpdateHelper(conflict.dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(true);
        expect(conflict.imageRemove).toHaveBeenCalledTimes(1);
    });

    test('should return false and skip image prune when removing helper fails', async () => {
        const { dockerApi, helperRemove, imageRemove } = buildCleanupMocks({
            inspectResponses: [
                {
                    Image: 'sha256:old-wud-image',
                    State: { Running: false, Status: 'exited', ExitCode: 0 },
                },
            ],
            removeContainerError: new Error('permission denied'),
        });

        await expect(
            cleanupSelfUpdateHelper(dockerApi, log, {
                prune: true,
                selfContainerId: FULL_ID,
            }),
        ).resolves.toBe(false);
        expect(helperRemove).toHaveBeenCalledTimes(1);
        expect(imageRemove).not.toHaveBeenCalled();
    });
});
