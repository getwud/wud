// @ts-nocheck
import fs from 'fs';
import cron from 'node-cron';
import {
    Nomad,
    isTaskToWatch,
    buildContainerId,
    extractDigestFromImage,
    isTaskImageChanged,
} from './Nomad';
import { getMetaValue } from './annotation';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import * as registry from '../../../registry';
import { UnsupportedArtifactError } from '../../../registries/Registry';
import { HttpError, httpGet } from '../../../http/client';

jest.mock('../../../http/client', () => {
    const actual = jest.requireActual('../../../http/client');
    return {
        ...actual,
        httpGet: jest.fn(),
    };
});
jest.mock('node-cron', () => ({
    schedule: jest.fn().mockReturnValue({ stop: jest.fn() }),
    validate: jest.requireActual('node-cron').validate,
}));
jest.mock('../../../event');
jest.mock('../../../store/container');
jest.mock('../../../registry', () => {
    const { resolveRegistry, isRegistryRegistered } = jest.requireActual(
        '../../../registries/registryProvider',
    );
    const getState = jest.fn();
    const getRegistries = () => getState()?.registry ?? {};
    return {
        getState,
        getRegistries,
        getRegistry: (registryName: string) =>
            resolveRegistry(registryName, getRegistries()),
        hasRegistry: (registryName?: string) =>
            isRegistryRegistered(registryName, getRegistries()),
    };
});
jest.mock('../../../prometheus/watcher');

const mockedHttpGet = httpGet as jest.MockedFunction<typeof httpGet>;

describe('Nomad Watcher - Pure Helpers', () => {
    test('isTaskToWatch should correctly evaluate watch metadata and defaults', () => {
        expect(isTaskToWatch(undefined, true)).toBe(true);
        expect(isTaskToWatch(undefined, false)).toBe(false);
        expect(isTaskToWatch('', true)).toBe(true);
        expect(isTaskToWatch('true', false)).toBe(true);
        expect(isTaskToWatch('TRUE', false)).toBe(true);
        expect(isTaskToWatch('false', true)).toBe(false);
        expect(isTaskToWatch('FALSE', true)).toBe(false);
    });

    test('buildContainerId should format and sanitize container id', () => {
        expect(
            buildContainerId('default', 'web-app', 'frontend', 'nginx'),
        ).toBe('default_web-app_frontend_nginx');
        expect(buildContainerId('Prod', 'My.Job', 'Group 1', 'Task.A')).toBe(
            'prod_my_job_group_1_task_a',
        );
    });

    test('extractDigestFromImage should extract sha256 digest when present', () => {
        expect(
            extractDigestFromImage(
                'redis@sha256:71036ef607f095995cc5b0c41f6236b020b727d8592c5252c3370a8030006846',
            ),
        ).toBe(
            'sha256:71036ef607f095995cc5b0c41f6236b020b727d8592c5252c3370a8030006846',
        );
        expect(
            extractDigestFromImage(
                'nginx:1.27@sha256:abc123def456abc123def456abc123def456abc123def456abc123def456abc1',
            ),
        ).toBe(
            'sha256:abc123def456abc123def456abc123def456abc123def456abc123def456abc1',
        );
        expect(extractDigestFromImage('nginx:1.27')).toBeUndefined();
        expect(extractDigestFromImage('')).toBeUndefined();
    });

    describe('isTaskImageChanged', () => {
        test('should return true when image id differs', () => {
            const container = {
                image: {
                    id: 'nginx:1.20',
                    tag: { value: '1.20', semver: true },
                },
            };
            expect(isTaskImageChanged(container as any, 'nginx:1.21')).toBe(
                true,
            );
        });

        test('should return true when tag differs', () => {
            const container = {
                image: {
                    id: 'nginx:latest',
                    tag: { value: 'latest', semver: false },
                },
            };
            expect(
                isTaskImageChanged(container as any, 'nginx:1.20', '1.20'),
            ).toBe(true);
        });

        test('should return true when pinned digest differs', () => {
            const container = {
                image: {
                    id: 'nginx:latest@sha256:old',
                    tag: { value: 'latest', semver: false },
                    digest: { repo: 'sha256:old', value: 'sha256:old' },
                },
            };
            expect(
                isTaskImageChanged(container as any, 'nginx:latest@sha256:new'),
            ).toBe(true);
        });

        test('should return false when image spec is identical', () => {
            const container = {
                image: {
                    id: 'nginx:1.20',
                    tag: { value: '1.20', semver: true },
                },
            };
            expect(isTaskImageChanged(container as any, 'nginx:1.20')).toBe(
                false,
            );
        });

        test('should return false when pinned digest is identical', () => {
            const container = {
                image: {
                    id: 'nginx:latest@sha256:abc',
                    tag: { value: 'latest', semver: false },
                    digest: { repo: 'sha256:abc', value: 'sha256:abc' },
                },
            };
            expect(
                isTaskImageChanged(container as any, 'nginx:latest@sha256:abc'),
            ).toBe(false);
        });

        test('should handle image without explicit tag (defaults to latest)', () => {
            const container = {
                image: {
                    id: 'nginx',
                    tag: { value: 'latest', semver: false },
                },
            };
            expect(isTaskImageChanged(container as any, 'nginx')).toBe(false);
            expect(isTaskImageChanged(container as any, 'nginx:1.20')).toBe(
                true,
            );
        });
    });
});

