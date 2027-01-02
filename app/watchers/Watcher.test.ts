import Joi from 'joi';
import cron from 'node-cron';
import Watcher, {
    createCommonWatcherSchema,
    createDelayConfigurationSchema,
    getOldContainers,
    MAX_DELAY_MAX_CANDIDATES,
    pruneOldContainers,
    StoredContainerFieldUpdates,
    WatchDigestResolutionOptions,
} from './Watcher';
import { Container } from '../model/container';
import * as storeContainer from '../store/container';
import * as runtimeMode from '../runtime/mode';
import * as event from '../event';
import * as prometheusWatcher from '../prometheus/watcher';
import * as registry from '../registry';
import * as registryProviderModule from '../registries/registryProvider';
import * as containerModel from '../model/container';

class TestWatcher extends Watcher {
    check = jest.fn();
    async getContainers() {
        return [];
    }
    async findNewVersion() {
        return {};
    }
    protected async checkContainer(container: Container) {
        return this.check(container);
    }
    public callScheduleWatchCron(options?: { storeEmpty?: boolean }) {
        return this.scheduleWatchCron(options);
    }
    public callStopWatchCron() {
        return this.stopWatchCron();
    }
    public callUpdatePrometheusGauge(containers: Container[]) {
        return this.updatePrometheusGauge(containers);
    }
    public callResolveWatchDigest(options: WatchDigestResolutionOptions) {
        return this.resolveWatchDigest(options);
    }
    public callNormalizeContainer(c: Container) {
        return this.normalizeContainer(c);
    }
    public callSyncStoredContainerFields(
        c: Container,
        updates: StoredContainerFieldUpdates,
    ) {
        return this.syncStoredContainerFields(c, updates);
    }
}
const container = (id: string) => ({ id }) as Container;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('serializes manual and batch checks for the same container', async () => {
    const watcher = new TestWatcher();
    let release: () => void;
    watcher.check
        .mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                }),
        )
        .mockResolvedValue({});
    const first = watcher.watchContainer(container('one'));
    const batch = watcher.processWatchContainers([container('one')]);
    await tick();
    expect(watcher.check).toHaveBeenCalledTimes(1);
    release!();
    await Promise.all([first, batch]);
    expect(watcher.check).toHaveBeenCalledTimes(2);
});

test('different containers and watcher instances can check concurrently', async () => {
    const first = new TestWatcher();
    const second = new TestWatcher();
    let release: () => void;
    first.check
        .mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                }),
        )
        .mockResolvedValue({});
    second.check.mockResolvedValue({});
    const pending = first.watchContainer(container('one'));
    await Promise.all([
        first.watchContainer(container('two')),
        second.watchContainer(container('one')),
    ]);
    expect(first.check).toHaveBeenCalledTimes(2);
    expect(second.check).toHaveBeenCalledTimes(1);
    release!();
    await pending;
});

test('a failed check releases the container lock for queued and subsequent checks', async () => {
    const watcher = new TestWatcher();
    watcher.check
        .mockRejectedValueOnce(new Error('failed'))
        .mockResolvedValue({});
    const failed = watcher.watchContainer(container('one'));
    const next = watcher.watchContainer(container('one'));
    await expect(failed).rejects.toThrow('failed');
    await expect(next).resolves.toEqual({});
    await expect(watcher.watchContainer(container('one'))).resolves.toEqual({});
});

test('processWatchContainers emits watch-stop even if a container check fails (#1360)', async () => {
    const watcher = new TestWatcher();
    const event = await import('../event');
    const emitWatchStartSpy = jest.spyOn(event, 'emitWatchStart');
    const emitWatchStopSpy = jest.spyOn(event, 'emitWatchStop');

    watcher.check.mockRejectedValueOnce(new Error('check failed'));

    await expect(
        watcher.processWatchContainers([container('one')]),
    ).rejects.toThrow('check failed');

    expect(emitWatchStartSpy).toHaveBeenCalledWith(
        expect.objectContaining({ total: 1 }),
    );
    expect(emitWatchStopSpy).toHaveBeenCalledWith(
        expect.objectContaining({ total: 1 }),
    );
});

