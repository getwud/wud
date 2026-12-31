import Docker from './Docker';
import Trigger from '../../../triggers/providers/Trigger';
import * as event from '../../../event';
import * as registry from '../../../registry';
import Registry from '../../../registries/Registry';
import { Container, ContainerImage } from '../../../model/container';
import { closeDatabase, initDatabase } from '../../../store/db';

jest.mock('../../../registry', () => {
    const { resolveRegistry, isRegistryRegistered } = jest.requireActual(
        '../../../registries/registryProvider',
    );
    const getState = jest.fn();
    const getRegistries = jest.fn(() => getState()?.registry ?? {});
    return {
        getState,
        getRegistries,
        getRegistry: (registryName: string) =>
            resolveRegistry(registryName, getRegistries()),
        hasRegistry: (registryName?: string) =>
            isRegistryRegistered(registryName, getRegistries()),
    };
});
jest.mock('node-cron', () => {
    const actual = jest.requireActual('node-cron');
    return {
        __esModule: true,
        default: {
            schedule: jest.fn(() => ({ stop: jest.fn() })),
            validate: actual.validate,
        },
        validate: actual.validate,
    };
});

class RecordingTrigger extends Trigger {
    public readonly simpleCalls: Container[] = [];
    public readonly batchCalls: Container[][] = [];

    async trigger(container: Container) {
        this.simpleCalls.push(container);
    }

    async triggerBatch(containers: Container[]) {
        this.batchCalls.push(containers);
    }
}