describe('Nomad Watcher - Configuration & Schema', () => {
    let watcher: Nomad;

    beforeEach(() => {
        watcher = new Nomad();
        watcher.log = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
            error: jest.fn(),
            child: jest.fn().mockReturnThis(),
        } as any;
    });

    test('should validate default configuration successfully', () => {
        const validated = watcher.validateConfiguration({});
        expect(validated.url).toBe('http://localhost:4646');
        expect(validated.namespace).toBe('*');
        expect(validated.cron).toBe('0 * * * *');
        expect(validated.jitter).toBe(60000);
        expect(validated.watchbydefault).toBe(true);
        expect(validated.watchatstart).toBe(true);
        expect(validated.drivers).toEqual(['docker', 'podman']);
        expect(validated.token).toBe('');
    });

    test('should validate custom configuration successfully', () => {
        const validated = watcher.validateConfiguration({
            url: 'https://nomad.internal:4646',
            token: 'secret-nomad-acl-token',
            namespace: 'production',
            cron: '*/15 * * * *',
            jitter: 10000,
            watchbydefault: false,
            watchdigestdefault: true,
            watchatstart: false,
            drivers: ['docker'],
        });
        expect(validated.url).toBe('https://nomad.internal:4646');
        expect(validated.token).toBe('secret-nomad-acl-token');
        expect(validated.namespace).toBe('production');
        expect(validated.cron).toBe('*/15 * * * *');
        expect(validated.jitter).toBe(10000);
        expect(validated.watchbydefault).toBe(false);
        expect(validated.watchdigestdefault).toBe(true);
        expect(validated.watchatstart).toBe(false);
        expect(validated.drivers).toEqual(['docker']);
    });

    test('should reject invalid configuration', () => {
        expect(() =>
            watcher.validateConfiguration({ url: 'not-a-valid-url' }),
        ).toThrow();
        expect(() =>
            watcher.validateConfiguration({ cron: 'invalid-cron-string' }),
        ).toThrow();
        expect(() => watcher.validateConfiguration({ jitter: -5 })).toThrow();
    });

    test('should mask sensitive token in configuration', () => {
        const masked = watcher.maskConfiguration({
            url: 'http://localhost:4646',
            token: 'secret-acl-token',
        });
        expect(masked.token).not.toBe('secret-acl-token');
        expect(masked.token).toContain('*');
    });
});

describe('Nomad Watcher - Lifecycle & Client Init', () => {
    let watcher: Nomad;

    beforeEach(() => {
        jest.clearAllMocks();
        watcher = new Nomad();
        watcher.log = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
            error: jest.fn(),
            child: jest.fn().mockReturnThis(),
        } as any;
        watcher.configuration = watcher.validateConfiguration({
            token: 'my-token',
        }) as any;
        mockedHttpGet.mockResolvedValue({
            status: 200,
            headers: new Headers(),
            data: [],
            url: 'http://localhost:4646/v1/jobs',
        });
    });

    test('init should create http apiClient with Nomad token and schedule cron', async () => {
        (storeContainer.getContainers as jest.Mock).mockReturnValue([]);
        await watcher.init();

        await watcher.apiClient.get('/v1/jobs');
        expect(mockedHttpGet).toHaveBeenCalledWith('/v1/jobs', {
            baseURL: 'http://localhost:4646',
            headers: { 'X-Nomad-Token': 'my-token' },
            tls: undefined,
            timeout: 10000,
        });
        expect(cron.schedule).toHaveBeenCalledWith(
            '0 * * * *',
            expect.any(Function),
            { maxRandomDelay: 60000 },
        );
        expect(watcher.watchCronTimeout).toBeDefined();

        await watcher.deregisterComponent();
        expect(watcher.watchCron).toBeUndefined();
    });
});