describe('delay strategy and max candidates configuration (#1685)', () => {
    test('createDelayConfigurationSchema validates delaystrategy and delaymaxcandidates', () => {
        const schema = Joi.object(createDelayConfigurationSchema(Joi));

        const valid = schema.validate({
            delaystrategy: 'MATURED',
            delaymaxcandidates: 25,
        });
        expect(valid.error).toBeUndefined();
        expect(valid.value).toEqual({
            delaystrategy: 'matured',
            delaymaxcandidates: 25,
        });

        expect(schema.validate({ delaystrategy: 'bogus' }).error).toBeDefined();
        expect(schema.validate({ delaymaxcandidates: 0 }).error).toBeDefined();
        expect(
            schema.validate({
                delaymaxcandidates: MAX_DELAY_MAX_CANDIDATES + 1,
            }).error,
        ).toBeDefined();
        expect(
            schema.validate({ delaymaxcandidates: 1.5 }).error,
        ).toBeDefined();
    });

    test('resolveContainerDelays enforces label > config and falls back to latest when delayFrom=detected', () => {
        const watcher = new TestWatcher();
        watcher.log = { warn: jest.fn() } as any;

        expect(
            watcher.resolveContainerDelays(
                { delayStrategy: 'matured' },
                { delaystrategy: 'latest' },
            ).delayStrategy,
        ).toBe('matured');

        expect(
            watcher.resolveContainerDelays({}, { delaystrategy: 'matured' })
                .delayStrategy,
        ).toBe('matured');

        // Invalid label warns and falls back to config
        const withInvalidLabel = watcher.resolveContainerDelays(
            { delayStrategy: 'nope' },
            { delaystrategy: 'matured' },
        );
        expect(withInvalidLabel.delayStrategy).toBe('matured');
        expect(watcher.log.warn).toHaveBeenCalledWith(
            expect.stringContaining('unknown delay.strategy'),
        );

        // matured + delayFrom=detected warns and falls back to latest
        (watcher.log.warn as jest.Mock).mockClear();
        const incompatible = watcher.resolveContainerDelays(
            { delayStrategy: 'matured', delayFrom: 'detected' },
            {},
        );
        expect(incompatible.delayFrom).toBe('detected');
        expect(incompatible.delayStrategy).toBe('latest');
        expect(watcher.log.warn).toHaveBeenCalledWith(
            expect.stringContaining('incompatible with delay.from="detected"'),
        );
    });
});

describe('createCommonWatcherSchema', () => {
    test('provides defaults for common watcher fields and validates delay keys', () => {
        const schema = Joi.object(createCommonWatcherSchema(Joi));
        const { error, value } = schema.validate({});
        expect(error).toBeUndefined();
        expect(value).toEqual({
            cron: '0 * * * *',
            jitter: 60000,
            watchbydefault: true,
            watchatstart: true,
        });

        expect(schema.validate({ cron: 'not-a-cron' }).error).toBeDefined();
        expect(schema.validate({ jitter: -1 }).error).toBeDefined();
        expect(
            schema.validate({ watchdigestdefault: true }).value
                .watchdigestdefault,
        ).toBe(true);
    });
});

describe('getOldContainers and pruneOldContainers', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('getOldContainers returns containers missing from new list and handles empty inputs', () => {
        expect(getOldContainers(null as any, [])).toEqual([]);
        expect(getOldContainers([], null as any)).toEqual([]);
        const a = container('a');
        const b = container('b');
        const c = container('c');
        expect(getOldContainers([a, c], [a, b])).toEqual([b]);
    });

    test('pruneOldContainers deletes removed containers and invokes onPrune callback', () => {
        const deleteSpy = jest
            .spyOn(storeContainer, 'deleteContainer')
            .mockImplementation(() => undefined as any);
        const onPrune = jest.fn();
        const a = container('a');
        const b = container('b');

        const pruned = pruneOldContainers([a], [a, b], onPrune);
        expect(pruned).toEqual([b]);
        expect(onPrune).toHaveBeenCalledWith(b);
        expect(deleteSpy).toHaveBeenCalledWith('b');
    });
});

