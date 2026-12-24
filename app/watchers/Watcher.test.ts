import Watcher from './Watcher';
import { Container } from '../model/container';

class TestWatcher extends Watcher {
    check = jest.fn();
    async watch() {
        return [];
    }
    async getContainers() {
        return [];
    }
    protected async checkContainer(container: Container) {
        return this.check(container);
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
    test('createDelayConfigurationSchema validates delaystrategy and delaymaxcandidates', async () => {
        const Joi = (await import('joi')).default;
        const { createDelayConfigurationSchema, MAX_DELAY_MAX_CANDIDATES } =
            await import('./Watcher');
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