describe('Nomad Watcher - Discovery & Workload Mapping', () => {
    let watcher: Nomad;
    let mockClient: any;

    beforeEach(() => {
        jest.clearAllMocks();
        watcher = new Nomad();
        watcher.name = 'nomad_test';
        watcher.type = 'nomad';
        watcher.log = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
            error: jest.fn(),
            child: jest.fn().mockReturnThis(),
        } as any;
        watcher.configuration = watcher.validateConfiguration({}) as any;

        mockClient = {
            get: jest.fn(),
            post: jest.fn(),
        };
        watcher.apiClient = mockClient;

        (registry.getState as jest.Mock).mockReturnValue({
            registry: {
                hub: {
                    getId: () => 'hub',
                    match: (url: string) => url.includes('docker.io'),
                    normalizeImage: (img: any) => img,
                },
            },
        });
        (storeContainer.getContainers as jest.Mock).mockReturnValue([]);
        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);
    });

    test('getClusterArchitecture should resolve kernel.arch from Nomad nodes', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') {
                return Promise.resolve({ data: [{ ID: 'node-1' }] });
            }
            if (url === '/v1/node/node-1') {
                return Promise.resolve({
                    data: {
                        Attributes: { 'kernel.arch': 'x86_64' },
                    },
                });
            }
            return Promise.reject(new Error('not found'));
        });

        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('amd64');
    });

    test('getClusterArchitecture should fallback to amd64 when nodes query fails', async () => {
        mockClient.get.mockRejectedValue(new Error('Network error'));
        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('amd64');
    });

    test('listJobs should fetch active jobs and their full definitions', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'job-running',
                            Name: 'job-running',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                        {
                            ID: 'job-dead',
                            Name: 'job-dead',
                            Namespace: 'default',
                            Status: 'dead',
                            Stop: true,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/job-running')) {
                return Promise.resolve({
                    data: {
                        ID: 'job-running',
                        Name: 'job-running',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'web',
                                Tasks: [
                                    {
                                        Name: 'server',
                                        Driver: 'docker',
                                        Config: { image: 'nginx:1.27.0' },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Not found'));
        });

        const jobs = await watcher.listJobs();
        expect(jobs).toHaveLength(1);
        expect(jobs[0].ID).toBe('job-running');
    });

    test('getContainers should map Nomad tasks into WUD Container objects', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') {
                return Promise.resolve({ data: [] });
            }
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'my-service',
                            Name: 'my-service',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/my-service')) {
                return Promise.resolve({
                    data: {
                        ID: 'my-service',
                        Name: 'my-service',
                        Namespace: 'default',
                        Meta: {
                            'wud.stack': 'custom-stack',
                            'wud.tag.include': '^1\\.',
                        },
                        TaskGroups: [
                            {
                                Name: 'backend',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: { image: 'redis:7.2.4' },
                                        Meta: {
                                            'wud.display.name': 'My Redis',
                                        },
                                    },
                                    {
                                        Name: 'non-docker',
                                        Driver: 'exec',
                                        Config: { command: '/bin/bash' },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);

        const redisContainer = containers[0];
        expect(redisContainer.id).toBe('default_my-service_backend_app');
        expect(redisContainer.displayName).toBe('My Redis');
        expect(redisContainer.displayIcon).toBe('cib:nomad');
        expect(redisContainer.stack).toBe('custom-stack');
        expect(redisContainer.includeTags).toBe('^1\\.');
        expect(redisContainer.image.name).toBe('redis');
        expect(redisContainer.image.tag.value).toBe('7.2.4');
        expect(redisContainer.image.tag.semver).toBe(true);
        expect(redisContainer.watcher).toBe('nomad_test');
    });

    test('getContainers should respect wud.watch.digest=true for semver tag', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'digest-job',
                            Name: 'digest-job',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/digest-job')) {
                return Promise.resolve({
                    data: {
                        ID: 'digest-job',
                        Name: 'digest-job',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'backend',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: {
                                            image: 'ghcr.io/immich-app/immich-server:v3',
                                        },
                                        Meta: {
                                            'wud.watch.digest': 'true',
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.tag.semver).toBe(true);
        expect(containers[0].image.digest.watch).toBe(true);
    });

    test('Nomad uses per-task version sources and keeps floating installed tags unresolved', async () => {
        const mergedMeta = {
            'getwud.app/version.source': 'label:build',
            'wud.version.source.api': 'env:VERSION',
            'org.opencontainers.image.version': '8.0',
            build: '7.0',
        };
        const map = () =>
            watcher.mapNomadTaskToWudContainer({
                job: { Name: 'example' },
                group: { Name: 'web' },
                task: { Name: 'api' },
                namespace: 'default',
                imageName: 'nginx:1.27.0',
                architecture: 'amd64',
                mergedMeta,
            });
        const current = await map();
        expect(current.labels['wud.version.source']).toBe('env:VERSION');
        expect(current.image.version).toBeUndefined();
        storeContainer.getContainer.mockReturnValue(current);
        delete mergedMeta['wud.version.source.api'];
        const changed = await map();
        expect(changed.labels['wud.version.source']).toBe('label:build');
        expect(changed.image.version).toBeUndefined();
        delete mergedMeta['getwud.app/version.source'];
        expect((await map()).image.version).toBe('8.0');
    });

    test('getContainers should respect wud.watch=false override', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'ignored-job',
                            Name: 'ignored-job',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/ignored-job')) {
                return Promise.resolve({
                    data: {
                        ID: 'ignored-job',
                        Name: 'ignored-job',
                        Namespace: 'default',
                        Meta: { 'wud.watch': 'false' },
                        TaskGroups: [
                            {
                                Name: 'grp',
                                Tasks: [
                                    {
                                        Name: 'task1',
                                        Driver: 'docker',
                                        Config: { image: 'alpine:3.19' },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(0);
    });

    test('getContainers should prune old containers no longer watched', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs'))
                return Promise.resolve({ data: [] });
            return Promise.reject(new Error('Unknown URL'));
        });

        (storeContainer.getContainers as jest.Mock).mockReturnValue([
            { id: 'old_container_1', watcher: 'nomad_test' },
        ]);

        await watcher.getContainers();
        expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
            'old_container_1',
        );
    });
});

describe('Nomad Watcher - Version Lookup & Watch Cycle', () => {
    let watcher: Nomad;

    beforeEach(() => {
        jest.clearAllMocks();
        watcher = new Nomad();
        watcher.name = 'nomad_test';
        watcher.log = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
            error: jest.fn(),
            child: jest.fn().mockReturnThis(),
        } as any;
        watcher.configuration = watcher.validateConfiguration({}) as any;
    });

    test('findNewVersion should query registry and return candidate version', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest
                .fn()
                .mockResolvedValue(['1.26.0', '1.27.0', '1.28.0']),
            shouldWatchDigest: jest.fn().mockReturnValue(false),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'test_id',
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'library/nginx',
                tag: { value: '1.26.0', semver: true },
                digest: { watch: false },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(result.tag).toBe('1.28.0');
    });

    test('findNewVersion should watch digest for semver tag when wud.watch.digest is true', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['v3']),
            getImageManifestDigest: jest.fn().mockResolvedValue({
                digest: 'sha256:remote-digest-123',
                created: '2023-01-01',
                version: 2,
            }),
            shouldWatchDigest: jest.fn().mockReturnValue(true),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'test_id',
            labels: { 'wud.watch.digest': 'true' },
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'library/nginx',
                tag: { value: 'v3', semver: true },
                digest: { watch: true, repo: 'sha256:local-digest-123' },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(mockRegistry.getImageManifestDigest).toHaveBeenCalled();
        expect(result.digest).toBe('sha256:remote-digest-123');
    });

    test('findNewVersion should watch digest for stored non-semver container with digest.watch=false when registry shouldWatchDigest is true (fixes #1337)', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['latest']),
            getImageManifestDigest: jest.fn().mockResolvedValue({
                digest: 'sha256:remote-digest-456',
                created: '2023-01-01',
                version: 2,
            }),
            shouldWatchDigest: jest.fn().mockReturnValue(true),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'nomad_default_job1_group1_firefly',
            labels: {},
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'fireflyiii/core',
                tag: { value: 'latest', semver: false },
                digest: { watch: false, repo: 'sha256:local-digest-123' },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(mockRegistry.shouldWatchDigest).toHaveBeenCalled();
        expect(mockRegistry.getImageManifestDigest).toHaveBeenCalled();
        expect(result.digest).toBe('sha256:remote-digest-456');
        expect(container.image.digest.watch).toBe(true);
    });

    test('findNewVersion should respect meta watch.digest=false over registry shouldWatchDigest=true (fixes #1337)', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['latest']),
            getImageManifestDigest: jest.fn(),
            shouldWatchDigest: jest.fn().mockReturnValue(true),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'nomad_default_job1_group1_firefly',
            labels: { 'wud.watch.digest': 'false' },
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'fireflyiii/core',
                tag: { value: 'latest', semver: false },
                digest: { watch: true, repo: 'sha256:local-digest-123' },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(mockRegistry.getImageManifestDigest).not.toHaveBeenCalled();
        expect(result.digest).toBeUndefined();
        expect(container.image.digest.watch).toBe(false);
    });

    test('findNewVersion should populate result.digest when resolving a SemVer candidate tag even when digest watching is disabled (fixes #1542)', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['1.25.0', '1.26.0']),
            getImageManifestDigest: jest.fn().mockResolvedValue({
                digest: 'sha256:remote-digest-126',
                version: 2,
            }),
            shouldWatchDigest: jest.fn().mockReturnValue(false),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'c1',
            labels: {},
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'library/nginx',
                tag: { value: '1.25.0', semver: true },
                digest: { watch: false, repo: 'sha256:local-repo-digest' },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(result.tag).toBe('1.26.0');
        expect(result.digest).toBe('sha256:remote-digest-126');
        expect(container.image.digest.watch).toBe(false);
    });

    test('findNewVersion should skip Helm chart candidate tags and select next container candidate tag', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['2.0.0', '1.9.0', '1.0.0']),
            getImageManifestDigest: jest
                .fn()
                .mockImplementation(async (img) => {
                    if (img.tag.value === '2.0.0') {
                        throw new UnsupportedArtifactError(
                            'Helm chart detected',
                        );
                    }
                    return { digest: 'sha256:validContainer190', version: 2 };
                }),
            shouldWatchDigest: jest.fn().mockReturnValue(false),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'c1',
            labels: {},
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'test/image',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(mockRegistry.getImageManifestDigest).toHaveBeenCalledTimes(2);
        expect(result.tag).toBe('1.9.0');
    });

    test('findNewVersion should keep current tag when all candidate tags are Helm charts', async () => {
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['2.0.0', '1.0.0']),
            getImageManifestDigest: jest
                .fn()
                .mockRejectedValue(
                    new UnsupportedArtifactError('Helm chart detected'),
                ),
            shouldWatchDigest: jest.fn().mockReturnValue(false),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'c1',
            labels: {},
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'test/image',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(mockRegistry.getImageManifestDigest).toHaveBeenCalledTimes(1);
        expect(result.tag).toBe('1.0.0');
    });

    test('findNewVersion should populate result.created and respect cooldown delay when candidate tag is found and watch_digest is false (#1543)', async () => {
        const candidateCreated = new Date(
            Date.now() - 30 * 60 * 1000,
        ).toISOString();
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
            getImageManifestDigest: jest.fn().mockResolvedValue({
                digest: 'sha256:remote-digest-110',
                configDigest: 'sha256:config-110',
                version: 2,
            }),
            getImageConfig: jest.fn().mockResolvedValue({
                created: candidateCreated,
                version: '1.1.0',
            }),
            shouldWatchDigest: jest.fn().mockReturnValue(false),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });

        const container: any = {
            id: 'c1',
            name: 'test-nomad',
            watcher: 'nomad',
            delay: '2h',
            labels: {},
            image: {
                id: 'sha256:abc',
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'test/image',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(result.tag).toBe('1.1.0');
        expect(result.digest).toBe('sha256:remote-digest-110');
        expect(result.created).toBe(candidateCreated);
        expect(result.version).toBe('1.1.0');
        expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(1);

        const { validate: actualValidate } = jest.requireActual(
            '../../../model/container',
        );
        const validated = actualValidate({
            ...container,
            result,
        });
        expect(validated.isCoolingDown).toBe(true);
        expect(validated.coolingDownUntil).toBe(
            new Date(candidateCreated).getTime() + 2 * 60 * 60 * 1000,
        );
        expect(validated.updateAvailable).toBe(false);
    });

    test('findNewVersion should reuse cached result.created for candidate tag when watch_digest is false (#1543)', async () => {
        const candidateCreated = '2026-11-08T09:00:00.000Z';
        const mockRegistry = {
            getId: () => 'hub',
            getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
            getImageManifestDigest: jest.fn().mockResolvedValue({
                digest: 'sha256:remote-digest-110',
                configDigest: 'sha256:config-110',
                version: 2,
            }),
            getImageConfig: jest.fn(),
            shouldWatchDigest: jest.fn().mockReturnValue(false),
        };

        (registry.getState as jest.Mock).mockReturnValue({
            registry: { hub: mockRegistry },
        });
        (storeContainer.getContainer as jest.Mock).mockReturnValueOnce({
            id: 'c1',
            result: {
                tag: '1.1.0',
                created: candidateCreated,
                version: '1.1.0',
            },
        });

        const container: any = {
            id: 'c1',
            name: 'test-nomad',
            watcher: 'nomad',
            delay: '2h',
            labels: {},
            image: {
                id: 'sha256:abc',
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                name: 'test/image',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
        };

        const result = await watcher.findNewVersion(container, watcher.log);
        expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
        expect(result.tag).toBe('1.1.0');
        expect(result.created).toBe(candidateCreated);
        expect(result.version).toBe('1.1.0');
    });

    test('mapTaskToWudContainer should update container watcher in store when watcher name changed', async () => {
        const existing = {
            id: 'nomad_default_job1_group1_task1',
            name: 'task1',
            watcher: 'old-nomad',
            image: {
                id: 'nginx:1.0.0',
                tag: { value: '1.0.0', semver: true },
                registry: { name: 'hub' },
            },
            result: { tag: '2.0.0' },
            error: undefined,
        } as any;
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);
        const job = { Name: 'job1', Meta: {} };
        const group = { Name: 'group1', Meta: {} };
        const task = {
            Name: 'task1',
            Meta: {},
            Config: { image: 'nginx:1.0.0' },
        };

        const result = await watcher.mapNomadTaskToWudContainer({
            job: job as any,
            group: group as any,
            task: task as any,
            namespace: 'default',
            imageName: 'nginx:1.0.0',
            mergedMeta: {},
            architecture: 'amd64',
        });

        expect(result.watcher).toBe('nomad_test');
        expect(storeContainer.updateContainer).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 'nomad_default_job1_group1_task1',
                watcher: 'nomad_test',
            }),
        );
    });

    test('watchContainer should record errors gracefully when registry fails', async () => {
        (registry.getState as jest.Mock).mockReturnValue({
            registry: {},
        });

        const container: any = {
            id: 'test_id',
            image: {
                registry: { name: 'nonexistent', url: 'example.com' },
                name: 'app',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
            },
        };

        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);
        (storeContainer.insertContainer as jest.Mock).mockImplementation(
            (c) => c,
        );

        const report = await watcher.watchContainer(container);
        expect(report.container.error).toBeDefined();
        expect(report.container.error.message).toContain(
            'Unsupported registry',
        );
        expect(event.emitContainerReport).toHaveBeenCalledWith(report);
    });

    test('watch should run cycle, emit events and return container reports', async () => {
        const mockContainers = [
            {
                id: 'cont1',
                image: {
                    registry: { name: 'hub' },
                    name: 'nginx',
                    tag: { value: '1.0.0', semver: true },
                    digest: {},
                },
            },
        ];

        jest.spyOn(watcher, 'getContainers').mockResolvedValue(
            mockContainers as any,
        );
        jest.spyOn(watcher, 'watchContainer').mockResolvedValue({
            container: mockContainers[0],
            changed: true,
        } as any);

        const reports = await watcher.watch();
        expect(event.emitWatcherStart).toHaveBeenCalledWith(watcher);
        expect(event.emitContainerReports).toHaveBeenCalledWith(reports);
        expect(event.emitWatcherStop).toHaveBeenCalledWith(watcher);
        expect(reports).toHaveLength(1);
    });
});

