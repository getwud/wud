// @ts-nocheck
import Dockerode from 'dockerode';
import {
    Swarm,
    isServiceToWatch,
    buildContainerId,
    extractDigestFromImage,
    isServiceImageChanged,
    normalizeArchitecture,
} from './Swarm';
import { getLabelValue } from './label';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import * as registry from '../../../registry';
import { UnsupportedArtifactError } from '../../../registries/Registry';

jest.mock('dockerode');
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

describe('Swarm Watcher - Pure Helpers', () => {
    test('isServiceToWatch should evaluate watch label and defaults', () => {
        expect(isServiceToWatch(undefined, true)).toBe(true);
        expect(isServiceToWatch(undefined, false)).toBe(false);
        expect(isServiceToWatch('', true)).toBe(true);
        expect(isServiceToWatch('true', false)).toBe(true);
        expect(isServiceToWatch('TRUE', false)).toBe(true);
        expect(isServiceToWatch('false', true)).toBe(false);
        expect(isServiceToWatch('FALSE', true)).toBe(false);
    });

    test('buildContainerId should format container id with and without stack', () => {
        expect(buildContainerId('swarm_test', 'web', 'production')).toBe(
            'swarm_test_production_web',
        );
        expect(buildContainerId('swarm_test', 'web')).toBe('swarm_test_web');
    });

    test('extractDigestFromImage should extract digest when pinned with @sha256', () => {
        expect(
            extractDigestFromImage(
                'nginx:1.27.0@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc',
            ),
        ).toBe(
            'sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc',
        );
        expect(extractDigestFromImage('nginx:1.27.0')).toBeUndefined();
        expect(extractDigestFromImage(undefined)).toBeUndefined();
    });

    describe('isServiceImageChanged()', () => {
        const stored = (id: string, tag: string, digestRepo?: string) =>
            ({
                image: {
                    id,
                    tag: { value: tag },
                    digest: { repo: digestRepo, value: digestRepo },
                },
            }) as any;

        test('returns false when image spec and tag are unchanged', () => {
            expect(
                isServiceImageChanged(
                    stored('nginx:1.27.0@sha256:aaa', '1.27.0', 'sha256:aaa'),
                    'nginx:1.27.0@sha256:aaa',
                    '1.27.0',
                ),
            ).toBe(false);
        });

        test('returns true when image spec / image id changed', () => {
            expect(
                isServiceImageChanged(
                    stored('nginx:1.27.0@sha256:aaa', '1.27.0', 'sha256:aaa'),
                    'nginx:1.27.1@sha256:bbb',
                    '1.27.1',
                ),
            ).toBe(true);
        });

        test('returns true when tag changed but image spec / digest is the same', () => {
            expect(
                isServiceImageChanged(
                    stored('postgres@sha256:aaa', '16', 'sha256:aaa'),
                    'postgres@sha256:aaa',
                    '16.4',
                ),
            ).toBe(true);
        });

        test('returns true when digest in pinned image spec changed with same tag', () => {
            expect(
                isServiceImageChanged(
                    stored('nginx:latest@sha256:old', 'latest', 'sha256:old'),
                    'nginx:latest@sha256:new',
                    'latest',
                ),
            ).toBe(true);
        });

        test('compares against image spec without pinned digest', () => {
            expect(
                isServiceImageChanged(
                    stored('nginx:1.27.0', '1.27.0'),
                    'nginx:1.27.0',
                    '1.27.0',
                ),
            ).toBe(false);
            expect(
                isServiceImageChanged(
                    stored('nginx:1.27.0', '1.27.0'),
                    'nginx:1.27.1',
                    '1.27.1',
                ),
            ).toBe(true);
        });

        test('defaults tag to latest when tagName is omitted and image spec has no tag', () => {
            expect(
                isServiceImageChanged(stored('nginx', 'latest'), 'nginx'),
            ).toBe(false);
        });

        test('parses tag from image spec when tagName is omitted', () => {
            expect(
                isServiceImageChanged(
                    stored('nginx:1.27.0', '1.27.0'),
                    'nginx:1.27.0',
                ),
            ).toBe(false);
            expect(
                isServiceImageChanged(
                    stored('nginx:1.27.0', '1.27.0'),
                    'nginx:1.28.0',
                ),
            ).toBe(true);
        });

        test('returns true when container in store has no image', () => {
            expect(
                isServiceImageChanged({} as any, 'nginx:1.27.0', '1.27.0'),
            ).toBe(true);
        });
    });

    describe('normalizeArchitecture()', () => {
        test('normalizes x86_64 and amd64 to amd64', () => {
            expect(normalizeArchitecture('x86_64')).toBe('amd64');
            expect(normalizeArchitecture('amd64')).toBe('amd64');
            expect(normalizeArchitecture('X86_64')).toBe('amd64');
            expect(normalizeArchitecture('AMD64')).toBe('amd64');
        });

        test('normalizes aarch64 and arm64 to arm64', () => {
            expect(normalizeArchitecture('aarch64')).toBe('arm64');
            expect(normalizeArchitecture('arm64')).toBe('arm64');
            expect(normalizeArchitecture('AARCH64')).toBe('arm64');
            expect(normalizeArchitecture('ARM64')).toBe('arm64');
            expect(normalizeArchitecture('  aarch64  ')).toBe('arm64');
        });

        test('normalizes 32-bit ARM variants starting with arm to arm', () => {
            expect(normalizeArchitecture('armv7l')).toBe('arm');
            expect(normalizeArchitecture('armv6l')).toBe('arm');
            expect(normalizeArchitecture('armhf')).toBe('arm');
            expect(normalizeArchitecture('arm')).toBe('arm');
            expect(normalizeArchitecture('ARMV7L')).toBe('arm');
        });

        test('preserves other architectures', () => {
            expect(normalizeArchitecture('s390x')).toBe('s390x');
            expect(normalizeArchitecture('ppc64le')).toBe('ppc64le');
            expect(normalizeArchitecture('riscv64')).toBe('riscv64');
        });

        test('falls back to amd64 for empty or undefined architecture', () => {
            expect(normalizeArchitecture(undefined)).toBe('amd64');
            expect(normalizeArchitecture('')).toBe('amd64');
        });
    });

    test('getLabelValue should resolve canonical getwud.app/ and wud.* prefixes', () => {
        const labels = {
            'getwud.app/watch': 'true',
            'wud.tag.include': '^1\\.0',
            'wud/display.name': 'My App',
            'wud.getwud.io/stack': 'prod',
            'getwud.app/link.changelog':
                'https://github.com/my-org/app/releases',
            'wud.link.upstream': 'https://github.com/my-org/app',
            'wud/link.doc': 'https://docs.my-app.org',
        };
        expect(getLabelValue(labels, 'watch')).toBe('true');
        expect(getLabelValue(labels, 'tag.include')).toBe('^1\\.0');
        expect(getLabelValue(labels, 'display.name')).toBe('My App');
        expect(getLabelValue(labels, 'stack')).toBe('prod');
        expect(getLabelValue(labels, 'link.changelog')).toBe(
            'https://github.com/my-org/app/releases',
        );
        expect(getLabelValue(labels, 'link.upstream')).toBe(
            'https://github.com/my-org/app',
        );
        expect(getLabelValue(labels, 'link.doc')).toBe(
            'https://docs.my-app.org',
        );
        expect(getLabelValue(labels, 'nonexistent')).toBeUndefined();
        expect(getLabelValue(undefined, 'watch')).toBeUndefined();
    });
});

