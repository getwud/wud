// @ts-nocheck
// ─── Mock all dependencies ────────────────────────────────────────────────────

jest.mock('@kubernetes/client-node', () => ({
    KubeConfig: jest.fn(),
    AppsV1Api: jest.fn(),
    CoreV1Api: jest.fn(),
    BatchV1Api: jest.fn(),
}));
jest.mock('node-cron', () => {
    const actual = jest.requireActual('node-cron');
    return {
        ...actual,
        default: {
            ...actual.default,
            schedule: jest.fn(),
            validate: actual.validate,
        },
        schedule: jest.fn(),
        validate: actual.validate,
    };
});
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
jest.mock('../../../model/container', () => {
    const actual = jest.requireActual('../../../model/container');
    return {
        ...actual,
        validate: jest.fn(),
        fullName: jest.fn(actual.fullName),
    };
});
jest.mock('../../../tag', () => ({
    ...jest.requireActual('../../../tag'),
    parse: jest.fn(),
    isGreater: jest.fn(),
    transform: jest.fn(),
}));
jest.mock('../../../prometheus/watcher');
jest.mock('../../../model/imageRef');

import {
    Kubernetes,
    isWorkloadToWatch,
    extractDigestFromImageID,
    buildContainerId,
    isWorkloadImageChanged,
} from './Kubernetes';
import { getAnnotationValue } from './annotation';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import * as registry from '../../../registry';
import {
    validate as validateContainer,
    fullName,
} from '../../../model/container';

import {
    KubeConfig,
    AppsV1Api,
    CoreV1Api,
    BatchV1Api,
} from '@kubernetes/client-node';
import mockCron from 'node-cron';
import mockParse from '../../../model/imageRef';
import * as mockTag from '../../../tag';
import * as mockPrometheus from '../../../prometheus/watcher';
import { UnsupportedArtifactError } from '../../../registries/Registry';

// ─── Mock helpers ─────────────────────────────────────────────────────────────

const makeDeployment = (overrides: any = {}) => ({
    metadata: {
        name: 'my-deployment',
        namespace: 'default',
        annotations: {},
        ...overrides.metadata,
    },
    spec: {
        selector: { matchLabels: { app: 'my-deployment' } },
        template: {
            spec: {
                containers: [{ name: 'nginx', image: 'nginx:1.27' }],
            },
        },
        ...(overrides.spec ?? {}),
    },
    status: {},
    ...overrides,
});