describe('Nomad getMetaValue helper', () => {
    test('resolves canonical getwud.app/ prefix with highest priority', () => {
        const meta = {
            'getwud.app/watch': 'true',
            'wud.watch': 'false',
        };
        expect(getMetaValue(meta, 'watch')).toBe('true');
    });

    test('resolves idiomatic wud. prefix', () => {
        const meta = {
            'wud.tag.include': '^1\\.0',
        };
        expect(getMetaValue(meta, 'tag.include')).toBe('^1\\.0');
    });

    test('resolves wud/ slash prefix', () => {
        const meta = {
            'wud/display.name': 'App Name',
        };
        expect(getMetaValue(meta, 'display.name')).toBe('App Name');
    });

    test('resolves legacy wud.getwud.io/ prefix', () => {
        const meta = {
            'wud.getwud.io/display.icon': 'mdi:docker',
        };
        expect(getMetaValue(meta, 'display.icon')).toBe('mdi:docker');
    });

    test('respects per-task override across prefixes', () => {
        const meta = {
            'getwud.app/display.name': 'Global Name',
            'wud.display.name.task1': 'Task 1 Specific Name',
        };
        expect(getMetaValue(meta, 'display.name', undefined, 'task1')).toBe(
            'Task 1 Specific Name',
        );
        expect(getMetaValue(meta, 'display.name', undefined, 'task2')).toBe(
            'Global Name',
        );
    });

    test('resolves rich link metadata and per-task overrides', () => {
        const meta = {
            'getwud.app/link.changelog':
                'https://github.com/my-org/app/releases',
            'wud.link.upstream': 'https://github.com/my-org/app',
            'wud/link.doc': 'https://docs.my-app.org',
            'wud.link.changelog.frontend':
                'https://github.com/my-org/app/releases/frontend',
        };
        expect(getMetaValue(meta, 'link.changelog')).toBe(
            'https://github.com/my-org/app/releases',
        );
        expect(
            getMetaValue(meta, 'link.changelog', undefined, 'frontend'),
        ).toBe('https://github.com/my-org/app/releases/frontend');
        expect(getMetaValue(meta, 'link.upstream')).toBe(
            'https://github.com/my-org/app',
        );
        expect(getMetaValue(meta, 'link.doc')).toBe('https://docs.my-app.org');
    });

    test('returns undefined when meta is undefined or key not present', () => {
        expect(getMetaValue(undefined, 'watch')).toBeUndefined();
        expect(getMetaValue({}, 'watch')).toBeUndefined();
    });
});