describe('Swarm Watcher - Configuration Schema', () => {
    let watcher: Swarm;

    beforeEach(() => {
        watcher = new Swarm();
        watcher.joi = require('joi');
    });

    test('validates default configuration', () => {
        const schema = watcher.getConfigurationSchema();
        const { value, error } = schema.validate({});
        expect(error).toBeUndefined();
        expect(value.socket).toBe('/var/run/docker.sock');
        expect(value.port).toBe(2375);
        expect(value.cron).toBe('0 * * * *');
        expect(value.jitter).toBe(60000);
        expect(value.watchbydefault).toBe(true);
        expect(value.watchatstart).toBe(true);
        expect(value.stacks).toEqual([]);
    });

    test('validates custom configuration with host and stacks', () => {
        const schema = watcher.getConfigurationSchema();
        const { value, error } = schema.validate({
            host: 'swarm-manager.local',
            port: 2376,
            stacks: 'prod, staging',
            watchbydefault: false,
        });
        expect(error).toBeUndefined();
        expect(value.host).toBe('swarm-manager.local');
        expect(value.port).toBe(2376);
        expect(value.stacks).toEqual(['prod', 'staging']);
        expect(value.watchbydefault).toBe(false);
    });

    test('rejects invalid port', () => {
        const schema = watcher.getConfigurationSchema();
        const { error } = schema.validate({ port: 99999 });
        expect(error).toBeDefined();
    });

    test('rejects invalid cron expression', () => {
        const schema = watcher.getConfigurationSchema();
        const { error } = schema.validate({ cron: 'not-a-cron' });
        expect(error).toBeDefined();
    });
});