describe('scheduleWatchCron, stopWatchCron, and deregisterComponent', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    test('skips cron scheduling in one-shot mode', () => {
        jest.spyOn(runtimeMode, 'isOneshot').mockReturnValue(true);
        const scheduleSpy = jest.spyOn(cron, 'schedule');
        const watcher = new TestWatcher();
        watcher.log = { info: jest.fn() } as any;
        watcher.configuration = {
            cron: '0 * * * *',
            jitter: 0,
            watchbydefault: true,
            watchatstart: true,
        };

        expect(watcher.callScheduleWatchCron()).toBe(false);
        expect(scheduleSpy).not.toHaveBeenCalled();
    });

    test('schedules cron, triggers watchatstart when store is empty, and stops cleanly', async () => {
        jest.useFakeTimers();
        jest.spyOn(runtimeMode, 'isOneshot').mockReturnValue(false);
        const stopFn = jest.fn();
        const scheduleSpy = jest
            .spyOn(cron, 'schedule')
            .mockReturnValue({ stop: stopFn } as any);
        jest.spyOn(storeContainer, 'getContainers').mockReturnValue([]);

        const watcher = new TestWatcher();
        watcher.log = { info: jest.fn() } as any;
        watcher.configuration = {
            cron: '*/5 * * * *',
            jitter: 1000,
            watchbydefault: true,
            watchatstart: true,
        };

        expect(watcher.callScheduleWatchCron()).toBe(true);
        expect(scheduleSpy).toHaveBeenCalledWith(
            '*/5 * * * *',
            expect.any(Function),
            { maxRandomDelay: 1000 },
        );
        expect(watcher.watchCronTimeout).toBeDefined();

        await watcher.deregisterComponent();
        expect(stopFn).toHaveBeenCalledTimes(1);
        expect(watcher.watchCron).toBeUndefined();
        expect(watcher.watchCronTimeout).toBeUndefined();
    });

    test('respects storeEmpty option without querying store', async () => {
        jest.spyOn(runtimeMode, 'isOneshot').mockReturnValue(false);
        const stopFn = jest.fn();
        jest.spyOn(cron, 'schedule').mockReturnValue({ stop: stopFn } as any);
        const getContainersSpy = jest.spyOn(storeContainer, 'getContainers');

        const watcher = new TestWatcher();
        watcher.log = { info: jest.fn() } as any;
        watcher.configuration = {
            cron: '0 * * * *',
            jitter: 0,
            watchbydefault: true,
            watchatstart: true,
        };

        watcher.callScheduleWatchCron({ storeEmpty: false });
        expect(getContainersSpy).not.toHaveBeenCalled();
        expect(watcher.configuration.watchatstart).toBe(false);
        expect(watcher.watchCronTimeout).toBeUndefined();
        await watcher.deregisterComponent();
    });
});

describe('watch, watchFromCron, checkContainer, and mapContainerToContainerReport', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('watchFromCron skips overlapping runs and logs summary', async () => {
        let release!: () => void;
        const watcher = new TestWatcher();
        watcher.log = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        } as any;
        watcher.configuration = {
            cron: '0 * * * *',
            jitter: 0,
            watchbydefault: true,
            watchatstart: false,
        };
        jest.spyOn(watcher, 'watch').mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = () =>
                        resolve([
                            {
                                container: {
                                    id: '1',
                                    updateAvailable: true,
                                } as Container,
                                changed: true,
                            },
                            {
                                container: {
                                    id: '2',
                                    updateAvailable: false,
                                    error: { message: 'boom' },
                                } as Container,
                                changed: false,
                            },
                        ]);
                }),
        );

        const first = watcher.watchFromCron();
        const skipped = await watcher.watchFromCron();
        expect(skipped).toEqual([]);
        expect(watcher.log.info).toHaveBeenCalledWith(
            'Watcher is already watching => skip watchFromCron',
        );

        release();
        const reports = await first;
        expect(reports).toHaveLength(2);
        expect(watcher.log.info).toHaveBeenCalledWith(
            'Cron finished (2 containers watched, 1 errors, 1 available updates)',
        );
    });

    test('watch emits start/stop/reports and catches getContainers errors', async () => {
        const startSpy = jest.spyOn(event, 'emitWatcherStart');
        const stopSpy = jest.spyOn(event, 'emitWatcherStop');
        const reportsSpy = jest.spyOn(event, 'emitContainerReports');
        const watcher = new TestWatcher();
        watcher.log = { warn: jest.fn(), debug: jest.fn() } as any;
        jest.spyOn(watcher, 'getContainers').mockRejectedValueOnce(
            new Error('list failed'),
        );

        const reports = await watcher.watch();
        expect(reports).toEqual([]);
        expect(watcher.log.warn).toHaveBeenCalledWith(
            expect.stringContaining('list failed'),
        );
        expect(startSpy).toHaveBeenCalledWith(watcher);
        expect(reportsSpy).toHaveBeenCalledWith([]);
        expect(stopSpy).toHaveBeenCalledWith(watcher);
    });

    test('base checkContainer delegates to findNewVersion and handles errors', async () => {
        class BaseCheckWatcher extends Watcher {
            findMock = jest.fn();
            async getContainers() {
                return [];
            }
            async findNewVersion(c: Container) {
                return this.findMock(c);
            }
        }
        jest.spyOn(runtimeMode, 'isOneshot').mockReturnValue(true);
        const emitReportSpy = jest.spyOn(event, 'emitContainerReport');

        const watcher = new BaseCheckWatcher();
        const childLog = {
            debug: jest.fn(),
            warn: jest.fn(),
            info: jest.fn(),
        };
        watcher.log = { child: jest.fn(() => childLog) } as any;

        watcher.findMock.mockRejectedValueOnce(new Error('registry down'));
        const c = {
            id: 'c1',
            name: 'app',
            watcher: 'local',
            updateAvailable: false,
        } as Container;

        const report = await watcher.watchContainer(c);
        expect(report.container.error).toEqual({ message: 'registry down' });
        expect(report.changed).toBe(false);
        expect(report.errorChanged).toBe(true);
        expect(emitReportSpy).toHaveBeenCalledWith(report);
    });

    test.each([
        ['first check fails', undefined, true, true],
        ['check starts to fail', {}, true, true],
        ['check keeps failing', { error: { message: 'old' } }, true, false],
        ['check recovers', { error: { message: 'old' } }, false, false],
        ['check still succeeds', {}, false, false],
    ])('errorChanged when %s', (_, previous, failing, expected) => {
        jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
            previous as Container | undefined,
        );
        jest.spyOn(storeContainer, 'insertContainer').mockImplementation(
            (c) => c as Container,
        );
        jest.spyOn(storeContainer, 'updateContainer').mockImplementation(
            (c) => c as Container,
        );
        const watcher = new TestWatcher();
        watcher.log = { child: () => ({ debug: jest.fn() }) } as any;
        const report = watcher.mapContainerToContainerReport({
            id: 'c1',
            name: 'app',
            watcher: 'local',
            ...(failing ? { error: { message: 'registry down' } } : {}),
        } as Container);
        expect(report.errorChanged).toBe(expected);
    });
});