describe('Nomad Watcher - Task Image Change Detection (fixes #1341)', () => {
    let watcher: Nomad;
    let mockClient: any;

    beforeEach(() => {
        watcher = new Nomad();
        watcher.log = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
            error: jest.fn(),
            child: jest.fn().mockReturnThis(),
        } as any;
        watcher.name = 'nomad_test';
        watcher.configuration = watcher.validateConfiguration({}) as any;

        mockClient = {
            get: jest.fn(),
        };
        watcher.apiClient = mockClient;

        (registry.getState as jest.Mock).mockReturnValue({
            registry: {
                hub: {
                    getId: () => 'hub',
                    match: () => true,
                    normalizeImage: (img: any) => img,
                    shouldWatchDigest: () => false,
                },
            },
        });
        (storeContainer.getContainers as jest.Mock).mockReturnValue([]);
    });

    test('should re-evaluate container when task image changes to a new tag', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'web',
                            Name: 'web',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/web')) {
                return Promise.resolve({
                    data: {
                        ID: 'web',
                        Name: 'web',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'group1',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: { image: 'nginx:1.27.1' },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const existing = {
            id: 'default_web_group1_app',
            name: 'default_web_group1_app',
            watcher: 'nomad_test',
            image: {
                id: 'nginx:1.27.0',
                name: 'nginx',
                tag: { value: '1.27.0', semver: true },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
            },
            result: { tag: '1.27.0' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.tag.value).toBe('1.27.1');
        expect(containers[0].image.id).toBe('nginx:1.27.1');
        expect(watcher.log.info).toHaveBeenCalledWith(
            'Container default_web_group1_app image changed, re-evaluating container',
        );
    });

    test('should re-evaluate container when task image digest changes', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'web',
                            Name: 'web',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/web')) {
                return Promise.resolve({
                    data: {
                        ID: 'web',
                        Name: 'web',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'group1',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: {
                                            image: 'nginx:latest@sha256:repulled',
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const existing = {
            id: 'default_web_group1_app',
            name: 'default_web_group1_app',
            watcher: 'nomad_test',
            image: {
                id: 'nginx:latest@sha256:old',
                name: 'nginx',
                tag: { value: 'latest', semver: false },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                digest: { repo: 'sha256:old', value: 'sha256:old' },
            },
            result: { tag: 'latest' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.id).toBe('nginx:latest@sha256:repulled');
        expect(containers[0].image.digest.repo).toBe('sha256:repulled');
    });

    test('should re-evaluate container when tag changes but digest is unchanged', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'db',
                            Name: 'db',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/db')) {
                return Promise.resolve({
                    data: {
                        ID: 'db',
                        Name: 'db',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'group1',
                                Tasks: [
                                    {
                                        Name: 'db',
                                        Driver: 'docker',
                                        Config: {
                                            image: 'postgres:16.4@sha256:same',
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const existing = {
            id: 'default_db_group1_db',
            name: 'default_db_group1_db',
            watcher: 'nomad_test',
            image: {
                id: 'postgres:16@sha256:same',
                name: 'postgres',
                tag: { value: '16', semver: false },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                digest: { repo: 'sha256:same', value: 'sha256:same' },
            },
            result: { tag: '16' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.tag.value).toBe('16.4');
        expect(containers[0].image.id).toBe('postgres:16.4@sha256:same');
    });

    test('should preserve snooze state and result when task image changes', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'web',
                            Name: 'web',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/web')) {
                return Promise.resolve({
                    data: {
                        ID: 'web',
                        Name: 'web',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'group1',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: { image: 'nginx:1.27.1' },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const snoozedUntil = Date.UTC(2099, 0, 1);
        const existing = {
            id: 'default_web_group1_app',
            name: 'default_web_group1_app',
            watcher: 'nomad_test',
            image: {
                id: 'nginx:1.27.0',
                name: 'nginx',
                tag: { value: '1.27.0', semver: true },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
            },
            snoozedVersion: '1.28.0',
            snoozedUntil,
            result: { tag: '1.28.0' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.tag.value).toBe('1.27.1');
        expect(containers[0].snoozedVersion).toBe('1.28.0');
        expect(containers[0].snoozedUntil).toBe(snoozedUntil);
        expect(containers[0].result).toEqual({ tag: '1.28.0' });
    });

    test('should reuse store entry when task image is unchanged', async () => {
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'web',
                            Name: 'web',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/web')) {
                return Promise.resolve({
                    data: {
                        ID: 'web',
                        Name: 'web',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'group1',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: { image: 'nginx:1.27.0' },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const existing = {
            id: 'default_web_group1_app',
            name: 'default_web_group1_app',
            watcher: 'nomad_test',
            image: {
                id: 'nginx:1.27.0',
                name: 'nginx',
                tag: { value: '1.27.0', semver: true },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
            },
            result: { tag: '1.27.0' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0]).toBe(existing);
    });

    test('watch cycle updates container and store when task image changes', async () => {
        let currentImage = 'nginx:1.27.0@sha256:old';
        mockClient.get.mockImplementation((url: string) => {
            if (url === '/v1/nodes') return Promise.resolve({ data: [] });
            if (url.startsWith('/v1/jobs')) {
                return Promise.resolve({
                    data: [
                        {
                            ID: 'web',
                            Name: 'web',
                            Namespace: 'default',
                            Status: 'running',
                            Stop: false,
                        },
                    ],
                });
            }
            if (url.startsWith('/v1/job/web')) {
                return Promise.resolve({
                    data: {
                        ID: 'web',
                        Name: 'web',
                        Namespace: 'default',
                        TaskGroups: [
                            {
                                Name: 'group1',
                                Tasks: [
                                    {
                                        Name: 'app',
                                        Driver: 'docker',
                                        Config: { image: currentImage },
                                    },
                                ],
                            },
                        ],
                    },
                });
            }
            return Promise.reject(new Error('Unknown URL'));
        });

        const mockStore = new Map<string, any>();
        (storeContainer.getContainer as jest.Mock).mockImplementation(
            (id: string) => {
                const c = mockStore.get(id);
                return c ? { ...c, resultChanged: () => false } : undefined;
            },
        );
        (storeContainer.insertContainer as jest.Mock).mockImplementation(
            (c: any) => {
                mockStore.set(c.id, JSON.parse(JSON.stringify(c)));
                return c;
            },
        );
        (storeContainer.updateContainer as jest.Mock).mockImplementation(
            (c: any) => {
                mockStore.set(c.id, JSON.parse(JSON.stringify(c)));
                return c;
            },
        );

        (registry.getState as jest.Mock).mockReturnValue({
            registry: {
                hub: {
                    getId: () => 'hub',
                    match: () => true,
                    normalizeImage: (img: any) => img,
                    shouldWatchDigest: () => false,
                    getTags: jest.fn().mockResolvedValue(['1.27.0', '1.27.1']),
                },
            },
        });

        // First watch cycle: discovers 1.27.0
        let reports = await watcher.watch();
        expect(reports).toHaveLength(1);
        expect(reports[0].container.image.tag.value).toBe('1.27.0');

        // Task updated to 1.27.1
        currentImage = 'nginx:1.27.1@sha256:new';
        reports = await watcher.watch();
        expect(reports).toHaveLength(1);
        expect(reports[0].container.image.tag.value).toBe('1.27.1');
        expect(reports[0].container.image.id).toBe('nginx:1.27.1@sha256:new');
    });

    describe('getTagCandidates with dynamic tag filters', () => {
        let watcher: Nomad;

        beforeEach(() => {
            watcher = new Nomad();
        });

        test('should interpolate dynamic variables in includeTags and excludeTags', () => {
            const container = {
                image: {
                    tag: { value: '1.2.3-alpine3.20', semver: true },
                },
                includeTags: '^${major}\\.${minor}\\.\\d+-${flavor}$',
                excludeTags: '.*-rc.*',
            };
            const tags = [
                '1.2.0-alpine3.20',
                '1.2.4-alpine3.20',
                '1.2.4-alpine3.20-rc1',
                '1.3.0-alpine3.20',
                '1.2.4-bookworm',
            ];
            const logMock = { warn: jest.fn() };
            const candidates = watcher['getTagCandidates'](
                container as any,
                tags,
                logMock,
            );
            expect(candidates).toEqual(['1.2.4-alpine3.20']);
        });

        test('should reject tags when semver variable referenced on non-semver container', () => {
            const container = {
                image: {
                    tag: { value: 'latest', semver: false },
                },
                includeTags: '^${major}\\.',
            };
            const tags = ['1.0.0', 'latest', '2.0.0'];
            const logMock = { warn: jest.fn() };
            const candidates = watcher['getTagCandidates'](
                container as any,
                tags,
                logMock,
            );
            expect(candidates).toEqual([]);
        });

        test('should allow candidate tags with different number of version parts when includeTags is defined (fixes #1465)', () => {
            const containerWithInclude = {
                image: {
                    tag: { value: '10.11.11-ls123', semver: true },
                },
                includeTags: '^(10\\.\\d+\\.\\d+|12\\.\\d+)-ls\\d+$',
            };
            const tags = [
                '10.11.10-ls123',
                '10.11.12-ls123',
                '12.0-ls123',
                '13.0.0-ls123',
            ];
            const logMock = { warn: jest.fn() };
            const candidates = watcher['getTagCandidates'](
                containerWithInclude as any,
                tags,
                logMock,
            );
            expect(candidates).toEqual(['12.0-ls123', '10.11.12-ls123']);

            const containerWithoutInclude = {
                image: {
                    tag: { value: '10.11.11-ls123', semver: true },
                },
            };
            const candidatesWithoutInclude = watcher['getTagCandidates'](
                containerWithoutInclude as any,
                ['10.11.12-ls123', '12.0-ls123'],
                logMock,
            );
            expect(candidatesWithoutInclude).toEqual(['10.11.12-ls123']);
        });
    });

    test('initApiClient should configure apiClient with baseURL, headers, timeout and mTLS options', async () => {
        mockedHttpGet.mockResolvedValue({
            status: 200,
            headers: new Headers(),
            data: [],
            url: 'https://nomad.example.com:4646/v1/nodes',
        });

        const readFileSpy = jest
            .spyOn(fs, 'readFileSync')
            .mockImplementation((filePath) =>
                Buffer.from(`pem:${String(filePath)}`),
            );

        try {
            const testWatcher = new Nomad();
            testWatcher.name = 'nomad_tls_test';
            testWatcher.type = 'nomad';
            testWatcher.configuration = testWatcher.validateConfiguration({
                url: 'https://nomad.example.com:4646/',
                token: 'test-token',
                cafile: '/etc/nomad/ca.pem',
                certfile: '/etc/nomad/cert.pem',
                keyfile: '/etc/nomad/key.pem',
            }) as unknown as typeof testWatcher.configuration;
            testWatcher.initApiClient();

            await testWatcher.apiClient.get('/v1/nodes');

            expect(mockedHttpGet).toHaveBeenCalledWith('/v1/nodes', {
                baseURL: 'https://nomad.example.com:4646',
                headers: { 'X-Nomad-Token': 'test-token' },
                tls: {
                    ca: Buffer.from('pem:/etc/nomad/ca.pem'),
                    cert: Buffer.from('pem:/etc/nomad/cert.pem'),
                    key: Buffer.from('pem:/etc/nomad/key.pem'),
                    rejectUnauthorized: true,
                },
                timeout: 10000,
            });

            const formattedHttpError = testWatcher['errorForRegistryLog'](
                new HttpError({
                    status: 401,
                    statusText: 'Unauthorized',
                    headers: new Headers(),
                    data: { error: 'denied' },
                    url: 'https://registry.example.com/v2/',
                }),
            );
            expect(formattedHttpError).toBe(
                'Registry request failed (HTTP 401)',
            );
        } finally {
            readFileSpy.mockRestore();
        }
    });

    describe('mapContainerToContainerReport (#1445)', () => {
        test('should evaluate changed to true when container in DB was in cooldown and watcher runs after cooldown expired', () => {
            const actualContainer = jest.requireActual(
                '../../../model/container',
            );
            const now = Date.now();
            const resultCreated = new Date(
                now - 3 * 24 * 3600 * 1000,
            ).toISOString();
            const lastChecked = new Date(
                now - 2.5 * 24 * 3600 * 1000,
            ).toISOString();

            const containerInDb = actualContainer.validate({
                id: 'nomad-cool-id',
                name: 'test',
                watcher: 'nomad',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
                checkedAt: lastChecked,
            });

            const containerWithResult = actualContainer.validate({
                id: 'nomad-cool-id',
                name: 'test',
                watcher: 'nomad',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
            });

            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                containerInDb,
            );
            (storeContainer.updateContainer as jest.Mock).mockImplementation(
                (c) => c,
            );

            const report =
                watcher.mapContainerToContainerReport(containerWithResult);
            expect(report.changed).toBe(true);
        });

        test('should evaluate changed to false on subsequent run after cooldown expired', () => {
            const actualContainer = jest.requireActual(
                '../../../model/container',
            );
            const now = Date.now();
            const resultCreated = new Date(
                now - 3 * 24 * 3600 * 1000,
            ).toISOString();
            const lastChecked = new Date(
                now - 0.5 * 24 * 3600 * 1000,
            ).toISOString();

            const containerInDb = actualContainer.validate({
                id: 'nomad-cool-id',
                name: 'test',
                watcher: 'nomad',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
                checkedAt: lastChecked,
                persistedUpdateAvailable: true,
            });

            const containerWithResult = actualContainer.validate({
                id: 'nomad-cool-id',
                name: 'test',
                watcher: 'nomad',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
            });

            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                containerInDb,
            );
            (storeContainer.updateContainer as jest.Mock).mockImplementation(
                (c) => c,
            );

            const report =
                watcher.mapContainerToContainerReport(containerWithResult);
            expect(report.changed).toBe(false);
        });
    });

    describe('Per-SemVer-kind cool-down delays (#1667)', () => {
        let watcher: Nomad;

        beforeEach(async () => {
            jest.clearAllMocks();
            watcher = new Nomad();
            await watcher.register('watcher', 'nomad', 'test', {
                delay: '1d',
                delaypatch: '6h',
                delayminor: '2d',
                delaymajor: '7d',
                delayfrom: 'created',
            });
        });

        test('validates delay* and delayfrom in Nomad Joi schema', () => {
            const schema = watcher.getConfigurationSchema();
            expect(
                schema.validate({
                    delay: '1d',
                    delaypatch: '0s',
                    delayminor: '3d',
                    delaymajor: '7d',
                    delayfrom: 'detected',
                }).error,
            ).toBeUndefined();
            expect(schema.validate({ delayminor: 'bad' }).error).toBeDefined();
        });

        test('cascades Job -> TaskGroup -> Task meta for delay* and updates on store-hit', async () => {
            const job = {
                ID: 'webapp',
                Name: 'webapp',
                Namespace: 'default',
                Type: 'service',
                Status: 'running',
                Stop: false,
                Meta: {
                    'getwud.app/watch.delay.major': '14d',
                    'getwud.app/watch.delay.from': 'detected',
                },
            };
            const group = {
                Name: 'web',
                Meta: {
                    'wud.watch.delay.patch': '0s',
                },
            };
            const task = {
                Name: 'nginx',
                Driver: 'docker',
                Config: { image: 'nginx:1.27.0' },
                Meta: {},
            };
            const mergedMeta = {
                ...job.Meta,
                ...group.Meta,
                ...task.Meta,
            };

            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                undefined,
            );

            const created = await watcher.mapNomadTaskToWudContainer({
                job,
                group,
                task,
                namespace: 'default',
                imageName: 'nginx:1.27.0',
                mergedMeta,
                architecture: 'amd64',
            });
            expect(created.delay).toBe('1d');
            expect(created.delayPatch).toBe('0s');
            expect(created.delayMinor).toBe('2d');
            expect(created.delayMajor).toBe('14d');
            expect(created.delayFrom).toBe('detected');

            // Store-hit update: task sets generic watch.delay=12h (overrides watcher per-kind defaults)
            (storeContainer.getContainer as jest.Mock).mockReturnValue(created);
            (storeContainer.updateContainer as jest.Mock).mockClear();

            const updated = await watcher.mapNomadTaskToWudContainer({
                job,
                group,
                task,
                namespace: 'default',
                imageName: 'nginx:1.27.0',
                mergedMeta: { 'wud.watch.delay': '12h' },
                architecture: 'amd64',
            });
            expect(updated.delay).toBe('12h');
            expect(updated.delayPatch).toBeUndefined();
            expect(updated.delayMinor).toBeUndefined();
            expect(updated.delayMajor).toBeUndefined();
            expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
        });

        test('mapContainerToContainerReport evaluates updateAvailable on stored container (for delayFrom=detected)', () => {
            const containerInDb = {
                id: 'nomad-detected',
                updateAvailable: false,
                isCoolingDown: true,
                resultChanged: jest.fn().mockReturnValue(false),
            } as any;
            const containerWithResult = {
                id: 'nomad-detected',
                updateAvailable: false,
            } as any;
            const storedUpdated = {
                id: 'nomad-detected',
                updateAvailable: true,
                isCoolingDown: false,
            } as any;
            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                containerInDb,
            );
            (storeContainer.updateContainer as jest.Mock).mockReturnValue(
                storedUpdated,
            );

            const report =
                watcher.mapContainerToContainerReport(containerWithResult);
            expect(report.container).toBe(storedUpdated);
            expect(report.changed).toBe(true);
        });

        test('validates delaystrategy/delaymaxcandidates and maps watch.delay.strategy meta (#1685)', async () => {
            const schema = watcher.getConfigurationSchema();
            expect(
                schema.validate({
                    delaystrategy: 'matured',
                    delaymaxcandidates: 50,
                }).error,
            ).toBeUndefined();
            expect(
                schema.validate({ delaystrategy: 'invalid' }).error,
            ).toBeDefined();

            await watcher.register('watcher', 'nomad', 'test', {
                url: 'http://localhost:4646',
                delay: '7d',
                delaystrategy: 'latest',
            });
            const job = {
                ID: 'webapp',
                Name: 'webapp',
                Namespace: 'default',
                Type: 'service',
                Status: 'running',
                Stop: false,
                Meta: {},
            };
            const group = { Name: 'web', Meta: {} };
            const task = {
                Name: 'nginx',
                Driver: 'docker',
                Config: { image: 'nginx:1.27.0' },
                Meta: {},
            };
            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                undefined,
            );
            const created = await watcher.mapNomadTaskToWudContainer({
                job,
                group,
                task,
                namespace: 'default',
                imageName: 'nginx:1.27.0',
                mergedMeta: { 'getwud.app/watch.delay.strategy': 'matured' },
                architecture: 'amd64',
            });
            expect(created.delayStrategy).toBe('matured');

            (storeContainer.getContainer as jest.Mock).mockReturnValue(created);
            (storeContainer.updateContainer as jest.Mock).mockClear();
            const updated = await watcher.mapNomadTaskToWudContainer({
                job,
                group,
                task,
                namespace: 'default',
                imageName: 'nginx:1.27.0',
                mergedMeta: {},
                architecture: 'amd64',
            });
            expect(updated.delayStrategy).toBe('latest');
            expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
        });
    });
});