describe('Swarm Watcher - Architecture Detection', () => {
    let watcher: Swarm;
    let mockDocker: any;

    beforeEach(() => {
        jest.clearAllMocks();
        watcher = new Swarm();
        mockDocker = {
            listNodes: jest.fn(),
            info: jest.fn(),
        };
        watcher.docker = mockDocker;
    });

    test('resolves and normalizes architecture from nodes (aarch64 -> arm64)', async () => {
        mockDocker.listNodes.mockResolvedValue([
            {
                Description: {
                    Platform: {
                        Architecture: 'aarch64',
                        OS: 'linux',
                    },
                },
            },
        ]);
        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('arm64');
    });

    test('resolves and normalizes architecture from nodes (x86_64 -> amd64)', async () => {
        mockDocker.listNodes.mockResolvedValue([
            {
                Description: {
                    Platform: {
                        Architecture: 'x86_64',
                        OS: 'linux',
                    },
                },
            },
        ]);
        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('amd64');
    });

    test('resolves and normalizes 32-bit arm architecture from nodes (armv7l -> arm)', async () => {
        mockDocker.listNodes.mockResolvedValue([
            {
                Description: {
                    Platform: {
                        Architecture: 'armv7l',
                        OS: 'linux',
                    },
                },
            },
        ]);
        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('arm');
    });

    test('falls back to docker info when listNodes returns empty array', async () => {
        mockDocker.listNodes.mockResolvedValue([]);
        mockDocker.info.mockResolvedValue({ Architecture: 'aarch64' });

        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('arm64');
    });

    test('falls back to docker info when listNodes fails', async () => {
        mockDocker.listNodes.mockRejectedValue(new Error('Permission denied'));
        mockDocker.info.mockResolvedValue({ Architecture: 'x86_64' });

        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('amd64');
    });

    test('falls back to amd64 when both listNodes and info fail', async () => {
        mockDocker.listNodes.mockRejectedValue(new Error('Swarm error'));
        mockDocker.info.mockRejectedValue(new Error('Info error'));

        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('amd64');
    });

    test('falls back to amd64 when nodes and info provide no architecture', async () => {
        mockDocker.listNodes.mockResolvedValue([{ Description: {} }]);
        mockDocker.info.mockResolvedValue({});

        const arch = await watcher.getClusterArchitecture();
        expect(arch).toBe('amd64');
    });
});