describe('normalizeContainer, updatePrometheusGauge, and resolveWatchDigest', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('normalizeContainer resolves provider, invokes postNormalizeContainer, and validates', () => {
        const postHook = jest.fn();
        class HookWatcher extends TestWatcher {
            protected postNormalizeContainer(c: Container): void {
                postHook(c);
            }
        }
        const mockProvider = {
            getId: () => 'hub.public',
            normalizeImage: jest.fn((img) => ({ ...img, normalized: true })),
        };
        jest.spyOn(registry, 'getRegistries').mockReturnValue({} as any);
        jest.spyOn(
            registryProviderModule,
            'findRegistryProvider',
        ).mockReturnValue(mockProvider as any);
        const validateSpy = jest
            .spyOn(containerModel, 'validate')
            .mockImplementation((c: any) => c);

        const watcher = new HookWatcher();
        watcher.log = { warn: jest.fn() } as any;
        const input = {
            id: '1',
            name: 'app',
            watcher: 'w',
            image: {
                registry: { url: 'registry-1.docker.io', name: 'unknown' },
            },
        } as unknown as Container;

        const result = watcher.callNormalizeContainer(input);
        expect(result.image.registry.name).toBe('hub.public');
        expect(postHook).toHaveBeenCalledWith(result);
        expect(validateSpy).toHaveBeenCalledWith(result);
    });

    test('updatePrometheusGauge sets gauge value when gauge exists', () => {
        const set = jest.fn();
        jest.spyOn(prometheusWatcher, 'getWatchContainerGauge').mockReturnValue(
            { set } as any,
        );
        const watcher = new TestWatcher();
        watcher.type = 'docker';
        watcher.name = 'local';

        watcher.callUpdatePrometheusGauge([container('1'), container('2')]);
        expect(set).toHaveBeenCalledWith({ type: 'docker', name: 'local' }, 2);
    });

    test('resolveWatchDigest follows precedence rules', () => {
        const watcher = new TestWatcher();
        watcher.configuration = {
            cron: '0 * * * *',
            jitter: 0,
            watchbydefault: true,
            watchatstart: false,
            watchdigestdefault: true,
        };

        // upstreamTracked always forces false
        expect(
            watcher.callResolveWatchDigest({
                watchDigestLabel: 'true',
                upstreamTracked: true,
            }),
        ).toBe(false);

        // explicit label wins over centralOverride and isSemver
        expect(
            watcher.callResolveWatchDigest({
                watchDigestLabel: 'true',
                centralOverride: false,
                isSemver: true,
            }),
        ).toBe(true);
        expect(
            watcher.callResolveWatchDigest({
                watchDigestLabel: 'false',
                centralOverride: true,
                isSemver: false,
            }),
        ).toBe(false);

        // centralOverride wins over isSemver
        expect(
            watcher.callResolveWatchDigest({
                centralOverride: true,
                isSemver: true,
            }),
        ).toBe(true);

        // semver defaults to false without label or central override
        expect(
            watcher.callResolveWatchDigest({
                isSemver: true,
            }),
        ).toBe(false);

        // non-semver delegates to registryProvider.shouldWatchDigest
        const provider = {
            shouldWatchDigest: jest.fn(() => false),
        } as any;
        expect(
            watcher.callResolveWatchDigest({
                isSemver: false,
                registryProvider: provider,
                imageName: 'library/nginx',
            }),
        ).toBe(false);
        expect(provider.shouldWatchDigest).toHaveBeenCalledWith(
            undefined,
            'library/nginx',
            true,
        );

        // fallback to watchdigestdefault when no registryProvider
        expect(
            watcher.callResolveWatchDigest({
                isSemver: false,
            }),
        ).toBe(true);
    });
});

