import * as event from '../event';
import { Container } from '../model/container';
import * as registry from '../registry';
import Watcher from './Watcher';
import {
    ContainerNotFoundInWatcherError,
    WatcherNotFoundError,
    findWatcherByNameOrId,
    findWatcherForContainer,
    isWatchActive,
    resetWatchJobsForTest,
    runSyncWatch,
    startAsyncWatch,
    watchSingleContainer,
} from './watchOperations';

function makeWatcher(
    type: string,
    name: string,
    overrides: Partial<Watcher> = {},
): Watcher {
    return {
        type,
        name,
        getId: () => `${type}.${name}`,
        watch: jest.fn().mockResolvedValue([]),
        getContainers: jest.fn().mockResolvedValue([]),
        watchContainer: jest.fn().mockResolvedValue({
            container: { id: 'c1' },
            changed: false,
        }),
        ...overrides,
    } as unknown as Watcher;
}

function makeContainer(overrides: Partial<Container> = {}): Container {
    return {
        id: 'local_app',
        name: 'app',
        displayName: 'App',
        displayIcon: 'mdi:docker',
        status: 'running',
        watcher: 'local',
        updateAvailable: false,
        updateKind: { kind: 'unknown' },
        image: {
            id: 'sha256:1',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: 'org/app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        ...overrides,
    };
}

describe('watchOperations', () => {
    afterEach(() => {
        resetWatchJobsForTest();
        jest.restoreAllMocks();
    });

    describe('findWatcherByNameOrId', () => {
        test('matches by exact registry ID first', () => {
            const k8s = makeWatcher('kubernetes', 'prod');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'kubernetes.prod': k8s },
                trigger: {},
                registry: {},
                authentication: {},
            });

            const res = findWatcherByNameOrId('kubernetes.prod');
            expect(res).toEqual({
                status: 'found',
                id: 'kubernetes.prod',
                watcher: k8s,
            });
        });

        test('matches by docker.<ref> shorthand', () => {
            const docker = makeWatcher('docker', 'local');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'docker.local': docker },
                trigger: {},
                registry: {},
                authentication: {},
            });

            const res = findWatcherByNameOrId('local');
            expect(res).toEqual({
                status: 'found',
                id: 'docker.local',
                watcher: docker,
            });
        });

        test('matches by unique watcher.name for non-docker providers', () => {
            const k8s = makeWatcher('kubernetes', 'cluster1');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'kubernetes.cluster1': k8s },
                trigger: {},
                registry: {},
                authentication: {},
            });

            const res = findWatcherByNameOrId('cluster1');
            expect(res).toEqual({
                status: 'found',
                id: 'kubernetes.cluster1',
                watcher: k8s,
            });
        });

        test('returns ambiguous when multiple non-docker providers share the same name', () => {
            const k8s = makeWatcher('kubernetes', 'prod');
            const nomad = makeWatcher('nomad', 'prod');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {
                    'kubernetes.prod': k8s,
                    'nomad.prod': nomad,
                },
                trigger: {},
                registry: {},
                authentication: {},
            });

            const res = findWatcherByNameOrId('prod');
            expect(res).toEqual({
                status: 'ambiguous',
                candidates: ['kubernetes.prod', 'nomad.prod'],
                message: expect.stringContaining('Multiple watchers matched'),
            });
        });

        test('returns not_found when no watcher matches', () => {
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: {},
                registry: {},
                authentication: {},
            });

            const res = findWatcherByNameOrId('missing');
            expect(res).toEqual({
                status: 'not_found',
                message: 'Watcher not found: "missing".',
            });
        });
    });

    describe('findWatcherForContainer', () => {
        test('resolves docker watcher by docker.<watcher> and non-docker by name', () => {
            const docker = makeWatcher('docker', 'local');
            const k8s = makeWatcher('kubernetes', 'prod');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {
                    'docker.local': docker,
                    'kubernetes.prod': k8s,
                },
                trigger: {},
                registry: {},
                authentication: {},
            });

            expect(
                findWatcherForContainer(makeContainer({ watcher: 'local' })),
            ).toBe(docker);
            expect(
                findWatcherForContainer(makeContainer({ watcher: 'prod' })),
            ).toBe(k8s);
            expect(
                findWatcherForContainer(makeContainer({ watcher: 'ghost' })),
            ).toBeUndefined();
        });
    });

    describe('watchSingleContainer', () => {
        test('throws WatcherNotFoundError when provider is missing', async () => {
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: {},
                registry: {},
                authentication: {},
            });

            await expect(
                watchSingleContainer(makeContainer({ watcher: 'unknown' })),
            ).rejects.toBeInstanceOf(WatcherNotFoundError);
        });

        test('throws ContainerNotFoundInWatcherError when container is not returned by getContainers', async () => {
            const watcher = makeWatcher('docker', 'local', {
                getContainers: jest.fn().mockResolvedValue([]),
            });
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'docker.local': watcher },
                trigger: {},
                registry: {},
                authentication: {},
            });

            await expect(
                watchSingleContainer(makeContainer()),
            ).rejects.toBeInstanceOf(ContainerNotFoundInWatcherError);
        });

        test('watches container, emits container report, and returns report', async () => {
            const container = makeContainer();
            const report = { container, changed: true };
            const watchContainerMock = jest.fn().mockResolvedValue(report);
            const watcher = makeWatcher('docker', 'local', {
                getContainers: jest.fn().mockResolvedValue([container]),
                watchContainer: watchContainerMock,
            });
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'docker.local': watcher },
                trigger: {},
                registry: {},
                authentication: {},
            });
            const emitSpy = jest
                .spyOn(event, 'emitContainerReports')
                .mockImplementation(() => undefined);

            const result = await watchSingleContainer(container);
            expect(result).toBe(report);
            expect(watchContainerMock).toHaveBeenCalledWith(container);
            expect(emitSpy).toHaveBeenCalledWith([report]);
        });
    });

    describe('startAsyncWatch & runSyncWatch', () => {
        test('deduplicates concurrent async watches sharing the same scopeKey and clears after completion', async () => {
            let resolveWatch!: () => void;
            const watchPromise = new Promise<void>((resolve) => {
                resolveWatch = resolve;
            });
            const watcher = makeWatcher('docker', 'local', {
                watch: jest.fn().mockReturnValue(watchPromise),
            });

            expect(isWatchActive('all')).toBe(false);

            const first = startAsyncWatch([watcher], 'all');
            expect(first.status).toBe('started');
            expect(first.deduplicated).toBe(false);
            expect(first.jobId).toBeTruthy();
            expect(isWatchActive('all')).toBe(true);
            expect(isWatchActive('watcher:docker.other')).toBe(false);

            const second = startAsyncWatch([watcher], 'all');
            expect(second.status).toBe('started');
            expect(second.deduplicated).toBe(true);
            expect(second.jobId).toBe(first.jobId);
            expect(watcher.watch).toHaveBeenCalledTimes(1);

            resolveWatch();
            await new Promise((r) => setImmediate(r));
            expect(isWatchActive('all')).toBe(false);
        });

        test('clears active scope even when background async watch rejects', async () => {
            const watcher = makeWatcher('docker', 'local', {
                watch: jest.fn().mockRejectedValue(new Error('network down')),
            });

            const res = startAsyncWatch([watcher], 'watcher:docker.local');
            expect(res.deduplicated).toBe(false);

            await new Promise((r) => setImmediate(r));
            expect(isWatchActive('watcher:docker.local')).toBe(false);
        });

        test('runSyncWatch tracks scope during execution and clears in finally on success and error', async () => {
            let activeDuringRun = false;
            const watcher = makeWatcher('docker', 'local', {
                watch: jest.fn().mockImplementation(async () => {
                    activeDuringRun = isWatchActive('watcher:docker.local');
                }),
            });

            await runSyncWatch([watcher], 'watcher:docker.local');
            expect(activeDuringRun).toBe(true);
            expect(isWatchActive('watcher:docker.local')).toBe(false);

            const failingWatcher = makeWatcher('docker', 'local', {
                watch: jest.fn().mockRejectedValue(new Error('boom')),
            });
            await expect(
                runSyncWatch([failingWatcher], 'watcher:docker.local'),
            ).rejects.toThrow('boom');
            expect(isWatchActive('watcher:docker.local')).toBe(false);
        });
    });
});