const makePod = (
    imageID: string = 'docker-pullable://nginx@sha256:abc123',
    containerName: string = 'nginx',
) => ({
    status: {
        phase: 'Running',
        containerStatuses: [{ name: containerName, imageID }],
    },
});

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('Kubernetes Watcher', () => {
    let kubernetes: Kubernetes;
    let mockAppsV1Api: any;
    let mockCoreV1Api: any;
    let mockBatchV1Api: any;
    let mockSchedule: any;
    let mockKubeConfigInstance: any;

    beforeEach(async () => {
        jest.clearAllMocks();

        // Setup cron mock
        mockSchedule = { stop: jest.fn() };
        mockCron.schedule.mockReturnValue(mockSchedule);

        // Setup K8s API mocks
        mockAppsV1Api = {
            listNamespacedDeployment: jest.fn(),
            listDeploymentForAllNamespaces: jest.fn(),
            listNamespacedStatefulSet: jest.fn(),
            listStatefulSetForAllNamespaces: jest.fn(),
            listNamespacedDaemonSet: jest.fn(),
            listDaemonSetForAllNamespaces: jest.fn(),
        };
        mockCoreV1Api = {
            listNode: jest.fn(),
            listNamespacedPod: jest.fn(),
        };
        mockBatchV1Api = {
            listNamespacedCronJob: jest.fn(),
            listCronJobForAllNamespaces: jest.fn(),
        };

        mockKubeConfigInstance = {
            loadFromCluster: jest.fn(),
            loadFromFile: jest.fn(),
            makeApiClient: jest.fn().mockImplementation((ApiClass) => {
                if (ApiClass === AppsV1Api) return mockAppsV1Api;
                if (ApiClass === CoreV1Api) return mockCoreV1Api;
                if (ApiClass === BatchV1Api) return mockBatchV1Api;
            }),
        };
        KubeConfig.mockImplementation(() => mockKubeConfigInstance);

        // Setup store mocks
        storeContainer.getContainers.mockReturnValue([]);
        storeContainer.getContainer.mockReturnValue(undefined);
        storeContainer.insertContainer.mockImplementation((c) => c);
        storeContainer.updateContainer.mockImplementation((c) => c);
        storeContainer.deleteContainer.mockImplementation(() => {});

        // Setup registry mocks
        registry.getState.mockReturnValue({ registry: {} });

        // Setup event mocks
        event.emitWatcherStart.mockImplementation(() => {});
        event.emitWatcherStop.mockImplementation(() => {});
        event.emitContainerReport.mockImplementation(() => {});
        event.emitContainerReports.mockImplementation(() => {});

        // Setup tag mocks
        mockTag.parse.mockReturnValue({ major: 1, minor: 27, patch: 0 });
        mockTag.isGreater.mockReturnValue(false);
        mockTag.transform.mockImplementation((_, tag) => tag);

        // Setup prometheus mock
        const mockGauge = { set: jest.fn() };
        mockPrometheus.getWatchContainerGauge.mockReturnValue(mockGauge);

        // Setup model container mock
        fullName.mockReturnValue('test_container');
        validateContainer.mockImplementation((c) => c);

        // Setup default empty responses for APIs
        mockAppsV1Api.listNamespacedDeployment.mockResolvedValue({ items: [] });
        mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
            items: [],
        });
        mockAppsV1Api.listNamespacedStatefulSet.mockResolvedValue({
            items: [],
        });
        mockAppsV1Api.listStatefulSetForAllNamespaces.mockResolvedValue({
            items: [],
        });
        mockAppsV1Api.listNamespacedDaemonSet.mockResolvedValue({ items: [] });
        mockAppsV1Api.listDaemonSetForAllNamespaces.mockResolvedValue({
            items: [],
        });
        mockBatchV1Api.listNamespacedCronJob.mockResolvedValue({ items: [] });
        mockBatchV1Api.listCronJobForAllNamespaces.mockResolvedValue({
            items: [],
        });

        // Setup parse mock
        mockParse.mockReturnValue({
            domain: 'docker.io',
            path: 'library/nginx',
            tag: '1.27',
        });

        // Setup node list mock (default: amd64 node)
        mockCoreV1Api.listNode.mockResolvedValue({
            items: [
                { metadata: { labels: { 'kubernetes.io/arch': 'amd64' } } },
            ],
        });

        // Setup pod list mock (default: one running pod)
        mockCoreV1Api.listNamespacedPod.mockResolvedValue({
            items: [makePod()],
        });

        kubernetes = new Kubernetes();
    });

    // ─── Pure functions ───────────────────────────────────────────────────────

    describe('isWorkloadToWatch()', () => {
        test('returns true when annotation is "true"', () => {
            expect(isWorkloadToWatch('true', false)).toBe(true);
        });

        test('returns false when annotation is "false"', () => {
            expect(isWorkloadToWatch('false', true)).toBe(false);
        });

        test('uses watchByDefault when annotation is undefined', () => {
            expect(isWorkloadToWatch(undefined, true)).toBe(true);
            expect(isWorkloadToWatch(undefined, false)).toBe(false);
        });

        test('uses watchByDefault when annotation is empty string', () => {
            expect(isWorkloadToWatch('', true)).toBe(true);
        });

        test('is case insensitive', () => {
            expect(isWorkloadToWatch('TRUE', false)).toBe(true);
            expect(isWorkloadToWatch('False', true)).toBe(false);
        });
    });

    describe('extractDigestFromImageID()', () => {
        test('extracts digest from docker-pullable format', () => {
            expect(
                extractDigestFromImageID(
                    'docker-pullable://docker.io/library/nginx@sha256:abc123',
                ),
            ).toBe('sha256:abc123');
        });

        test('extracts digest from simple format', () => {
            expect(
                extractDigestFromImageID(
                    'docker.io/library/nginx@sha256:abc123',
                ),
            ).toBe('sha256:abc123');
        });

        test('returns undefined when no @ separator', () => {
            expect(
                extractDigestFromImageID('docker.io/library/nginx:1.27'),
            ).toBeUndefined();
        });

        test('returns undefined when imageID is undefined', () => {
            expect(extractDigestFromImageID(undefined)).toBeUndefined();
        });

        test('returns undefined when digest part does not start with sha256:', () => {
            expect(
                extractDigestFromImageID('image@notadigest'),
            ).toBeUndefined();
        });
    });

    describe('buildContainerId()', () => {
        test('builds correct id', () => {
            expect(
                buildContainerId('default', 'Deployment', 'my-app', 'nginx'),
            ).toBe('default_deployment_my-app_nginx');
        });

        test('lowercases kind', () => {
            expect(
                buildContainerId('prod', 'StatefulSet', 'db', 'postgres'),
            ).toBe('prod_statefulset_db_postgres');
        });
    });

    describe('isWorkloadImageChanged()', () => {
        const stored = (id: string, tag: string) =>
            ({ image: { id, tag: { value: tag } } }) as any;

        test('returns false when imageID and tag are unchanged', () => {
            mockParse.mockReturnValue({ path: 'nginx', tag: '1.27' });
            expect(
                isWorkloadImageChanged(stored('nginx@sha256:aaa', '1.27'), {
                    name: 'nginx',
                    image: 'nginx:1.27',
                    imageID: 'nginx@sha256:aaa',
                }),
            ).toBe(false);
        });

        test('returns true when imageID changed', () => {
            mockParse.mockReturnValue({ path: 'nginx', tag: '1.27' });
            expect(
                isWorkloadImageChanged(stored('nginx@sha256:aaa', '1.27'), {
                    name: 'nginx',
                    image: 'nginx:1.27',
                    imageID: 'nginx@sha256:bbb',
                }),
            ).toBe(true);
        });

        test('returns true when tag changed but imageID is the same', () => {
            mockParse.mockReturnValue({ path: 'postgres', tag: '16.4' });
            expect(
                isWorkloadImageChanged(stored('postgres@sha256:aaa', '16'), {
                    name: 'postgres',
                    image: 'postgres:16.4',
                    imageID: 'postgres@sha256:aaa',
                }),
            ).toBe(true);
        });

        test('compares against image name when imageID is not available', () => {
            mockParse.mockReturnValue({ path: 'nginx', tag: '1.27' });
            expect(
                isWorkloadImageChanged(stored('nginx:1.27', '1.27'), {
                    name: 'nginx',
                    image: 'nginx:1.27',
                }),
            ).toBe(false);
            mockParse.mockReturnValue({ path: 'nginx', tag: '1.28' });
            expect(
                isWorkloadImageChanged(stored('nginx:1.27', '1.27'), {
                    name: 'nginx',
                    image: 'nginx:1.28',
                }),
            ).toBe(true);
        });

        test('defaults tag to latest when image has no tag', () => {
            mockParse.mockReturnValue({ path: 'nginx' });
            expect(
                isWorkloadImageChanged(stored('nginx', 'latest'), {
                    name: 'nginx',
                    image: 'nginx',
                }),
            ).toBe(false);
        });
    });

    // ─── Configuration ────────────────────────────────────────────────────────

    describe('Configuration', () => {
        test('creates instance', () => {
            expect(kubernetes).toBeDefined();
            expect(kubernetes).toBeInstanceOf(Kubernetes);
        });

        test('has configuration schema', () => {
            const schema = kubernetes.getConfigurationSchema();
            expect(schema).toBeDefined();
        });

        test('validates default configuration', () => {
            expect(() => kubernetes.validateConfiguration({})).not.toThrow();
        });

        test('validates configuration with namespace', () => {
            expect(() =>
                kubernetes.validateConfiguration({ namespace: 'production' }),
            ).not.toThrow();
        });

        test('validates configuration with custom cron', () => {
            expect(() =>
                kubernetes.validateConfiguration({ cron: '*/5 * * * *' }),
            ).not.toThrow();
        });

        test('validates configuration with kubeconfig path', () => {
            expect(() =>
                kubernetes.validateConfiguration({
                    kubeconfig: '/home/user/.kube/config',
                }),
            ).not.toThrow();
        });

        test('rejects invalid cron', () => {
            expect(() =>
                kubernetes.validateConfiguration({ cron: 'not-a-cron' }),
            ).toThrow();
        });
    });

    // ─── Initialization ───────────────────────────────────────────────────────

    describe('Initialization', () => {
        test('inits with in-cluster config by default', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
            expect(mockKubeConfigInstance.loadFromCluster).toHaveBeenCalled();
            expect(mockKubeConfigInstance.loadFromFile).not.toHaveBeenCalled();
        });

        test('inits from kubeconfig file when specified', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                kubeconfig: '/home/user/.kube/config',
            });
            expect(mockKubeConfigInstance.loadFromFile).toHaveBeenCalledWith(
                '/home/user/.kube/config',
            );
        });

        test('schedules cron job on init', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                cron: '*/30 * * * *',
            });
            expect(mockCron.schedule).toHaveBeenCalledWith(
                '*/30 * * * *',
                expect.any(Function),
                { maxRandomDelay: 60000 },
            );
        });

        test('disables watchatstart when store has containers', async () => {
            storeContainer.getContainers.mockReturnValue([{ id: 'existing' }]);
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                watchatstart: true,
            });
            expect(kubernetes.configuration.watchatstart).toBe(false);
        });
    });

    // ─── Deregistration ───────────────────────────────────────────────────────

    describe('Deregistration', () => {
        test('stops cron on deregister', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
            await kubernetes.deregisterComponent();
            expect(mockSchedule.stop).toHaveBeenCalled();
        });
    });

    // ─── listWorkloads ────────────────────────────────────────────────────────

    describe('listWorkloads()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
        });

        test('lists deployments from all namespaces when namespace is empty', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [makeDeployment()],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(
                mockAppsV1Api.listDeploymentForAllNamespaces,
            ).toHaveBeenCalled();
            expect(workloads).toHaveLength(1);
            expect(workloads[0].kind).toBe('Deployment');
        });

        test('lists deployments from specific namespace', async () => {
            kubernetes.configuration.namespace = 'production';
            mockAppsV1Api.listNamespacedDeployment.mockResolvedValue({
                items: [makeDeployment()],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(mockAppsV1Api.listNamespacedDeployment).toHaveBeenCalledWith(
                {
                    namespace: 'production',
                },
            );
            expect(workloads).toHaveLength(1);
        });

        test('extracts container spec from deployment', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [makeDeployment()],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads[0].containers).toHaveLength(1);
            expect(workloads[0].containers[0].name).toBe('nginx');
            expect(workloads[0].containers[0].image).toBe('nginx:1.27');
        });

        test('extracts imageID from running pod', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [makeDeployment()],
            });
            mockCoreV1Api.listNamespacedPod.mockResolvedValue({
                items: [
                    makePod(
                        'docker-pullable://docker.io/library/nginx@sha256:abc123',
                    ),
                ],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads[0].containers[0].imageID).toBe(
                'docker-pullable://docker.io/library/nginx@sha256:abc123',
            );
        });

        test('handles missing imageID gracefully when no running pod', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [makeDeployment()],
            });
            mockCoreV1Api.listNamespacedPod.mockResolvedValue({ items: [] });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads[0].containers[0].imageID).toBeUndefined();
        });

        test('handles pod listing error gracefully', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [makeDeployment()],
            });
            mockCoreV1Api.listNamespacedPod.mockRejectedValue(
                new Error('Forbidden'),
            );
            const workloads = await kubernetes.listWorkloads();
            expect(workloads[0].containers[0].imageID).toBeUndefined();
        });

        test('returns empty array when no deployments exist', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads).toHaveLength(0);
        });

        test('skips deployment with missing pod spec', async () => {
            const badDeployment = {
                metadata: {
                    name: 'bad',
                    namespace: 'default',
                    annotations: {},
                },
                spec: {
                    selector: { matchLabels: {} },
                    template: { spec: null },
                },
                status: {},
            };
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [badDeployment],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads).toHaveLength(0);
        });
    });

    // ─── getContainers ────────────────────────────────────────────────────────

    describe('getContainers()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                watchbydefault: true,
                workloadtypes: ['Deployment'],
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [makeDeployment()],
            });
        });

        test('returns containers for watched deployments', async () => {
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(1);
        });

        test('filters out deployments with wud.getwud.io/watch=false', async () => {
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [
                    makeDeployment({
                        metadata: {
                            name: 'no-watch',
                            namespace: 'default',
                            annotations: { 'wud.getwud.io/watch': 'false' },
                        },
                    }),
                ],
            });
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(0);
        });

        test('respects watchbydefault=false', async () => {
            kubernetes.configuration.watchbydefault = false;
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(0);
        });

        test('includes deployment when watchbydefault=false but annotation=true', async () => {
            kubernetes.configuration.watchbydefault = false;
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [
                    makeDeployment({
                        metadata: {
                            name: 'opted-in',
                            namespace: 'default',
                            annotations: { 'wud.getwud.io/watch': 'true' },
                        },
                    }),
                ],
            });
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(1);
        });

        test('prunes containers no longer in the cluster', async () => {
            storeContainer.getContainers.mockReturnValue([
                {
                    id: 'default_deployment_old-deploy_nginx',
                    watcher: 'test',
                },
            ]);
            await kubernetes.getContainers();
            expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
                'default_deployment_old-deploy_nginx',
            );
        });

        test('handles multi-container pods and container-specific annotations', async () => {
            const multiDeployment = makeDeployment({
                metadata: {
                    name: 'web-app',
                    namespace: 'default',
                    annotations: {
                        'wud.getwud.io/display.name': 'Default Name',
                        'wud.getwud.io/display.name.sidecar':
                            'My Custom Sidecar',
                        'wud.getwud.io/tag.include.nginx': '^1\\.27',
                    },
                },
                spec: {
                    selector: { matchLabels: { app: 'web-app' } },
                    template: {
                        spec: {
                            containers: [
                                { name: 'nginx', image: 'nginx:1.27' },
                                { name: 'sidecar', image: 'busybox:latest' },
                            ],
                        },
                    },
                },
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [multiDeployment],
            });
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(2);
            const nginxContainer = containers.find((c) =>
                c.name.endsWith('_nginx'),
            );
            const sidecarContainer = containers.find((c) =>
                c.name.endsWith('_sidecar'),
            );
            expect(nginxContainer.includeTags).toBe('^1\\.27');
            expect(sidecarContainer.displayName).toBe('My Custom Sidecar');
        });

        test('supports canonical getwud.app/ and short wud/ annotation prefixes', async () => {
            const deployment = makeDeployment({
                metadata: {
                    name: 'prefix-test',
                    namespace: 'default',
                    annotations: {
                        'getwud.app/display.name': 'Canonical Name',
                        'wud/tag.include': '^2\\.',
                    },
                },
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [deployment],
            });
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(1);
            expect(containers[0].displayName).toBe('Canonical Name');
            expect(containers[0].includeTags).toBe('^2\\.');
        });

        test('respects getwud.app/watch.digest=true when tag is semver', async () => {
            const deployment = makeDeployment({
                metadata: {
                    name: 'digest-test',
                    namespace: 'default',
                    annotations: {
                        'getwud.app/watch.digest': 'true',
                    },
                },
                spec: {
                    selector: { matchLabels: { app: 'digest-test' } },
                    template: {
                        spec: {
                            containers: [
                                {
                                    name: 'app',
                                    image: 'ghcr.io/immich-app/immich-server:v3',
                                },
                            ],
                        },
                    },
                },
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [deployment],
            });
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(1);
            expect(containers[0].image.tag.semver).toBe(true);
            expect(containers[0].image.digest.watch).toBe(true);
        });

        test('defaults watch.digest to false when tag is semver and no annotation is present', async () => {
            const deployment = makeDeployment({
                metadata: {
                    name: 'digest-test',
                    namespace: 'default',
                },
                spec: {
                    selector: { matchLabels: { app: 'digest-test' } },
                    template: {
                        spec: {
                            containers: [
                                {
                                    name: 'app',
                                    image: 'ghcr.io/immich-app/immich-server:v3',
                                },
                            ],
                        },
                    },
                },
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [deployment],
            });
            const containers = await kubernetes.getContainers();
            expect(containers).toHaveLength(1);
            expect(containers[0].image.tag.semver).toBe(true);
            expect(containers[0].image.digest.watch).toBe(false);
        });
    });

    describe('getAnnotationValue helper', () => {
        test('resolves canonical getwud.app/ prefix with highest priority', () => {
            const annotations = {
                'getwud.app/watch': 'true',
                'wud/watch': 'false',
                'wud.getwud.io/watch': 'false',
            };
            expect(getAnnotationValue(annotations, 'watch')).toBe('true');
        });

        test('resolves short wud/ prefix when canonical is not set', () => {
            const annotations = {
                'wud/tag.include': '^1\\.0',
                'wud.getwud.io/tag.include': '^0\\.9',
            };
            expect(getAnnotationValue(annotations, 'tag.include')).toBe(
                '^1\\.0',
            );
        });

        test('resolves legacy wud.getwud.io/ prefix as fallback', () => {
            const annotations = {
                'wud.getwud.io/display.name': 'Legacy Name',
            };
            expect(getAnnotationValue(annotations, 'display.name')).toBe(
                'Legacy Name',
            );
        });

        test('respects per-container override across prefixes', () => {
            const annotations = {
                'getwud.app/display.name': 'Default App',
                'wud/display.name.worker': 'Worker App',
            };
            expect(
                getAnnotationValue(annotations, 'display.name', 'worker'),
            ).toBe('Worker App');
            expect(getAnnotationValue(annotations, 'display.name', 'web')).toBe(
                'Default App',
            );
        });

        test('resolves rich link annotations and per-container overrides', () => {
            const annotations = {
                'getwud.app/link.changelog':
                    'https://github.com/my-org/app/releases',
                'wud/link.upstream': 'https://github.com/my-org/app',
                'wud.getwud.io/link.doc': 'https://docs.my-app.org',
                'getwud.app/link.changelog.worker':
                    'https://github.com/my-org/app/releases/worker',
            };
            expect(getAnnotationValue(annotations, 'link.changelog')).toBe(
                'https://github.com/my-org/app/releases',
            );
            expect(
                getAnnotationValue(annotations, 'link.changelog', 'worker'),
            ).toBe('https://github.com/my-org/app/releases/worker');
            expect(getAnnotationValue(annotations, 'link.upstream')).toBe(
                'https://github.com/my-org/app',
            );
            expect(getAnnotationValue(annotations, 'link.doc')).toBe(
                'https://docs.my-app.org',
            );
        });

        test('returns undefined when no annotations or key not found', () => {
            expect(getAnnotationValue(undefined, 'watch')).toBeUndefined();
            expect(getAnnotationValue({}, 'watch')).toBeUndefined();
        });
    });

    // ─── Architecture detection ───────────────────────────────────────────────

    describe('getClusterArchitecture()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
        });

        test('returns node architecture from label', async () => {
            mockCoreV1Api.listNode.mockResolvedValue({
                items: [
                    { metadata: { labels: { 'kubernetes.io/arch': 'arm64' } } },
                ],
            });
            const arch = await kubernetes.getClusterArchitecture();
            expect(arch).toBe('arm64');
        });

        test('returns amd64 when no nodes exist', async () => {
            mockCoreV1Api.listNode.mockResolvedValue({ items: [] });
            const arch = await kubernetes.getClusterArchitecture();
            expect(arch).toBe('amd64');
        });

        test('returns amd64 when listNode throws', async () => {
            mockCoreV1Api.listNode.mockRejectedValue(new Error('Forbidden'));
            const arch = await kubernetes.getClusterArchitecture();
            expect(arch).toBe('amd64');
        });
    });

    // ─── watch() ─────────────────────────────────────────────────────────────

    describe('watch()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                workloadtypes: ['Deployment'],
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [],
            });
        });

        test('emits watcher start and stop events', async () => {
            await kubernetes.watch();
            expect(event.emitWatcherStart).toHaveBeenCalled();
            expect(event.emitWatcherStop).toHaveBeenCalled();
        });

        test('returns empty array when no workloads', async () => {
            const result = await kubernetes.watch();
            expect(result).toEqual([]);
        });
    });

    // ─── watchContainer() ─────────────────────────────────────────────────────

    describe('watchContainer()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
        });

        test('emits container report', async () => {
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(false),
                getTags: jest.fn().mockResolvedValue([]),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const mockC = {
                id: 'default_deployment_test_nginx',
                name: 'default_deployment_test_nginx',
                watcher: 'test',
                image: {
                    id: 'sha256:abc',
                    registry: {
                        name: 'hub.public',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'library/nginx',
                    tag: { value: '1.27', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: { tag: '1.27' },
                updateAvailable: false,
                updateKind: { kind: 'unknown' },
            };

            storeContainer.getContainer.mockReturnValue(undefined);
            storeContainer.insertContainer.mockReturnValue(mockC);

            await kubernetes.watchContainer(mockC as any);
            expect(event.emitContainerReport).toHaveBeenCalled();
        });

        test('watches digest for semver tag when getwud.app/watch.digest annotation is true', async () => {
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(true),
                getTags: jest.fn().mockResolvedValue(['v3']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote-digest-123',
                    created: '2023-01-01',
                    version: 2,
                }),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const mockC = {
                id: 'default_deployment_test_immich',
                name: 'default_deployment_test_immich',
                watcher: 'test',
                labels: {
                    'getwud.app/watch.digest': 'true',
                },
                image: {
                    id: 'sha256:abc',
                    registry: {
                        name: 'hub.public',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'immich-app/immich-server',
                    tag: { value: 'v3', semver: true },
                    digest: { watch: true, repo: 'sha256:local-digest-123' },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: { tag: 'v3' },
                updateAvailable: false,
                updateKind: { kind: 'unknown' },
            };

            storeContainer.getContainer.mockReturnValue(undefined);
            storeContainer.insertContainer.mockReturnValue(mockC);

            await kubernetes.watchContainer(mockC as any);
            expect(
                mockRegistryProvider.getImageManifestDigest,
            ).toHaveBeenCalled();
        });

        test('findNewVersion watches digest for stored non-semver container with digest.watch=false when registry shouldWatchDigest is true (fixes #1337)', async () => {
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(true),
                getTags: jest.fn().mockResolvedValue(['latest']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote-digest-456',
                    created: '2023-01-01',
                    version: 2,
                }),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const container: any = {
                id: 'default_deployment_test_firefly',
                name: 'default_deployment_test_firefly',
                watcher: 'test',
                labels: {},
                image: {
                    id: 'sha256:abc',
                    registry: {
                        name: 'hub.public',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'fireflyiii/core',
                    tag: { value: 'latest', semver: false },
                    digest: { watch: false, repo: 'sha256:local-digest-123' },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: { tag: 'latest' },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };
            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(mockRegistryProvider.shouldWatchDigest).toHaveBeenCalled();
            expect(
                mockRegistryProvider.getImageManifestDigest,
            ).toHaveBeenCalled();
            expect(result.digest).toBe('sha256:remote-digest-456');
            expect(container.image.digest.watch).toBe(true);
        });

        test('findNewVersion respects annotation watch.digest=false over registry shouldWatchDigest=true (fixes #1337)', async () => {
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(true),
                getTags: jest.fn().mockResolvedValue(['latest']),
                getImageManifestDigest: jest.fn(),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const container: any = {
                id: 'default_deployment_test_firefly',
                name: 'default_deployment_test_firefly',
                watcher: 'test',
                labels: {
                    'getwud.app/watch.digest': 'false',
                },
                image: {
                    id: 'sha256:abc',
                    registry: {
                        name: 'hub.public',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'fireflyiii/core',
                    tag: { value: 'latest', semver: false },
                    digest: { watch: true, repo: 'sha256:local-digest-123' },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: { tag: 'latest' },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };
            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(
                mockRegistryProvider.getImageManifestDigest,
            ).not.toHaveBeenCalled();
            expect(result.digest).toBeUndefined();
            expect(container.image.digest.watch).toBe(false);
        });

        test('findNewVersion should populate result.digest when resolving a SemVer candidate tag even when digest watching is disabled (fixes #1542)', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(false),
                getTags: jest.fn().mockResolvedValue(['1.25.0', '1.26.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote-digest-126',
                    version: 2,
                }),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const container: any = {
                id: 'c1',
                image: {
                    registry: { name: 'hub.public' },
                    tag: { value: '1.25.0', semver: true },
                    digest: { watch: false, repo: 'sha256:local-repo-digest' },
                },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(result.tag).toBe('1.26.0');
            expect(result.digest).toBe('sha256:remote-digest-126');
            expect(container.image.digest.watch).toBe(false);
        });

        test('findNewVersion skips Helm chart candidate tags and selects the next container candidate tag', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(false),
                getTags: jest
                    .fn()
                    .mockResolvedValue(['2.0.0', '1.9.0', '1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockImplementation(async (img) => {
                        if (img.tag.value === '2.0.0') {
                            throw new UnsupportedArtifactError(
                                'Helm chart detected',
                            );
                        }
                        return {
                            digest: 'sha256:validContainer190',
                            version: 2,
                        };
                    }),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const container: any = {
                id: 'c1',
                image: {
                    registry: { name: 'hub.public' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };
            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(
                mockRegistryProvider.getImageManifestDigest,
            ).toHaveBeenCalledTimes(2);
            expect(result.tag).toBe('1.9.0');
            expect(mockLogChild.info).toHaveBeenCalledWith(
                'Candidate tag 2.0.0 is a non-container OCI artifact, skipping',
            );
        });

        test('findNewVersion keeps current tag when all candidate tags are Helm charts', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(false),
                getTags: jest.fn().mockResolvedValue(['2.0.0', '1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockRejectedValue(
                        new UnsupportedArtifactError('Helm chart detected'),
                    ),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const container: any = {
                id: 'c1',
                image: {
                    registry: { name: 'hub.public' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };
            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(
                mockRegistryProvider.getImageManifestDigest,
            ).toHaveBeenCalledTimes(1);
            expect(result.tag).toBe('1.0.0');
            expect(mockLogChild.info).toHaveBeenCalledWith(
                'Candidate tag 2.0.0 is a non-container OCI artifact, skipping',
            );
        });

        test('findNewVersion populates result.created and respects cooldown delay when candidate tag is found and watch_digest is false (#1543)', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const candidateCreated = new Date(
                Date.now() - 30 * 60 * 1000,
            ).toISOString();
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(false),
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
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });

            const container: any = {
                id: 'c1',
                name: 'test-k8s',
                watcher: 'kubernetes',
                delay: '2h',
                image: {
                    id: 'sha256:abc',
                    name: 'test/image',
                    registry: {
                        name: 'hub.public',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };
            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(result.tag).toBe('1.1.0');
            expect(result.digest).toBe('sha256:remote-digest-110');
            expect(result.created).toBe(candidateCreated);
            expect(result.version).toBe('1.1.0');
            expect(mockRegistryProvider.getImageConfig).toHaveBeenCalledTimes(
                1,
            );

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

        test('findNewVersion reuses cached result.created for candidate tag when watch_digest is false (#1543)', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const candidateCreated = '2026-11-08T09:00:00.000Z';
            const mockRegistryProvider = {
                shouldWatchDigest: jest.fn().mockReturnValue(false),
                getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote-digest-110',
                    configDigest: 'sha256:config-110',
                    version: 2,
                }),
                getImageConfig: jest.fn(),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistryProvider },
            });
            storeContainer.getContainer.mockReturnValueOnce({
                id: 'c1',
                result: {
                    tag: '1.1.0',
                    created: candidateCreated,
                    version: '1.1.0',
                },
            });

            const container: any = {
                id: 'c1',
                name: 'test-k8s',
                watcher: 'kubernetes',
                delay: '2h',
                image: {
                    id: 'sha256:abc',
                    name: 'test/image',
                    registry: {
                        name: 'hub.public',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            };

            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };
            const result = await kubernetes.findNewVersion(
                container,
                mockLogChild,
            );

            expect(mockRegistryProvider.getImageConfig).not.toHaveBeenCalled();
            expect(result.tag).toBe('1.1.0');
            expect(result.created).toBe(candidateCreated);
            expect(result.version).toBe('1.1.0');
        });

        test('getTagCandidates interpolates dynamic variables in includeTags and excludeTags', () => {
            mockTag.parse.mockImplementation(
                jest.requireActual('../../../tag').parse,
            );
            mockTag.isGreater.mockImplementation(
                jest.requireActual('../../../tag').isGreater,
            );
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
            const candidates = kubernetes['getTagCandidates'](
                container,
                tags,
                logMock,
            );
            expect(candidates).toEqual(['1.2.4-alpine3.20']);
        });

        test('getTagCandidates rejects tags when semver variable referenced on non-semver container', () => {
            mockTag.parse.mockImplementation(
                jest.requireActual('../../../tag').parse,
            );
            const container = {
                image: {
                    tag: { value: 'latest', semver: false },
                },
                includeTags: '^${major}\\.',
            };
            const tags = ['1.0.0', 'latest', '2.0.0'];
            const logMock = { warn: jest.fn() };
            const candidates = kubernetes['getTagCandidates'](
                container,
                tags,
                logMock,
            );
            expect(candidates).toEqual([]);
        });

        test('getTagCandidates allows tags with different number of version parts when includeTags is defined (fixes #1465)', () => {
            mockTag.parse.mockImplementation(
                jest.requireActual('../../../tag').parse,
            );
            mockTag.isGreater.mockImplementation(
                jest.requireActual('../../../tag').isGreater,
            );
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
            const candidates = kubernetes['getTagCandidates'](
                containerWithInclude,
                tags,
                logMock,
            );
            expect(candidates).toEqual(['12.0-ls123', '10.11.12-ls123']);

            const containerWithoutInclude = {
                image: {
                    tag: { value: '10.11.11-ls123', semver: true },
                },
            };
            const candidatesWithoutInclude = kubernetes['getTagCandidates'](
                containerWithoutInclude,
                ['10.11.12-ls123', '12.0-ls123'],
                logMock,
            );
            expect(candidatesWithoutInclude).toEqual(['10.11.12-ls123']);
        });

        test('handles error and attaches it to container', async () => {
            registry.getState.mockReturnValue({ registry: {} });
            storeContainer.getContainer.mockReturnValue(undefined);

            const mockC = {
                id: 'default_deployment_test_nginx',
                name: 'default_deployment_test_nginx',
                watcher: 'test',
                image: {
                    registry: { name: 'unknown' },
                    tag: { value: '1.27', semver: false },
                    digest: { watch: false },
                },
            };
            storeContainer.insertContainer.mockReturnValue(mockC);

            const report = await kubernetes.watchContainer(mockC as any);
            expect(report.container.error).toBeDefined();
        });
    });

    // ─── watchFromCron() ──────────────────────────────────────────────────────

    describe('watchFromCron()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
        });

        test('logs and executes watch', async () => {
            const spyWatch = jest
                .spyOn(kubernetes, 'watch')
                .mockResolvedValue([]);
            const result = await kubernetes.watchFromCron();
            expect(spyWatch).toHaveBeenCalled();
            expect(result).toEqual([]);
        });
    });

    // ─── mapContainerToContainerReport() ──────────────────────────────────────

    describe('mapContainerToContainerReport()', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
        });

        test('inserts new container and sets changed=true', () => {
            storeContainer.getContainer.mockReturnValue(undefined);
            const mockC = { id: 'test', updateAvailable: true } as any;
            storeContainer.insertContainer.mockReturnValue(mockC);
            const report = kubernetes.mapContainerToContainerReport(mockC);
            expect(report.changed).toBe(true);
            expect(storeContainer.insertContainer).toHaveBeenCalled();
        });

        test('updates existing container without marking changed when no update', () => {
            const existing = {
                id: 'test',
                updateAvailable: false,
                resultChanged: jest.fn().mockReturnValue(false),
            } as any;
            storeContainer.getContainer.mockReturnValue(existing);
            const updated = { id: 'test', updateAvailable: false } as any;
            storeContainer.updateContainer.mockReturnValue(updated);
            const report = kubernetes.mapContainerToContainerReport(updated);
            expect(storeContainer.updateContainer).toHaveBeenCalled();
            expect(report.changed).toBe(false);
        });

        test('mapContainerToContainerReport should evaluate changed to true when container in DB was in cooldown and watcher runs after cooldown expired (#1445)', () => {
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
                id: 'k8s-cool-id',
                name: 'test',
                watcher: 'kubernetes',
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
                id: 'k8s-cool-id',
                name: 'test',
                watcher: 'kubernetes',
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
                kubernetes.mapContainerToContainerReport(containerWithResult);
            expect(report.changed).toBe(true);
        });

        test('mapContainerToContainerReport should evaluate changed to false on subsequent run after cooldown expired (#1445)', () => {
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
                id: 'k8s-cool-id',
                name: 'test',
                watcher: 'kubernetes',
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
                id: 'k8s-cool-id',
                name: 'test',
                watcher: 'kubernetes',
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
                kubernetes.mapContainerToContainerReport(containerWithResult);
            expect(report.changed).toBe(false);
        });

        test('per-container source changes invalidate cached Kubernetes versions without reading annotations as image settings', async () => {
            const annotations = {
                'getwud.app/version.source': 'label:build',
                'wud/version.source.nginx': 'env:VERSION',
                'app.kubernetes.io/version': '4.0',
                build: '3.0',
            };
            const map = () =>
                kubernetes.mapWorkloadContainerToWudContainer(
                    {
                        kind: 'Deployment',
                        namespace: 'default',
                        name: 'web',
                        annotations,
                    },
                    { name: 'nginx', image: 'nginx:1.27' },
                    'amd64',
                );
            const current = await map();
            expect(current.labels['wud.version.source']).toBe('env:VERSION');
            expect(current.image.version).toBeUndefined();
            expect(annotations).not.toHaveProperty('wud.version.source');
            current.image.version = '1.0';
            current.result.version = '2.0';
            storeContainer.getContainer.mockReturnValue(current);
            delete annotations['wud/version.source.nginx'];
            const changed = await map();
            expect(changed.labels['wud.version.source']).toBe('label:build');
            expect(changed.image.version).toBeUndefined();
            expect(changed.result.version).toBeUndefined();
            delete annotations['getwud.app/version.source'];
            expect((await map()).image.version).toBe('4.0');
        });

        test('should update container watcher in store when watcher name changed in mapWorkloadContainerToWudContainer', async () => {
            const existing = {
                id: 'k8s_default_Deployment_web_nginx',
                name: 'nginx',
                watcher: 'old-k8s',
                image: { id: 'nginx:1.27', tag: { value: '1.27' } },
                result: { tag: '2.0.0' },
                error: undefined,
            } as any;
            storeContainer.getContainer.mockReturnValue(existing);
            const workload = {
                namespace: 'default',
                kind: 'Deployment',
                name: 'web',
                annotations: {},
            };
            const containerSpec = { name: 'nginx', image: 'nginx:1.27' };

            const result = await kubernetes.mapWorkloadContainerToWudContainer(
                workload as any,
                containerSpec as any,
                'amd64',
            );

            expect(result.watcher).toBe('test');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'k8s_default_Deployment_web_nginx',
                    watcher: 'test',
                }),
            );
        });
    });

    // ─── Workload Types Tests ───────────────────────────────────────────────────

    describe('StatefulSets', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                workloadtypes: ['StatefulSet'],
            });
        });

        test('lists StatefulSets from all namespaces', async () => {
            mockAppsV1Api.listStatefulSetForAllNamespaces.mockResolvedValue({
                items: [
                    {
                        metadata: {
                            name: 'my-db',
                            namespace: 'default',
                            annotations: {},
                        },
                        spec: {
                            selector: { matchLabels: { app: 'my-db' } },
                            template: {
                                spec: {
                                    containers: [
                                        {
                                            name: 'postgres',
                                            image: 'postgres:16',
                                        },
                                    ],
                                },
                            },
                        },
                    },
                ],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads).toHaveLength(1);
            expect(workloads[0].kind).toBe('StatefulSet');
        });

        test('lists StatefulSets in specific namespace', async () => {
            kubernetes.configuration.namespace = 'db-ns';
            mockAppsV1Api.listNamespacedStatefulSet.mockResolvedValue({
                items: [
                    {
                        metadata: {
                            name: 'my-db',
                            namespace: 'db-ns',
                            annotations: {},
                        },
                        spec: {
                            selector: { matchLabels: { app: 'my-db' } },
                            template: {
                                spec: {
                                    containers: [
                                        {
                                            name: 'postgres',
                                            image: 'postgres:16',
                                        },
                                    ],
                                },
                            },
                        },
                    },
                ],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(
                mockAppsV1Api.listNamespacedStatefulSet,
            ).toHaveBeenCalledWith({
                namespace: 'db-ns',
            });
            expect(workloads).toHaveLength(1);
        });
    });

    describe('DaemonSets', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                workloadtypes: ['DaemonSet'],
            });
        });

        test('lists DaemonSets', async () => {
            mockAppsV1Api.listDaemonSetForAllNamespaces.mockResolvedValue({
                items: [
                    {
                        metadata: {
                            name: 'fluentd',
                            namespace: 'kube-system',
                            annotations: {},
                        },
                        spec: {
                            template: {
                                spec: {
                                    containers: [
                                        {
                                            name: 'fluentd',
                                            image: 'fluentd:v1.17',
                                        },
                                    ],
                                },
                            },
                        },
                    },
                ],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads[0].kind).toBe('DaemonSet');
            expect(workloads[0].containers[0].imageID).toBeUndefined();
        });

        test('lists DaemonSets in specific namespace', async () => {
            kubernetes.configuration.namespace = 'kube-system';
            mockAppsV1Api.listNamespacedDaemonSet.mockResolvedValue({
                items: [],
            });
            await kubernetes.listWorkloads();
            expect(mockAppsV1Api.listNamespacedDaemonSet).toHaveBeenCalledWith({
                namespace: 'kube-system',
            });
        });
    });

    describe('CronJobs', () => {
        beforeEach(async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                workloadtypes: ['CronJob'],
            });
        });

        test('lists CronJobs', async () => {
            mockBatchV1Api.listCronJobForAllNamespaces.mockResolvedValue({
                items: [
                    {
                        metadata: {
                            name: 'backup',
                            namespace: 'default',
                            annotations: {},
                        },
                        spec: {
                            jobTemplate: {
                                spec: {
                                    template: {
                                        spec: {
                                            containers: [
                                                {
                                                    name: 'backup',
                                                    image: 'bitnami/kubectl:1.30',
                                                },
                                            ],
                                        },
                                    },
                                },
                            },
                        },
                    },
                ],
            });
            const workloads = await kubernetes.listWorkloads();
            expect(workloads[0].kind).toBe('CronJob');
            expect(workloads[0].containers[0].imageID).toBeUndefined();
        });

        test('lists CronJobs in specific namespace', async () => {
            kubernetes.configuration.namespace = 'cron-ns';
            mockBatchV1Api.listNamespacedCronJob.mockResolvedValue({
                items: [],
            });
            await kubernetes.listWorkloads();
            expect(mockBatchV1Api.listNamespacedCronJob).toHaveBeenCalledWith({
                namespace: 'cron-ns',
            });
        });
    });

    describe('workloadtypes filtering', () => {
        test('only lists configured workload types', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                workloadtypes: ['Deployment'],
            });
            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [],
            });

            await kubernetes.listWorkloads();
            expect(
                mockAppsV1Api.listDeploymentForAllNamespaces,
            ).toHaveBeenCalled();
            expect(
                mockAppsV1Api.listStatefulSetForAllNamespaces,
            ).not.toHaveBeenCalled();
            expect(
                mockAppsV1Api.listDaemonSetForAllNamespaces,
            ).not.toHaveBeenCalled();
            expect(
                mockBatchV1Api.listCronJobForAllNamespaces,
            ).not.toHaveBeenCalled();
        });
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
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                cron: '0 * * * *',
                watchatstart: true,
            });
            mockCron.schedule.mockClear();
            storeContainer.getContainers.mockClear();

            await kubernetes.init();

            expect(mockCron.schedule).not.toHaveBeenCalled();
            expect(storeContainer.getContainers).not.toHaveBeenCalled();
            expect(kubernetes.watchCron).toBeUndefined();
            expect(kubernetes.watchCronTimeout).toBeUndefined();
        });

        test('mapContainerToContainerReport should be stateless in one-shot mode', () => {
            storeContainer.getContainer.mockClear();
            storeContainer.insertContainer.mockClear();
            storeContainer.updateContainer.mockClear();

            const containerWithUpdate = {
                id: 'k8s-c1',
                updateAvailable: true,
            };
            const reportWithUpdate =
                kubernetes.mapContainerToContainerReport(containerWithUpdate);
            expect(reportWithUpdate.container).toBe(containerWithUpdate);
            expect(reportWithUpdate.changed).toBe(true);

            const containerWithoutUpdate = {
                id: 'k8s-c2',
                updateAvailable: false,
            };
            const reportWithoutUpdate =
                kubernetes.mapContainerToContainerReport(
                    containerWithoutUpdate,
                );
            expect(reportWithoutUpdate.container).toBe(containerWithoutUpdate);
            expect(reportWithoutUpdate.changed).toBe(false);

            expect(storeContainer.getContainer).not.toHaveBeenCalled();
            expect(storeContainer.insertContainer).not.toHaveBeenCalled();
            expect(storeContainer.updateContainer).not.toHaveBeenCalled();
        });

        test('watchContainer should not query store in one-shot mode', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
            storeContainer.getContainer.mockClear();

            mockParse.mockReturnValue({
                domain: '',
                path: 'nginx',
                tag: '1.0',
            });
            mockTag.parse.mockReturnValue({ major: 1, minor: 0, patch: 0 });

            const workload = {
                namespace: 'default',
                kind: 'Deployment',
                name: 'nginx-dp',
                annotations: {},
                containers: [{ name: 'nginx', image: 'nginx:1.0' }],
            };
            const containerSpec = workload.containers[0];

            await kubernetes.watchContainer(workload, containerSpec);

            expect(storeContainer.getContainer).not.toHaveBeenCalled();
        });

        test('watch should not prune from store in one-shot mode', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                workloadtypes: ['Deployment'],
            });
            storeContainer.getContainers.mockClear();

            mockAppsV1Api.listDeploymentForAllNamespaces.mockResolvedValue({
                items: [],
            });

            await kubernetes.watch();

            expect(storeContainer.getContainers).not.toHaveBeenCalled();
        });
    });

    describe('Per-SemVer-kind cool-down delays (#1667)', () => {
        test('validates delay* and delayfrom in Kubernetes Joi schema', () => {
            const schema = kubernetes.getConfigurationSchema();
            expect(
                schema.validate({
                    delay: '1d',
                    delaypatch: '0s',
                    delayminor: '3d',
                    delaymajor: '7d',
                    delayfrom: 'detected',
                }).error,
            ).toBeUndefined();
            expect(
                schema.validate({ delaypatch: 'invalid' }).error,
            ).toBeDefined();
            expect(
                schema.validate({ delayfrom: 'unknown' }).error,
            ).toBeDefined();
        });

        test('supports workload-level, per-container annotations, watcher defaults, and store-hit updates', async () => {
            registry.getState.mockReturnValue({
                registry: {
                    hub: {
                        getId: () => 'hub',
                        match: () => true,
                        normalizeImage: (img: any) => img,
                        shouldWatchDigest: () => false,
                    },
                },
            });
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                delay: '1d',
                delaypatch: '6h',
                delayminor: '2d',
                delaymajor: '7d',
                delayfrom: 'created',
            });

            const workload = {
                kind: 'Deployment' as const,
                namespace: 'prod',
                name: 'api',
                annotations: {
                    'getwud.app/watch.delay.patch': '0s',
                    'getwud.app/watch.delay.major.sidecar': '14d',
                    'getwud.app/watch.delay.from.sidecar': 'detected',
                },
                containers: [
                    { name: 'app', image: 'nginx:1.27.0' },
                    { name: 'sidecar', image: 'envoy:1.30.0' },
                ],
            };

            storeContainer.getContainer.mockReturnValue(undefined);

            const appContainer =
                await kubernetes.mapWorkloadContainerToWudContainer(
                    workload,
                    workload.containers[0],
                    'amd64',
                );
            expect(appContainer.delay).toBe('1d');
            expect(appContainer.delayPatch).toBe('0s');
            expect(appContainer.delayMinor).toBe('2d');
            expect(appContainer.delayMajor).toBe('7d');
            expect(appContainer.delayFrom).toBe('created');

            const sidecarContainer =
                await kubernetes.mapWorkloadContainerToWudContainer(
                    workload,
                    workload.containers[1],
                    'amd64',
                );
            expect(sidecarContainer.delay).toBe('1d');
            expect(sidecarContainer.delayPatch).toBe('0s');
            expect(sidecarContainer.delayMinor).toBe('2d');
            expect(sidecarContainer.delayMajor).toBe('14d');
            expect(sidecarContainer.delayFrom).toBe('detected');

            // Store-hit update: annotation adds watch.delay=12h (overrides watcher per-kind defaults)
            storeContainer.getContainer.mockReturnValue(appContainer);
            storeContainer.updateContainer.mockClear();
            const updatedWorkload = {
                ...workload,
                annotations: {
                    'getwud.app/watch.delay': '12h',
                },
            };
            const updatedApp =
                await kubernetes.mapWorkloadContainerToWudContainer(
                    updatedWorkload,
                    workload.containers[0],
                    'amd64',
                );
            expect(updatedApp.delay).toBe('12h');
            expect(updatedApp.delayPatch).toBeUndefined();
            expect(updatedApp.delayMinor).toBeUndefined();
            expect(updatedApp.delayMajor).toBeUndefined();
            expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
        });

        test('mapContainerToContainerReport evaluates updateAvailable on stored container (for delayFrom=detected)', async () => {
            await kubernetes.register('watcher', 'kubernetes', 'test', {});
            const containerInDb = {
                id: 'k8s-detected',
                updateAvailable: false,
                isCoolingDown: true,
                resultChanged: jest.fn().mockReturnValue(false),
            } as any;
            const containerWithResult = {
                id: 'k8s-detected',
                updateAvailable: false,
            } as any;
            const storedUpdated = {
                id: 'k8s-detected',
                updateAvailable: true,
                isCoolingDown: false,
            } as any;
            storeContainer.getContainer.mockReturnValue(containerInDb);
            storeContainer.updateContainer.mockReturnValue(storedUpdated);

            const report =
                kubernetes.mapContainerToContainerReport(containerWithResult);
            expect(report.container).toBe(storedUpdated);
            expect(report.changed).toBe(true);
        });

        test('validates delaystrategy/delaymaxcandidates and maps watch.delay.strategy annotation (#1685)', async () => {
            const schema = kubernetes.getConfigurationSchema();
            expect(
                schema.validate({
                    delaystrategy: 'matured',
                    delaymaxcandidates: 40,
                }).error,
            ).toBeUndefined();
            expect(
                schema.validate({ delaystrategy: 'invalid' }).error,
            ).toBeDefined();

            registry.getState.mockReturnValue({
                registry: {
                    hub: {
                        getId: () => 'hub',
                        match: () => true,
                        normalizeImage: (img: any) => img,
                        shouldWatchDigest: () => false,
                    },
                },
            });
            await kubernetes.register('watcher', 'kubernetes', 'test', {
                delay: '7d',
                delaystrategy: 'latest',
            });
            storeContainer.getContainer.mockReturnValue(undefined);
            const workload = {
                kind: 'Deployment' as const,
                namespace: 'prod',
                name: 'api',
                annotations: {
                    'getwud.app/watch.delay.strategy': 'matured',
                },
                containers: [{ name: 'app', image: 'nginx:1.27.0' }],
            };
            const created = await kubernetes.mapWorkloadContainerToWudContainer(
                workload,
                workload.containers[0],
                'amd64',
            );
            expect(created.delayStrategy).toBe('matured');

            storeContainer.getContainer.mockReturnValue(created);
            storeContainer.updateContainer.mockClear();
            const updated = await kubernetes.mapWorkloadContainerToWudContainer(
                { ...workload, annotations: {} },
                workload.containers[0],
                'amd64',
            );
            expect(updated.delayStrategy).toBe('latest');
            expect(storeContainer.updateContainer).toHaveBeenCalledTimes(1);
        });
    });
});