describe('syncStoredContainerFields and base findNewVersion', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('syncStoredContainerFields updates only changed fields and respects omitted vs explicit undefined keys', () => {
        jest.spyOn(registry, 'getRegistry').mockReturnValue({
            getId: () => 'hub.public',
        } as any);
        const watcher = new TestWatcher();
        const stored = {
            id: 'c1',
            name: 'app',
            watcher: 'old',
            delay: '24h',
            stack: 'old-stack',
            image: {
                registry: { name: 'hub', url: 'registry-1.docker.io' },
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                version: '1.0.0',
            },
        } as unknown as Container;

        // No-op when values already match
        expect(
            watcher.callSyncStoredContainerFields(stored, {
                watcher: 'old',
                delay: '24h',
            }),
        ).toBe(false);

        // Updates provided fields, clears explicit undefined, leaves omitted stack untouched
        expect(
            watcher.callSyncStoredContainerFields(stored, {
                watcher: 'local',
                resolveRegistryAlias: true,
                delay: undefined,
                watchDigest: true,
                isSemver: false,
                imageVersion: '1.0.1',
            }),
        ).toBe(true);

        expect(stored.watcher).toBe('local');
        expect(stored.image.registry.name).toBe('hub.public');
        expect(stored.delay).toBeUndefined();
        expect(stored.stack).toBe('old-stack');
        expect(stored.image.digest.watch).toBe(true);
        expect(stored.image.tag.semver).toBe(false);
        expect(stored.image.version).toBe('1.0.1');
    });

    test('base findNewVersion handles missing registry and legacy v1 digest fallback', async () => {
        class BaseFindWatcher extends Watcher {
            async getContainers() {
                return [];
            }
        }
        const watcher = new BaseFindWatcher();
        const childLog = {
            debug: jest.fn(),
            warn: jest.fn(),
            info: jest.fn(),
            error: jest.fn(),
        };
        watcher.log = {
            warn: jest.fn(),
            child: jest.fn(() => childLog),
        } as any;
        watcher.configuration = {
            cron: '0 * * * *',
            jitter: 0,
            watchbydefault: true,
            watchatstart: false,
            watchdigestdefault: true,
        };

        const c = {
            id: 'c1',
            name: 'app',
            watcher: 'local',
            image: {
                id: 'img1',
                name: 'library/nginx',
                registry: { name: 'missing', url: 'registry-1.docker.io' },
                tag: { value: 'latest', semver: false },
                digest: { watch: true, repo: 'sha256:local123' },
            },
        } as unknown as Container;

        jest.spyOn(registry, 'getRegistry').mockImplementationOnce(() => {
            throw new Error('not found');
        });
        await expect(watcher.findNewVersion(c)).rejects.toThrow(
            'Unsupported registry (missing)',
        );

        jest.spyOn(registry, 'getRegistry').mockReturnValueOnce(
            undefined as any,
        );
        await expect(watcher.findNewVersion(c)).resolves.toEqual({
            tag: 'latest',
        });
        expect(childLog.error).toHaveBeenCalledWith(
            'Unsupported registry (missing)',
        );

        const mockProvider = {
            shouldWatchDigest: jest.fn(() => true),
            getTags: jest.fn().mockResolvedValue([]),
            getImageManifestDigest: jest.fn().mockResolvedValue({
                digest: 'sha256:remote123',
                version: 1,
            }),
        };
        jest.spyOn(registry, 'getRegistry').mockReturnValueOnce(
            mockProvider as any,
        );

        const res = await watcher.findNewVersion(c);
        expect(res).toEqual({
            tag: 'latest',
            digest: 'sha256:remote123',
            created: undefined,
        });
        expect(c.image.digest.value).toBe('sha256:local123');
    });
});
