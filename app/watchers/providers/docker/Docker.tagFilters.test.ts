import Docker, { type DockerWatcherConfiguration } from './Docker';
import type { ContainerResult } from '../../../model/container';
import type Registry from '../../../registries/Registry';
import * as registry from '../../../registry';
import * as store from '../../../store/container';
import { closeDatabase, initDatabase } from '../../../store/db';
import * as event from '../../../event';

jest.mock('../../../registry');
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
        };
        jest.mocked(registry.getState).mockReturnValue({
            registry: { ghcr: provider as unknown as Registry },
            watcher: {},
            trigger: {},
            authentication: {},
        });
        dockerApi.listContainers.mockResolvedValue([{ Id: containerId }]);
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
        expect(store.getContainer(containerId)?.updateAvailable).toBe(false);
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

    test('registration applies a rule to a container renamed while WUD was stopped', async () => {
        store.insertContainer(trackedContainer);
        dockerApi.listContainers.mockResolvedValue([renamedContainer]);
        const lookup = jest.spyOn(docker, 'findNewVersion');

        await register();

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
        store.insertContainer({ ...trackedContainer, name: 'immich_postgres' });
        const labels = { 'wud.tag.include': '' };
        dockerApi.listContainers.mockResolvedValue([
            { ...renamedContainer, Labels: labels },
        ]);

        await register();

        expect(store.getContainer(containerId)).toMatchObject({
            labels,
            includeTags: undefined,
            result: { tag: excludedTag },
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
});