describe('Docker reconciliation & event batch trigger dispatch (#1657)', () => {
    const dockerApi = {
        listContainers: jest.fn(),
        getContainer: jest.fn(),
        getImage: jest.fn(),
    };

    let docker: Docker;
    let simpleTrigger: RecordingTrigger;
    let batchTrigger: RecordingTrigger;
    let registeredReportHandlers: Array<(report: unknown) => unknown>;
    let registeredReportsHandlers: Array<(reports: unknown) => unknown>;

    function makeMockContainerInfo(
        id: string,
        name: string,
        image = 'ghcr.io/example/demo:1.0.0',
    ) {
        const imageSha = `sha256:${id.padEnd(64, '0').slice(0, 64)}`;
        return {
            listInfo: {
                Id: id,
                Image: image,
                ImageID: imageSha,
                Names: [`/${name}`],
                State: 'running',
                Labels: {},
            },
            inspectInfo: {
                Id: id,
                Name: `/${name}`,
                Image: imageSha,
                State: { Status: 'running' },
                Config: {
                    Image: image,
                    Labels: {},
                },
            },
            imageInspectInfo: {
                Id: imageSha,
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: [image],
                Config: { Labels: {} },
            },
        };
    }

    function configureContainers(
        specs: Array<ReturnType<typeof makeMockContainerInfo>>,
    ) {
        const byId = new Map(specs.map((s) => [s.inspectInfo.Id, s]));
        const byImage = new Map(
            specs.map((s) => [s.imageInspectInfo.Id, s.imageInspectInfo]),
        );

        dockerApi.listContainers.mockResolvedValue(
            specs.map((s) => s.listInfo),
        );
        dockerApi.getContainer.mockImplementation((id: string) => ({
            inspect: async () => {
                const spec = byId.get(id);
                if (!spec) {
                    const err = new Error(
                        `No such container: ${id}`,
                    ) as Error & {
                        statusCode?: number;
                    };
                    err.statusCode = 404;
                    throw err;
                }
                return spec.inspectInfo;
            },
        }));
        dockerApi.getImage.mockImplementation((ref: string) => ({
            inspect: async () => {
                const img = byImage.get(ref);
                if (!img) {
                    return {
                        Id: ref,
                        Architecture: 'amd64',
                        Os: 'linux',
                        RepoTags: ['ghcr.io/example/demo:1.0.0'],
                        Config: { Labels: {} },
                    };
                }
                return img;
            },
        }));
    }

    beforeEach(async () => {
        jest.clearAllMocks();
        initDatabase(':memory:');

        registeredReportHandlers = [];
        registeredReportsHandlers = [];

        const origRegisterReport = event.registerContainerReport;
        const origRegisterReports = event.registerContainerReports;
        jest.spyOn(event, 'registerContainerReport').mockImplementation(
            (handler) => {
                registeredReportHandlers.push(handler);
                return origRegisterReport(handler);
            },
        );
        jest.spyOn(event, 'registerContainerReports').mockImplementation(
            (handler) => {
                registeredReportsHandlers.push(handler);
                return origRegisterReports(handler);
            },
        );

        const mockRegistry = {
            getId: () => 'ghcr',
            match: () => true,
            normalizeImage: (image: ContainerImage) => ({
                ...image,
                registry: {
                    ...image.registry,
                    url: image.registry?.url || 'https://ghcr.io/v2',
                },
            }),
            shouldWatchDigest: () => false,
            getTags: jest.fn().mockResolvedValue(['1.0.0', '2.0.0']),
            getImageManifestDigest: jest.fn(),
        } as unknown as Registry;

        jest.mocked(registry.getRegistries).mockReturnValue({
            ghcr: mockRegistry,
        });
        jest.mocked(registry.getState).mockReturnValue({
            registry: { ghcr: mockRegistry },
            watcher: {},
            trigger: {},
            authentication: {},
        });

        simpleTrigger = new RecordingTrigger();
        await simpleTrigger.register('trigger', 'mock', 'simple-once', {
            mode: 'simple',
            once: true,
            auto: true,
        });

        batchTrigger = new RecordingTrigger();
        await batchTrigger.register('trigger', 'mock', 'batch-once', {
            mode: 'batch',
            once: true,
            auto: true,
        });

        configureContainers([]);

        docker = new Docker();
        jest.spyOn(docker, 'initWatcher').mockImplementation(() => {
            docker.dockerApi = dockerApi as unknown as Docker['dockerApi'];
        });
        await docker.register('watcher', 'docker', 'local', {
            watchatstart: false,
            watchevents: false,
        });
        // Drain initial startup reconciliation on empty store
        await docker.reconcileStoreContainers('startup');
    });

    afterEach(async () => {
        for (const handler of registeredReportHandlers) {
            event.unregisterContainerReport(handler);
        }
        for (const handler of registeredReportsHandlers) {
            event.unregisterContainerReports(handler);
        }
        jest.restoreAllMocks();
        await docker.deregisterComponent();
        closeDatabase();
    });

    test('Docker start event for unstored container triggers batch-mode trigger once without duplicate on subsequent cron', async () => {
        const app = makeMockContainerInfo('c-start-1', 'demo');
        configureContainers([app]);

        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'start',
                    id: 'c-start-1',
                }),
            ),
        );
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(simpleTrigger.simpleCalls[0]).toMatchObject({
            id: 'c-start-1',
            name: 'demo',
            updateAvailable: true,
        });
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0]).toHaveLength(1);
        expect(batchTrigger.batchCalls[0][0]).toMatchObject({
            id: 'c-start-1',
            name: 'demo',
            updateAvailable: true,
        });

        // Subsequent cron watch sees changed=false and must not re-fire once=true triggers
        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('startup reconciliation groups newly indexed containers into one batch without duplicate on subsequent cron', async () => {
        const web = makeMockContainerInfo('c-startup-web', 'web');
        const api = makeMockContainerInfo('c-startup-api', 'api');
        configureContainers([web, api]);

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(2);
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0].map((c) => c.id).sort()).toEqual([
            'c-startup-api',
            'c-startup-web',
        ]);

        // Subsequent cron watch sees changed=false and must not re-fire once=true triggers
        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(2);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('reconnect reconciliation fires batch-mode trigger once for containers missed while disconnected', async () => {
        const worker = makeMockContainerInfo('c-reconnect-1', 'worker');
        configureContainers([worker]);

        await docker.reconcileStoreContainers('reconnect');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0][0]).toMatchObject({
            id: 'c-reconnect-1',
            name: 'worker',
            updateAvailable: true,
        });

        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('unstored rename event followed by start and cron fires simple and batch triggers exactly once', async () => {
        const app = makeMockContainerInfo('c-rename-1', 'renamed-app');
        configureContainers([app]);

        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'rename',
                    Actor: {
                        ID: 'c-rename-1',
                        Attributes: { name: 'renamed-app' },
                    },
                }),
            ),
        );
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0][0]).toMatchObject({
            id: 'c-rename-1',
            name: 'renamed-app',
            updateAvailable: true,
        });

        // Follow-up start event for the already-stored container sees changed=false
        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'start',
                    id: 'c-rename-1',
                }),
            ),
        );
        await event.waitForPendingEvents();

        // Subsequent cron watch sees changed=false
        await docker.watchFromCron();
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(1);
    });

    test('startup reconciliation with mixed updated and up-to-date containers dispatches only updates in one batch', async () => {
        const outdated = makeMockContainerInfo(
            'c-mix-outdated',
            'outdated',
            'ghcr.io/example/demo:1.0.0',
        );
        const upToDate = makeMockContainerInfo(
            'c-mix-current',
            'current',
            'ghcr.io/example/demo:2.0.0',
        );
        configureContainers([outdated, upToDate]);

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(simpleTrigger.simpleCalls[0].id).toBe('c-mix-outdated');
        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0].map((c) => c.id)).toEqual([
            'c-mix-outdated',
        ]);
    });

    test('direct reconcileContainer call does not emit batch reports while start event triggers both once=true and once=false batch triggers', async () => {
        const onceFalseBatch = new RecordingTrigger();
        await onceFalseBatch.register('trigger', 'mock', 'batch-always', {
            mode: 'batch',
            once: false,
            auto: true,
        });

        const app = makeMockContainerInfo('c-direct-1', 'direct-app');
        configureContainers([app]);

        // Direct reconcileContainer (e.g. post-update/post-rollback trigger sync) does not emit containerReports
        await docker.reconcileContainer('c-direct-1');
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(0);
        expect(onceFalseBatch.batchCalls).toHaveLength(0);

        // Subsequent start event on already-stored container has changed=false: once=true ignores it, once=false fires
        await docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'start',
                    id: 'c-direct-1',
                }),
            ),
        );
        await event.waitForPendingEvents();

        expect(simpleTrigger.simpleCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls).toHaveLength(0);
        expect(onceFalseBatch.batchCalls).toHaveLength(1);
        expect(onceFalseBatch.batchCalls[0][0].id).toBe('c-direct-1');
    });

    test('startup reconciliation drops a reconciled container destroyed before batch emission', async () => {
        const first = makeMockContainerInfo('c-race-1', 'race-one');
        const second = makeMockContainerInfo('c-race-2', 'race-two');
        configureContainers([first, second]);

        const origReconcile = docker.reconcileContainer.bind(docker);
        jest.spyOn(docker, 'reconcileContainer').mockImplementation(
            async (id, options) => {
                const report = await origReconcile(id, options);
                if (id === 'c-race-2') {
                    await docker.onDockerEvent(
                        Buffer.from(
                            JSON.stringify({
                                Action: 'destroy',
                                Actor: { ID: 'c-race-1' },
                            }),
                        ),
                    );
                }
                return report;
            },
        );

        await docker.reconcileStoreContainers('startup');
        await event.waitForPendingEvents();

        expect(batchTrigger.batchCalls).toHaveLength(1);
        expect(batchTrigger.batchCalls[0].map((c) => c.id)).toEqual([
            'c-race-2',
        ]);
    });
});