describe('Swarm Watcher - Service Discovery & Mapping', () => {
    let watcher: Swarm;
    let mockDocker: any;

    beforeEach(async () => {
        jest.clearAllMocks();
        watcher = new Swarm();

        mockDocker = {
            listServices: jest.fn(),
            listNodes: jest.fn().mockResolvedValue([
                {
                    Description: {
                        Platform: {
                            Architecture: 'x86_64',
                            OS: 'linux',
                        },
                    },
                },
            ]),
            info: jest.fn().mockResolvedValue({ Architecture: 'x86_64' }),
        };
        (Dockerode as unknown as jest.Mock).mockImplementation(
            () => mockDocker,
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

        (storeContainer.getContainers as jest.Mock).mockReturnValue([]);
        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);

        await watcher.register('watcher', 'swarm', 'test', {
            socket: '/var/run/docker.sock',
            watchbydefault: true,
            watchatstart: false,
        });
    });

    test('should warn and return empty array if node is not a swarm manager', async () => {
        mockDocker.listServices.mockRejectedValue(
            new Error(
                'This node is not a swarm manager. Use "docker swarm init" to connect.',
            ),
        );

        const containers = await watcher.getContainers();
        expect(containers).toEqual([]);
    });

    test('should discover and map Swarm services with stack and labels', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'service_1',
                Spec: {
                    Name: 'prod-stack_web',
                    Labels: {
                        'com.docker.stack.namespace': 'prod-stack',
                        'getwud.app/display.name': 'Production Web',
                        'getwud.app/tag.include': '^1\\.27',
                    },
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.27.0@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc',
                        },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        const c = containers[0];
        expect(c.id).toBe('test_prod-stack_prod-stack_web');
        expect(c.name).toBe('prod-stack_web');
        expect(c.stack).toBe('prod-stack');
        expect(c.displayName).toBe('Production Web');
        expect(c.includeTags).toBe('^1\\.27');
        expect(c.image.name).toBe('nginx');
        expect(c.image.tag.value).toBe('1.27.0');
        expect(c.image.tag.semver).toBe(true);
        expect(c.image.digest.repo).toBe(
            'sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc',
        );
        expect(c.image.architecture).toBe('amd64');
    });

    test('should map service container with normalized arm64 architecture on aarch64 swarm node', async () => {
        mockDocker.listNodes.mockResolvedValue([
            {
                Description: {
                    Platform: {
                        Architecture: 'aarch64',
                        OS: 'linux',
                    },
                },
            },
        ]);
        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'service_arm64',
                Spec: {
                    Name: 'web-arm',
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.27.0',
                        },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.architecture).toBe('arm64');
    });

    test('should map the watch.delay.from label to delayFrom (case-insensitive)', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'service_1',
                Spec: {
                    Name: 'web',
                    Labels: {
                        'getwud.app/watch.delay': '7d',
                        'getwud.app/watch.delay.from': 'Detected',
                    },
                    TaskTemplate: {
                        ContainerSpec: { Image: 'nginx:1.27.0' },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers[0].delay).toBe('7d');
        expect(containers[0].delayFrom).toBe('detected');
    });

    test('should ignore an unknown watch.delay.from value with a warning', async () => {
        const warn = jest.spyOn(watcher.log, 'warn');
        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'service_1',
                Spec: {
                    Name: 'web',
                    Labels: { 'wud.watch.delay.from': 'yesterday' },
                    TaskTemplate: {
                        ContainerSpec: { Image: 'nginx:1.27.0' },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].delayFrom).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('"yesterday"'),
        );
    });

    test('Swarm keeps verified versions across scans and drops them on a source change', async () => {
        const Labels = {
            'getwud.app/version.source': 'label:build',
            'org.opencontainers.image.version': '9.0',
            build: '8.0',
        };
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels,
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.0.0@sha256:' + 'a'.repeat(64),
                        },
                    },
                },
            },
        ]);
        const [current] = await watcher.getContainers();
        expect(current.labels['wud.version.source']).toBe('label:build');
        expect(current.image.version).toBeUndefined();
        current.image.version = '1.0';
        storeContainer.getContainer.mockReturnValue(current);
        expect((await watcher.getContainers())[0].image.version).toBe('1.0');
        Labels['getwud.app/version.source'] = 'env:VERSION';
        expect(
            (await watcher.getContainers())[0].image.version,
        ).toBeUndefined();
        delete Labels['getwud.app/version.source'];
        expect((await watcher.getContainers())[0].image.version).toBe('9.0');
    });

    test('should update and clear delayFrom on a stored service when the label changes', async () => {
        const service = (labels: Record<string, string>) => [
            {
                Spec: {
                    Name: 'web',
                    Labels: labels,
                    TaskTemplate: {
                        ContainerSpec: { Image: 'nginx:1.0.0' },
                    },
                },
            },
        ];
        const existing: any = {
            id: 'test_web',
            name: 'web',
            watcher: 'test',
            image: {
                id: 'nginx:1.0.0',
                name: 'nginx',
                tag: { value: '1.0.0', semver: true },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                digest: { watch: false },
            },
            result: { tag: '1.0.0' },
            labels: {},
            displayName: 'web',
            displayIcon: 'mdi:docker',
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        mockDocker.listServices.mockResolvedValue(
            service({ 'wud.watch.delay.from': 'detected' }),
        );
        let containers = await watcher.getContainers();
        expect(containers[0].delayFrom).toBe('detected');
        expect(storeContainer.updateContainer).toHaveBeenCalledWith(
            expect.objectContaining({ delayFrom: 'detected' }),
        );

        (storeContainer.updateContainer as jest.Mock).mockClear();
        mockDocker.listServices.mockResolvedValue(service({}));
        containers = await watcher.getContainers();
        expect(containers[0].delayFrom).toBeUndefined();
        expect(storeContainer.updateContainer).toHaveBeenCalled();
    });

    test('should respect watch.digest=true for semver tags in getContainers', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'service_digest',
                Spec: {
                    Name: 'immich',
                    Labels: {
                        'getwud.app/watch.digest': 'true',
                    },
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'ghcr.io/immich-app/immich-server:v3',
                        },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.tag.semver).toBe(true);
        expect(containers[0].image.digest.watch).toBe(true);
    });

    test('should filter out services with watch=false', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'service_ignored',
                Spec: {
                    Name: 'ignored_worker',
                    Labels: {
                        'wud.watch': 'false',
                    },
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'redis:7.0',
                        },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(0);
    });

    test('should respect stacks configuration filter', async () => {
        watcher.configuration.stacks = ['frontend'];

        mockDocker.listServices.mockResolvedValue([
            {
                ID: 'svc_frontend',
                Spec: {
                    Name: 'frontend_web',
                    Labels: {
                        'com.docker.stack.namespace': 'frontend',
                    },
                    TaskTemplate: {
                        ContainerSpec: { Image: 'nginx:1.27' },
                    },
                },
            },
            {
                ID: 'svc_backend',
                Spec: {
                    Name: 'backend_api',
                    Labels: {
                        'com.docker.stack.namespace': 'backend',
                    },
                    TaskTemplate: {
                        ContainerSpec: { Image: 'node:20' },
                    },
                },
            },
        ]);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].name).toBe('frontend_web');
    });

    test('should prune removed services from container store', async () => {
        mockDocker.listServices.mockResolvedValue([]);
        (storeContainer.getContainers as jest.Mock).mockReturnValue([
            { id: 'test_old_service', name: 'old_service', watcher: 'test' },
        ]);

        await watcher.getContainers();
        expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
            'test_old_service',
        );
    });

    test('should update container watcher in store when watcher name differs', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels: {},
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.0.0',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        const existing = {
            id: 'test_web',
            name: 'web',
            watcher: 'old-swarm',
            image: {
                id: 'nginx:1.0.0',
                tag: { value: '1.0.0' },
            },
            result: { tag: '1.0.0' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers[0].watcher).toBe('test');
        expect(storeContainer.updateContainer).toHaveBeenCalledWith(
            expect.objectContaining({
                watcher: 'test',
            }),
        );
    });

    test('should update container labels and label-derived attributes when image is unchanged (fixes #1549)', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels: {
                        'wud.tag.include': '^1\\.0\\.',
                        'wud.tag.exclude': '^1\\.0\\.0$',
                        'wud.tag.transform': '^(\\d+\\.\\d+\\.\\d+) => $1',
                        'wud.link.template': 'https://example.com/${tag}',
                        'wud.display.name': 'Custom Web Service',
                        'wud.display.icon': 'mdi:web',
                        'wud.trigger.include': 'slack',
                        'wud.trigger.exclude': 'discord',
                        'wud.watch.delay': '10m',
                        'custom.label': 'foo',
                    },
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.0.0',
                            Labels: {
                                'container.label': 'bar',
                            },
                        },
                    },
                },
            },
        ]);
        const existing = {
            id: 'test_web',
            name: 'web',
            watcher: 'test',
            image: {
                id: 'nginx:1.0.0',
                name: 'nginx',
                tag: { value: '1.0.0', semver: true },
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                digest: { watch: false },
            },
            result: { tag: '1.0.0' },
            error: undefined,
            labels: {},
            includeTags: undefined,
            excludeTags: undefined,
            transformTags: undefined,
            linkTemplate: undefined,
            displayName: 'web',
            displayIcon: 'mdi:docker',
            triggerInclude: undefined,
            triggerExclude: undefined,
            delay: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].labels).toEqual({
            'wud.tag.include': '^1\\.0\\.',
            'wud.tag.exclude': '^1\\.0\\.0$',
            'wud.tag.transform': '^(\\d+\\.\\d+\\.\\d+) => $1',
            'wud.link.template': 'https://example.com/${tag}',
            'wud.display.name': 'Custom Web Service',
            'wud.display.icon': 'mdi:web',
            'wud.trigger.include': 'slack',
            'wud.trigger.exclude': 'discord',
            'wud.watch.delay': '10m',
            'custom.label': 'foo',
            'container.label': 'bar',
        });
        expect(containers[0].includeTags).toBe('^1\\.0\\.');
        expect(containers[0].excludeTags).toBe('^1\\.0\\.0$');
        expect(containers[0].transformTags).toBe('^(\\d+\\.\\d+\\.\\d+) => $1');
        expect(containers[0].linkTemplate).toBe('https://example.com/${tag}');
        expect(containers[0].displayName).toBe('Custom Web Service');
        expect(containers[0].displayIcon).toBe('mdi:web');
        expect(containers[0].triggerInclude).toBe('slack');
        expect(containers[0].triggerExclude).toBe('discord');
        expect(containers[0].delay).toBe('10m');
        expect(storeContainer.updateContainer).toHaveBeenCalledWith(
            expect.objectContaining({
                includeTags: '^1\\.0\\.',
                excludeTags: '^1\\.0\\.0$',
            }),
        );
    });

    test('should re-evaluate container when service image tag changes and bypass stale store entry', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels: {},
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.27.1@sha256:new',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        const existing = {
            id: 'test_web',
            name: 'web',
            watcher: 'test',
            image: {
                id: 'nginx:1.27.0@sha256:old',
                tag: { value: '1.27.0', semver: true },
                registry: { name: 'hub' },
                digest: { repo: 'sha256:old', value: 'sha256:old' },
            },
            result: { tag: '1.27.1' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0].image.tag.value).toBe('1.27.1');
        expect(containers[0].image.id).toBe('nginx:1.27.1@sha256:new');
        expect(containers[0].image.digest.repo).toBe('sha256:new');
    });

    test('should re-evaluate container when service image digest changes with same tag', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels: {},
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:latest@sha256:repulled',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        const existing = {
            id: 'test_web',
            name: 'web',
            watcher: 'test',
            image: {
                id: 'nginx:latest@sha256:old',
                tag: { value: 'latest', semver: false },
                registry: { name: 'hub' },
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
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'db',
                    Labels: {},
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'postgres:16.4@sha256:same',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        const existing = {
            id: 'test_db',
            name: 'db',
            watcher: 'test',
            image: {
                id: 'postgres:16@sha256:same',
                tag: { value: '16', semver: false },
                registry: { name: 'hub' },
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

    test('should preserve snooze state and result when service image changes', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels: {},
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.27.1',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        const snoozedUntil = Date.UTC(2099, 0, 1);
        const existing = {
            id: 'test_web',
            name: 'web',
            watcher: 'test',
            image: {
                id: 'nginx:1.27.0',
                tag: { value: '1.27.0', semver: true },
                registry: { name: 'hub' },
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

    test('should reuse store entry when service image is unchanged', async () => {
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'web',
                    Labels: {},
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.27.0',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        const existing = {
            id: 'test_web',
            name: 'web',
            watcher: 'test',
            image: {
                id: 'nginx:1.27.0',
                tag: { value: '1.27.0', semver: true },
                registry: { name: 'hub' },
            },
            result: { tag: '1.27.0' },
            error: undefined,
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(existing);

        const containers = await watcher.getContainers();
        expect(containers).toHaveLength(1);
        expect(containers[0]).toBe(existing);
    });

    test('should resolve OCI upstream and documentation links on Swarm service and avoid spurious store updates on subsequent watch cycle (#1620)', async () => {
        const serviceSpec = {
            Spec: {
                Name: 'api',
                Labels: {
                    'org.opencontainers.image.source':
                        'https://github.com/getwud/wud.git',
                    'org.opencontainers.image.documentation':
                        'https://getwud.github.io/wud/',
                },
                TaskTemplate: {
                    ContainerSpec: {
                        Image: 'ghcr.io/getwud/wud:9.10.0',
                        Labels: {},
                    },
                },
            },
        };
        mockDocker.listServices.mockResolvedValue([serviceSpec]);
        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);

        // Cycle 1: initial discovery
        const firstRun = await watcher.getContainers();
        expect(firstRun).toHaveLength(1);
        expect(firstRun[0].upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(firstRun[0].documentationUrl).toBe(
            'https://getwud.github.io/wud/',
        );

        // Cycle 2: cache-hit with identical labels -> must NOT trigger spurious updateContainer
        (storeContainer.getContainer as jest.Mock).mockReturnValue(firstRun[0]);
        (storeContainer.updateContainer as jest.Mock).mockClear();

        const secondRun = await watcher.getContainers();
        expect(secondRun).toHaveLength(1);
        expect(secondRun[0].upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(secondRun[0].documentationUrl).toBe(
            'https://getwud.github.io/wud/',
        );
        expect(storeContainer.updateContainer).not.toHaveBeenCalled();
    });

    test('should fall back to OCI labels on Swarm cache-hit when explicit wud.link.upstream is removed (#1620)', async () => {
        const initialSpec = {
            Spec: {
                Name: 'api',
                Labels: {
                    'wud.link.upstream': 'https://custom.example.com/repo',
                    'org.opencontainers.image.source':
                        'https://github.com/getwud/wud.git',
                },
                TaskTemplate: {
                    ContainerSpec: {
                        Image: 'ghcr.io/getwud/wud:9.10.0',
                        Labels: {},
                    },
                },
            },
        };
        mockDocker.listServices.mockResolvedValue([initialSpec]);
        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);

        const [stored] = await watcher.getContainers();
        expect(stored.upstreamUrl).toBe('https://custom.example.com/repo');

        // Remove explicit wud.link.upstream on next cycle
        mockDocker.listServices.mockResolvedValue([
            {
                Spec: {
                    Name: 'api',
                    Labels: {
                        'org.opencontainers.image.source':
                            'https://github.com/getwud/wud.git',
                    },
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'ghcr.io/getwud/wud:9.10.0',
                            Labels: {},
                        },
                    },
                },
            },
        ]);
        (storeContainer.getContainer as jest.Mock).mockReturnValue(stored);
        (storeContainer.updateContainer as jest.Mock).mockClear();

        const [updated] = await watcher.getContainers();
        expect(updated.upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
    });
});

describe('Swarm Watcher - Version Lookup & Watch Cycle', () => {
    let watcher: Swarm;

    beforeEach(async () => {
        jest.clearAllMocks();
        (storeContainer.getContainers as jest.Mock).mockReturnValue([]);
        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);
        watcher = new Swarm();
        await watcher.register('watcher', 'swarm', 'test', {});
    });

    test('watch should run cycle and emit watcher events', async () => {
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
            labels: { 'getwud.app/watch.digest': 'true' },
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
            id: 'swarm_firefly',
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

    test('findNewVersion should respect getwud.app/watch.digest=false over registry shouldWatchDigest=true (fixes #1337)', async () => {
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
            id: 'swarm_firefly',
            labels: { 'getwud.app/watch.digest': 'false' },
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
            name: 'test-swarm',
            watcher: 'swarm',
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
            name: 'test-swarm',
            watcher: 'swarm',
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

    test('watch cycle updates container and store when service image changes', async () => {
        let currentImage = 'nginx:1.27.0@sha256:old';
        watcher.docker = {
            listServices: jest.fn().mockImplementation(async () => [
                {
                    ID: 'svc_web',
                    Spec: {
                        Name: 'web',
                        Labels: {},
                        TaskTemplate: {
                            ContainerSpec: {
                                Image: currentImage,
                            },
                        },
                    },
                },
            ]),
            listNodes: jest.fn().mockResolvedValue([
                {
                    Description: {
                        Platform: {
                            Architecture: 'x86_64',
                            OS: 'linux',
                        },
                    },
                },
            ]),
        } as any;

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

        // Service updated to 1.27.1
        currentImage = 'nginx:1.27.1@sha256:new';
        reports = await watcher.watch();
        expect(reports).toHaveLength(1);
        expect(reports[0].container.image.tag.value).toBe('1.27.1');
        expect(reports[0].container.image.id).toBe('nginx:1.27.1@sha256:new');
    });

    describe('one-shot mode', () => {
        const originalRunMode = process.env.WUD_RUN_MODE;

        beforeEach(() => {
            process.env.WUD_RUN_MODE = 'oneshot';
        });

        afterEach(() => {
            if (originalRunMode === undefined) {
                delete process.env.WUD_RUN_MODE;
            } else {
                process.env.WUD_RUN_MODE = originalRunMode;
            }
        });

        test('init should disable cron and watchatstart in one-shot mode', async () => {
            const cronMock = require('node-cron');
            cronMock.schedule.mockClear();
            storeContainer.getContainers.mockClear();

            const oneshotWatcher = new Swarm();
            await oneshotWatcher.register('watcher', 'swarm', 'test', {
                cron: '0 * * * *',
                watchatstart: true,
            });

            expect(cronMock.schedule).not.toHaveBeenCalled();
            expect(storeContainer.getContainers).not.toHaveBeenCalled();
            expect(oneshotWatcher.watchCron).toBeUndefined();
            expect(oneshotWatcher.watchCronTimeout).toBeUndefined();
        });

        test('mapContainerToContainerReport should be stateless in one-shot mode', () => {
            storeContainer.getContainer.mockClear();
            storeContainer.insertContainer.mockClear();
            storeContainer.updateContainer.mockClear();

            const containerWithUpdate = {
                id: 'swarm-c1',
                updateAvailable: true,
            };
            const reportWithUpdate =
                watcher.mapContainerToContainerReport(containerWithUpdate);
            expect(reportWithUpdate.container).toBe(containerWithUpdate);
            expect(reportWithUpdate.changed).toBe(true);

            const containerWithoutUpdate = {
                id: 'swarm-c2',
                updateAvailable: false,
            };
            const reportWithoutUpdate = watcher.mapContainerToContainerReport(
                containerWithoutUpdate,
            );
            expect(reportWithoutUpdate.container).toBe(containerWithoutUpdate);
            expect(reportWithoutUpdate.changed).toBe(false);

            expect(storeContainer.getContainer).not.toHaveBeenCalled();
            expect(storeContainer.insertContainer).not.toHaveBeenCalled();
            expect(storeContainer.updateContainer).not.toHaveBeenCalled();
        });

        test('getContainers should not query store or prune in one-shot mode', async () => {
            storeContainer.getContainer.mockClear();
            storeContainer.getContainers.mockClear();
            storeContainer.deleteContainer.mockClear();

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

            watcher.docker = {
                listServices: jest.fn().mockResolvedValue([
                    {
                        ID: 'srv1',
                        Spec: {
                            Name: 'myservice',
                            TaskTemplate: {
                                ContainerSpec: {
                                    Image: 'nginx:1.20',
                                },
                            },
                        },
                    },
                ]),
                listTasks: jest.fn().mockResolvedValue([]),
            };

            const containers = await watcher.getContainers();

            expect(containers).toHaveLength(1);
            expect(storeContainer.getContainer).not.toHaveBeenCalled();
            expect(storeContainer.getContainers).not.toHaveBeenCalled();
            expect(storeContainer.deleteContainer).not.toHaveBeenCalled();
        });
    });

    describe('getTagCandidates with dynamic tag filters', () => {
        let watcher: Swarm;

        beforeEach(() => {
            watcher = new Swarm();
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
                logMock as any,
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
                logMock as any,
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
                logMock as any,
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
                logMock as any,
            );
            expect(candidatesWithoutInclude).toEqual(['10.11.12-ls123']);
        });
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
                id: 'swarm-cool-id',
                name: 'test',
                watcher: 'swarm',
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
                id: 'swarm-cool-id',
                name: 'test',
                watcher: 'swarm',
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

            storeContainer.getContainer.mockReturnValue(containerInDb);
            storeContainer.updateContainer.mockImplementation((c) => c);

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
                id: 'swarm-cool-id',
                name: 'test',
                watcher: 'swarm',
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
                id: 'swarm-cool-id',
                name: 'test',
                watcher: 'swarm',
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

            storeContainer.getContainer.mockReturnValue(containerInDb);
            storeContainer.updateContainer.mockImplementation((c) => c);

            const report =
                watcher.mapContainerToContainerReport(containerWithResult);
            expect(report.changed).toBe(false);
        });
    });

    describe('Per-SemVer-kind cool-down delays (#1667)', () => {
        let watcher: Swarm;
        let mockDocker: any;

        beforeEach(async () => {
            jest.clearAllMocks();
            mockDocker = {
                listServices: jest.fn().mockResolvedValue([]),
                listNodes: jest.fn().mockResolvedValue([]),
                info: jest.fn().mockResolvedValue({ Architecture: 'amd64' }),
            };
            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                undefined,
            );
            (storeContainer.getContainers as jest.Mock).mockReturnValue([]);
            watcher = new Swarm();
            await watcher.register('watcher', 'swarm', 'test', {
                delay: '1d',
                delaypatch: '6h',
                delayminor: '2d',
                delaymajor: '7d',
                delayfrom: 'detected',
            });
            watcher.docker = mockDocker;
        });

        test('validates delaypatch/delayminor/delaymajor in Swarm Joi schema', () => {
            const schema = watcher.getConfigurationSchema();
            expect(
                schema.validate({
                    delay: '1d',
                    delaypatch: '0s',
                    delayminor: '2d',
                    delaymajor: '7d',
                    delayfrom: 'detected',
                }).error,
            ).toBeUndefined();
            expect(
                schema.validate({ delaymajor: 'invalid' }).error,
            ).toBeDefined();
        });

        test('maps per-kind delay labels and watcher defaults, and updates on store-hit', async () => {
            const serviceSpec = (labels: Record<string, string>) => ({
                Spec: {
                    Name: 'web',
                    Labels: labels,
                    TaskTemplate: {
                        ContainerSpec: {
                            Image: 'nginx:1.27.0',
                            Labels: {},
                        },
                    },
                },
            });

            mockDocker.listServices.mockResolvedValue([
                serviceSpec({
                    'getwud.app/watch.delay.patch': '0s',
                    'getwud.app/watch.delay.major': '14d',
                }),
            ]);

            const [created] = await watcher.getContainers();
            expect(created.delay).toBe('1d');
            expect(created.delayPatch).toBe('0s');
            expect(created.delayMinor).toBe('2d');
            expect(created.delayMajor).toBe('14d');
            expect(created.delayFrom).toBe('detected');

            // Store-hit update: service sets generic watch.delay=12h (overrides watcher per-kind defaults)
            (storeContainer.getContainer as jest.Mock).mockReturnValue(created);
            (storeContainer.updateContainer as jest.Mock).mockClear();
            mockDocker.listServices.mockResolvedValue([
                serviceSpec({
                    'wud.watch.delay': '12h',
                }),
            ]);

            const [updated] = await watcher.getContainers();
            expect(updated.delay).toBe('12h');
            expect(updated.delayPatch).toBeUndefined();
            expect(updated.delayMinor).toBeUndefined();
            expect(updated.delayMajor).toBeUndefined();
            expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
        });

        test('validates delaystrategy/delaymaxcandidates and maps watch.delay.strategy label (#1685)', async () => {
            const schema = watcher.getConfigurationSchema();
            expect(
                schema.validate({
                    delaystrategy: 'matured',
                    delaymaxcandidates: 25,
                }).error,
            ).toBeUndefined();
            expect(
                schema.validate({ delaystrategy: 'bad' }).error,
            ).toBeDefined();

            await watcher.register('watcher', 'swarm', 'test', {
                delay: '7d',
                delaystrategy: 'latest',
            });
            watcher.docker = mockDocker;
            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                undefined,
            );
            mockDocker.listServices.mockResolvedValue([
                {
                    Spec: {
                        Name: 'web',
                        Labels: {
                            'getwud.app/watch.delay.strategy': 'matured',
                        },
                        TaskTemplate: {
                            ContainerSpec: {
                                Image: 'nginx:1.27.0',
                                Labels: {},
                            },
                        },
                    },
                },
            ]);
            const [created] = await watcher.getContainers();
            expect(created.delayStrategy).toBe('matured');

            (storeContainer.getContainer as jest.Mock).mockReturnValue(created);
            (storeContainer.updateContainer as jest.Mock).mockClear();
            mockDocker.listServices.mockResolvedValue([
                {
                    Spec: {
                        Name: 'web',
                        Labels: {},
                        TaskTemplate: {
                            ContainerSpec: {
                                Image: 'nginx:1.27.0',
                                Labels: {},
                            },
                        },
                    },
                },
            ]);
            const [updated] = await watcher.getContainers();
            expect(updated.delayStrategy).toBe('latest');
            expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
        });
    });
});
