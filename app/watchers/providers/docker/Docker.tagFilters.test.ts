import Docker, { type DockerWatcherConfiguration } from './Docker';
import type { ContainerResult } from '../../../model/container';
import type Registry from '../../../registries/Registry';
import * as registry from '../../../registry';
import * as store from '../../../store/container';
import { closeDatabase, initDatabase } from '../../../store/db';
import * as event from '../../../event';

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
jest.mock('../../../event');

const currentTag = '18-vectorchord1.5.0';
const excludedTag = '19-vectorchord1.5.0';
const exactTag = String.raw`^18-vectorchord1\.5\.0$`;
const containerId = 'postgres-id';

const trackedContainer = {
    id: containerId,
    name: 'other',
    status: 'running',
    watcher: 'local',
    labels: {},
    image: {
        id: 'image-id',
        registry: { name: 'ghcr', url: 'https://ghcr.io' },
        name: 'immich-app/postgres',
        tag: { value: currentTag, semver: true },
        digest: { watch: false },
        architecture: 'amd64',
        os: 'linux',
    },
    result: { tag: excludedTag, candidates: { major: excludedTag } },
};

describe('Docker tag filter state (SQLite)', () => {
    let docker: Docker;
    const dockerApi = {
        listContainers: jest.fn(),
        getContainer: jest.fn(),
        getImage: jest.fn(),
    };
    const renamedContainer = {
        Id: containerId,
        ImageID:
            'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        Names: ['/immich_postgres'],
        Labels: {},
    };

    function makeWatcher() {
        const watcher = new Docker();
        jest.spyOn(watcher, 'initWatcher').mockImplementation(() => {
            watcher.dockerApi = dockerApi as unknown as Docker['dockerApi'];
        });
        return watcher;
    }

    beforeEach(() => {
        jest.clearAllMocks();
        initDatabase(':memory:');
        docker = makeWatcher();
        const provider = {
            getId: () => 'ghcr',
            match: () => true,
            normalizeImage: (image: (typeof trackedContainer)['image']) =>
                image,
        };
        jest.mocked(registry.getState).mockReturnValue({
            registry: { ghcr: provider as unknown as Registry },
            watcher: {},
            trigger: {},
            authentication: {},
        });
        dockerApi.getContainer.mockReset();
        dockerApi.listContainers.mockResolvedValue([{ Id: containerId }]);
        dockerApi.getImage.mockReturnValue({
            inspect: jest.fn().mockResolvedValue({
                Config: { Labels: {} },
            }),
        });
    });

    afterEach(async () => {
        await docker.deregisterComponent();
        closeDatabase();
    });

    function register(
        configuration: Partial<DockerWatcherConfiguration> = {
            containertags: { immich_postgres: { taginclude: exactTag } },
        },
    ) {
        return docker.register('watcher', 'docker', 'local', {
            ...configuration,
            watchatstart: false,
            watchevents: false,
        });
    }

    function renameToPostgres() {
        dockerApi.getContainer.mockReturnValue({
            inspect: async () => ({
                Name: '/immich_postgres',
                Config: { Labels: {} },
            }),
        });
        return docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'rename',
                    Actor: {
                        ID: containerId,
                        Attributes: { name: 'immich_postgres' },
                    },
                }),
            ),
        );
    }

    test('a rename supersedes the excluded proposal without deleting history', async () => {
        store.insertContainer(trackedContainer);
        await register();
        const warn = jest.spyOn(docker.log, 'warn');

        await renameToPostgres();

        expect(store.getContainer(containerId)).toMatchObject({
            name: 'immich_postgres',
            includeTags: exactTag,
            updateAvailable: false,
            result: { tag: currentTag },
        });
        expect(
            store.getContainer(containerId)?.result?.candidates,
        ).toBeUndefined();
        expect(
            store.getContainerHistory(containerId).map(({ tag }) => tag),
        ).toEqual([currentTag, excludedTag]);
        expect(warn).not.toHaveBeenCalled();
        expect(event.emitContainerUpdated).toHaveBeenCalledTimes(1);
    });

    test('a lookup already in flight cannot restore an excluded proposal or emit it', async () => {
        const snapshot = store.insertContainer(trackedContainer);
        await register();
        let started!: () => void;
        const lookupStarted = new Promise<void>((resolve) => {
            started = resolve;
        });
        let complete!: (result: ContainerResult) => void;
        const lookup = new Promise<ContainerResult>((resolve) => {
            complete = resolve;
        });
        jest.spyOn(docker, 'findNewVersion').mockImplementation(() => {
            started();
            return lookup;
        });

        const check = docker.watchContainer(snapshot);
        await lookupStarted;
        const rename = renameToPostgres();
        expect(store.getContainer(containerId)?.result?.tag).toBe(excludedTag);
        expect(event.emitContainerUpdated).not.toHaveBeenCalled();
        complete({ tag: excludedTag });
        await expect(check).resolves.toMatchObject({ changed: false });
        await rename;

        expect(store.getContainer(containerId)?.result?.tag).toBe(currentTag);
        expect(event.emitContainerReport).not.toHaveBeenCalled();
    });

    test('a batch report collected before a rename cannot notify an excluded proposal', async () => {
        const snapshot = store.insertContainer(trackedContainer);
        await register();
        jest.spyOn(docker, 'getContainers').mockResolvedValue([snapshot]);
        jest.spyOn(docker, 'processWatchContainers').mockImplementation(
            async () => {
                await renameToPostgres();
                return [{ container: snapshot, changed: true }];
            },
        );

        await expect(docker.watch()).resolves.toEqual([]);
        expect(event.emitContainerReports).toHaveBeenCalledWith([]);
    });

    test('a Docker list received after a rename cannot restore the old name or policy', async () => {
        store.insertContainer(trackedContainer);
        await register();
        let release!: (containers: Array<typeof renamedContainer>) => void;
        dockerApi.listContainers
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            )
            .mockResolvedValue([renamedContainer]);
        const lookup = jest
            .spyOn(docker, 'findNewVersion')
            .mockImplementation(async (container) => ({
                tag:
                    container.includeTags === exactTag
                        ? currentTag
                        : excludedTag,
            }));

        const report = docker.watch();
        await renameToPostgres();
        release([{ ...renamedContainer, Names: ['/other'] }]);
        await report;

        expect(lookup).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'immich_postgres',
                includeTags: exactTag,
            }),
            expect.anything(),
        );
        expect(store.getContainer(containerId)).toMatchObject({
            name: 'immich_postgres',
            includeTags: exactTag,
            updateAvailable: false,
            result: { tag: currentTag },
        });
    });

    test('an image inspection started before a rename cannot save obsolete metadata', async () => {
        store.insertContainer(trackedContainer);
        await register();
        let release!: () => void;
        dockerApi.getImage.mockReturnValue({
            inspect: () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                }),
        });

        const inspection = docker.addImageDetailsToContainer(
            {
                ...renamedContainer,
                Names: ['/other'],
                Image: 'ghcr.io/immich-app/postgres',
            },
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { forceRefresh: true },
        );
        await renameToPostgres();
        release();

        await expect(inspection).resolves.toMatchObject({
            name: 'immich_postgres',
            includeTags: exactTag,
            result: { tag: currentTag },
        });
        expect(store.getContainer(containerId)?.updateAvailable).toBe(false);
    });

    test('cached discovery removes excluded alternatives and preserves a same-tag digest', async () => {
        const snapshot = {
            ...trackedContainer,
            image: {
                ...trackedContainer.image,
                digest: { watch: true, value: 'sha256:local' },
            },
            result: {
                tag: currentTag,
                digest: 'sha256:updated',
                candidates: { major: excludedTag },
            },
        };
        store.insertContainer(snapshot);
        await register();
        docker.configuration.containerdigests = {
            immich_postgres: { watchdigest: true },
        };

        await docker.addImageDetailsToContainer({
            Id: containerId,
            Names: ['/immich_postgres'],
            Labels: {},
        });

        const stored = store.getContainer(containerId);
        expect(stored?.result).toMatchObject({
            tag: currentTag,
            digest: 'sha256:updated',
        });
        expect(stored?.result?.candidates).toBeUndefined();
        expect(stored?.updateAvailable).toBe(true);
    });

    test('registration revalidates existing proposals before resolving without a registry watch', async () => {
        store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            includeTags: '^1',
        });
        const lookup = jest.spyOn(docker, 'findNewVersion');

        await register();

        expect(store.getContainer(containerId)).toMatchObject({
            includeTags: exactTag,
            updateAvailable: false,
            result: { tag: currentTag },
        });
        expect(lookup).not.toHaveBeenCalled();
    });

    test('registration restores label defaults after the central rule is removed', async () => {
        store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            includeTags: exactTag,
            excludeTags: 'unstable',
            labels: { 'wud.tag.exclude': '-upgrade$' },
            result: { tag: currentTag },
        });
        const lookup = jest.spyOn(docker, 'findNewVersion');

        await register({});

        const stored = store.getContainer(containerId);
        expect(stored?.includeTags).toBeUndefined();
        expect(stored?.excludeTags).toBe('-upgrade$');
        expect(lookup).not.toHaveBeenCalled();
    });

    test('background startup reconciliation applies a rule to a container renamed while WUD was stopped', async () => {
        store.insertContainer(trackedContainer);
        dockerApi.listContainers.mockResolvedValue([renamedContainer]);
        const lookup = jest.spyOn(docker, 'findNewVersion');
        const reconcile = jest.spyOn(docker, 'reconcileStoreContainers');

        await register();
        await reconcile.mock.results[0].value;

        expect(store.getContainer(containerId)).toMatchObject({
            name: 'immich_postgres',
            includeTags: exactTag,
            updateAvailable: false,
            result: { tag: currentTag },
        });
        expect(dockerApi.listContainers).toHaveBeenCalledTimes(1);
        expect(lookup).not.toHaveBeenCalled();
    });

    test('reconciliation applies current metadata to existing IDs after a startup Docker error', async () => {
        store.insertContainer(trackedContainer);
        dockerApi.listContainers
            .mockRejectedValueOnce(new Error('Docker unavailable'))
            .mockResolvedValue([renamedContainer]);
        const lookup = jest.spyOn(docker, 'findNewVersion');

        await register();
        await docker.reconcileStoreContainers('reconnect');

        expect(store.getContainer(containerId)).toMatchObject({
            name: 'immich_postgres',
            includeTags: exactTag,
            updateAvailable: false,
            result: { tag: currentTag },
        });
        expect(dockerApi.listContainers).toHaveBeenCalledTimes(2);
        expect(lookup).not.toHaveBeenCalled();
    });

    test('registration persists live Docker labels that override a central rule', async () => {
        store.insertContainer(trackedContainer);
        const labels = { 'wud.tag.include': '' };
        dockerApi.listContainers.mockResolvedValue([
            { ...renamedContainer, Labels: labels },
        ]);
        const reconcile = jest.spyOn(docker, 'reconcileStoreContainers');

        await register();
        await reconcile.mock.results[0].value;

        expect(store.getContainer(containerId)).toMatchObject({
            labels,
            includeTags: undefined,
            result: { tag: excludedTag },
        });
    });

    test('reconciliation strips image-baked wud labels before applying live tag filters', async () => {
        store.insertContainer(trackedContainer);
        const bakedLabels = {
            'wud.tag.include': '',
            'wud.hook.1.command': 'id',
        };
        dockerApi.listContainers.mockResolvedValue([
            { ...renamedContainer, Labels: bakedLabels },
        ]);
        dockerApi.getImage.mockReturnValue({
            inspect: jest.fn().mockResolvedValue({
                Config: { Labels: bakedLabels },
            }),
        });
        const reconcile = jest.spyOn(docker, 'reconcileStoreContainers');

        await register();
        await reconcile.mock.results[0].value;

        expect(store.getContainer(containerId)).toMatchObject({
            name: 'immich_postgres',
            labels: {},
            includeTags: exactTag,
            result: { tag: currentTag },
        });
    });

    test('a legacy row without labels can clear its central filter after restarting', async () => {
        store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            labels: undefined,
        });
        dockerApi.listContainers.mockResolvedValue([renamedContainer]);
        await register();
        expect(store.getContainer(containerId)).toMatchObject({
            includeTags: exactTag,
            labels: {},
        });

        await docker.deregisterComponent();
        docker = makeWatcher();
        await register({});

        expect(store.getContainer(containerId)?.includeTags).toBeUndefined();
    });

    test('registration uses persisted policies and leaves unknown labels untouched while Docker is unavailable', async () => {
        store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            labels: undefined,
        });
        let release!: () => void;
        dockerApi.listContainers.mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    release = () => reject(new Error('Docker unavailable'));
                }),
        );
        const reconcile = jest.spyOn(docker, 'reconcileStoreContainers');

        await register();

        expect(store.getContainer(containerId)).toMatchObject({
            labels: undefined,
            includeTags: exactTag,
            result: { tag: currentTag },
        });
        release();
        await reconcile.mock.results[0].value;
        expect(store.getContainer(containerId)?.labels).toBeUndefined();
    });

    test.each(['reconcile', 'cache'])(
        '%s refreshes and clears other metadata when Docker labels change',
        async (path) => {
            store.insertContainer(trackedContainer);
            const labels = {
                'wud.trigger.include': 'mock',
                'wud.tag.transform': 'replace(foo,bar)',
                'wud.watch.delay': '1h',
                'wud.stack': 'database',
                'wud.display.icon': 'mdi:database',
                'wud.link.doc': 'https://example.com/docs',
                'org.opencontainers.image.documentation':
                    'https://example.com/oci-docs',
            };
            dockerApi.listContainers.mockResolvedValue([
                { ...renamedContainer, Labels: labels },
            ]);
            const reconcile = jest.spyOn(docker, 'reconcileStoreContainers');
            await register();
            await reconcile.mock.results[0].value;

            expect(store.getContainer(containerId)).toMatchObject({
                labels,
                triggerInclude: 'mock',
                transformTags: 'replace(foo,bar)',
                delay: '1h',
                stack: 'database',
                displayIcon: 'mdi:database',
                documentationUrl: 'https://example.com/docs',
            });

            dockerApi.listContainers.mockResolvedValue([renamedContainer]);
            if (path === 'cache') {
                await docker.getContainers();
            } else {
                await docker.reconcileStoreContainers('reconnect');
            }
            expect(store.getContainer(containerId)).toMatchObject({
                labels: {},
                triggerInclude: undefined,
                transformTags: undefined,
                delay: undefined,
                stack: undefined,
                displayIcon: 'mdi:docker',
                documentationUrl: undefined,
            });
        },
    );

    test('a removed renamed row cannot be recreated from an older Docker list', async () => {
        store.insertContainer(trackedContainer);
        const other = {
            ...trackedContainer,
            id: 'unaffected',
            name: 'unaffected',
        };
        store.insertContainer(other);
        dockerApi.listContainers.mockResolvedValue([
            { ...renamedContainer, Names: ['/other'] },
            { Id: other.id, Names: ['/unaffected'], Labels: {} },
        ]);
        await register();
        let release!: () => void;
        dockerApi.listContainers.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = () =>
                        resolve([
                            { ...renamedContainer, Names: ['/other'] },
                            {
                                Id: other.id,
                                Names: ['/unaffected'],
                                Labels: {},
                            },
                        ]);
                }),
        );

        const listing = docker.getContainers();
        await renameToPostgres();
        await docker.pruneContainerFromStore(containerId);
        release();

        expect((await listing).map(({ id }) => id)).toEqual([other.id]);
        expect(store.getContainer(containerId)).toBeUndefined();
    });

    test('the rename task can reconcile its own ID if its stored row disappeared while queued', async () => {
        const snapshot = store.insertContainer(trackedContainer);
        await register();
        let started!: () => void;
        const lookupStarted = new Promise<void>((resolve) => {
            started = resolve;
        });
        let finish!: (result: ContainerResult) => void;
        jest.spyOn(docker, 'findNewVersion')
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                        started();
                    }),
            )
            .mockResolvedValue({ tag: currentTag });
        dockerApi.getContainer.mockReturnValue({
            inspect: async () => ({
                Id: containerId,
                Name: '/immich_postgres',
                Image: `ghcr.io/immich-app/postgres:${currentTag}`,
                State: { Status: 'running' },
                Config: { Labels: {} },
            }),
        });
        dockerApi.getImage.mockReturnValue({
            inspect: async () => ({
                Id: 'image-id',
                Architecture: 'amd64',
                Os: 'linux',
            }),
        });
        const watch = docker.watchContainer(snapshot);
        await lookupStarted;
        const rename = docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'rename',
                    Actor: {
                        ID: containerId,
                        Attributes: { name: 'immich_postgres' },
                    },
                }),
            ),
        );
        store.deleteContainer(containerId);
        finish({ tag: excludedTag });
        await watch;
        await rename;

        expect(store.getContainer(containerId)).toMatchObject({
            name: 'immich_postgres',
            includeTags: exactTag,
            result: { tag: currentTag },
        });
    });

    test('force refresh inspects a pending rename and leaves SQLite alone until the rename is verified', async () => {
        store.insertContainer(trackedContainer);
        await register();
        let release!: () => void;
        dockerApi.getContainer.mockReturnValue({
            inspect: () =>
                new Promise((resolve) => {
                    release = () =>
                        resolve({
                            Name: '/immich_postgres',
                            Config: { Labels: {} },
                        });
                }),
        });
        const inspectImage = jest.fn().mockResolvedValue({
            Id: 'image-id',
            Architecture: 'amd64',
            Os: 'linux',
        });
        dockerApi.getImage.mockReturnValue({ inspect: inspectImage });
        const rename = docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'rename',
                    Actor: {
                        ID: containerId,
                        Attributes: { name: 'immich_postgres' },
                    },
                }),
            ),
        );

        await docker.addImageDetailsToContainer(
            {
                ...renamedContainer,
                Image: `ghcr.io/immich-app/postgres:${currentTag}`,
            },
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { forceRefresh: true },
        );
        expect(inspectImage).toHaveBeenCalledTimes(1);
        expect(store.getContainer(containerId)?.result?.tag).toBe(excludedTag);
        expect(event.emitContainerUpdated).not.toHaveBeenCalled();
        release();
        await rename;
        expect(store.getContainer(containerId)?.result?.tag).toBe(currentTag);
    });

    test('an uncached filtered result retains its computed link', async () => {
        store.insertContainer({
            ...trackedContainer,
            image: {
                ...trackedContainer.image,
                registry: { name: 'missing', url: 'https://ghcr.io' },
            },
        });
        await register();
        dockerApi.getImage.mockReturnValue({
            inspect: async () => ({
                Id: 'image-id',
                Architecture: 'amd64',
                Os: 'linux',
            }),
        });
        const linkTemplate = 'https://example.com/releases/${major}';
        const result = await docker.addImageDetailsToContainer(
            {
                ...renamedContainer,
                Image: `ghcr.io/immich-app/postgres:${currentTag}`,
                Labels: { 'wud.link.template': linkTemplate },
            },
            undefined,
            undefined,
            undefined,
            linkTemplate,
        );

        expect(result?.result?.tag).toBe(currentTag);
        expect(
            Object.getOwnPropertyDescriptor(result?.result, 'link')?.get,
        ).toEqual(expect.any(Function));
    });

    test('a failed container inspection prunes the row even with a rename queued', async () => {
        store.insertContainer(trackedContainer);
        await register();
        let notifyStart!: () => void;
        const inspectStarted = new Promise<void>((resolve) => {
            notifyStart = resolve;
        });
        let failInspection!: (error: Error) => void;
        const inspection = new Promise<never>((_resolve, reject) => {
            failInspection = reject;
        });
        const inspect = jest
            .fn()
            .mockImplementationOnce(() => {
                notifyStart();
                return inspection;
            })
            .mockRejectedValue(new Error('Docker container removed'));
        dockerApi.getContainer.mockReturnValue({ inspect });
        const reconcile = docker.reconcileContainer(containerId);
        await inspectStarted;
        const rename = docker.onDockerEvent(
            Buffer.from(
                JSON.stringify({
                    Action: 'rename',
                    Actor: {
                        ID: containerId,
                        Attributes: { name: 'immich_postgres' },
                    },
                }),
            ),
        );
        failInspection(new Error('Docker container removed'));

        await Promise.all([reconcile, rename]);
        expect(store.getContainer(containerId)).toBeUndefined();
    });

    test('a queued check cannot reinsert a container destroyed during an earlier lookup', async () => {
        const snapshot = store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            includeTags: exactTag,
            result: { tag: currentTag },
        });
        await register();
        let notifyStart!: () => void;
        const started = new Promise<void>((resolve) => {
            notifyStart = resolve;
        });
        let finish!: (result: ContainerResult) => void;
        const lookup = new Promise<ContainerResult>((resolve) => {
            finish = resolve;
        });
        const findVersion = jest
            .spyOn(docker, 'findNewVersion')
            .mockImplementationOnce(() => {
                notifyStart();
                return lookup;
            })
            .mockResolvedValue({ tag: currentTag, digest: 'sha256:updated' });

        const first = docker.watchContainer(snapshot);
        await started;
        const queued = docker.watchContainer(snapshot);
        await docker.onDockerEvent(
            JSON.stringify({ Action: 'destroy', Actor: { ID: containerId } }),
        );
        finish({ tag: currentTag, digest: 'sha256:updated' });

        for (const report of await Promise.all([first, queued])) {
            expect(report).toMatchObject({
                changed: false,
                container: { updateAvailable: false, result: undefined },
            });
        }
        expect(findVersion).toHaveBeenCalledTimes(1);
        expect(store.getContainer(containerId)).toBeUndefined();
        expect(event.emitContainerReport).not.toHaveBeenCalled();
    });

    test('a batch drops a completed report for a container destroyed while another lookup was still running', async () => {
        const first = store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            includeTags: exactTag,
            result: { tag: currentTag },
            image: {
                ...trackedContainer.image,
                digest: { watch: true, value: 'sha256:local' },
            },
        });
        const second = store.insertContainer({
            ...trackedContainer,
            id: 'other-id',
            name: 'other-db',
        });
        dockerApi.listContainers.mockResolvedValue([
            { Id: containerId },
            { Id: second.id },
        ]);
        await register();

        jest.spyOn(docker, 'getContainers').mockResolvedValue([first, second]);
        let reportFirst!: () => void;
        const firstReported = new Promise<void>((resolve) => {
            reportFirst = resolve;
        });
        let completeSecond!: (result: ContainerResult) => void;
        const secondLookup = new Promise<ContainerResult>((resolve) => {
            completeSecond = resolve;
        });
        jest.mocked(event.emitContainerReport).mockImplementationOnce(() => {
            reportFirst();
        });
        jest.spyOn(docker, 'findNewVersion').mockImplementation(
            async ({ id }) =>
                id === containerId
                    ? { tag: currentTag, digest: 'sha256:updated' }
                    : secondLookup,
        );

        const batch = docker.watch();
        await firstReported;
        expect(event.emitContainerReport).toHaveBeenCalledWith(
            expect.objectContaining({
                changed: true,
                container: expect.objectContaining({ id: containerId }),
            }),
        );
        await docker.onDockerEvent(
            JSON.stringify({ Action: 'destroy', Actor: { ID: containerId } }),
        );
        completeSecond({ tag: currentTag });

        const reports = await batch;
        expect(reports.map(({ container }) => container.id)).toEqual([
            second.id,
        ]);
        expect(event.emitContainerReports).toHaveBeenCalledWith(reports);
        expect(store.getContainer(containerId)).toBeUndefined();
    });

    test('a delayed list cannot rediscover a tag-filtered container destroyed before any rename', async () => {
        store.insertContainer({
            ...trackedContainer,
            name: 'immich_postgres',
            includeTags: exactTag,
        });
        dockerApi.listContainers.mockResolvedValue([renamedContainer]);
        await register();
        let release!: () => void;
        dockerApi.listContainers.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = () => resolve([renamedContainer]);
                }),
        );
        const lookup = jest.spyOn(docker, 'findNewVersion');
        const batch = docker.watch();
        await docker.onDockerEvent(
            JSON.stringify({ Action: 'destroy', Actor: { ID: containerId } }),
        );
        release();

        await expect(batch).resolves.toEqual([]);
        expect(lookup).not.toHaveBeenCalled();
        expect(store.getContainer(containerId)).toBeUndefined();
    });
});
