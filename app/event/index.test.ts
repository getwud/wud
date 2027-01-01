import * as event from './index';
import type { Container } from '../model/container';
import type { RollbackReport } from '../triggers/providers/Trigger';
import type Watcher from '../watchers/Watcher';
import type { ContainerReport } from '../watchers/Watcher';

const sampleContainer = { id: 'c1', name: 'app' } as Container;
const samplePreviousContainer = { id: 'c1', name: 'app-prev' } as Container;
const sampleReport: ContainerReport = {
    container: sampleContainer,
    changed: true,
};
const sampleRollback: RollbackReport = {
    scope: 'container',
    container: sampleContainer,
    status: 'succeeded',
};
const sampleWatcher = { name: 'local' } as Watcher;

const eventTestCases: Array<{
    name: string;
    emitter: (payload: never) => void;
    register: (handler: event.EventHandler<[never]>) => void;
    unregister: (handler: event.EventHandler<[never]>) => void;
    payload: unknown;
}> = [
    {
        name: 'ContainerReports',
        emitter: event.emitContainerReports as (payload: never) => void,
        register: event.registerContainerReports as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerReports as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: [sampleReport],
    },
    {
        name: 'ContainerReport',
        emitter: event.emitContainerReport as (payload: never) => void,
        register: event.registerContainerReport as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerReport as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleReport,
    },
    {
        name: 'ContainerAdded',
        emitter: event.emitContainerAdded as (payload: never) => void,
        register: event.registerContainerAdded as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerAdded as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleContainer,
    },
    {
        name: 'ContainerUpdated',
        emitter: event.emitContainerUpdated as (payload: never) => void,
        register: event.registerContainerUpdated as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerUpdated as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleContainer,
    },
    {
        name: 'ContainerRemoved',
        emitter: event.emitContainerRemoved as (payload: never) => void,
        register: event.registerContainerRemoved as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerRemoved as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleContainer,
    },
    {
        name: 'ContainerRollback',
        emitter: event.emitContainerRollback as (payload: never) => void,
        register: event.registerContainerRollback as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerRollback as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleRollback,
    },
    {
        name: 'ContainerUpdatePre',
        emitter: event.emitContainerUpdatePre as (payload: never) => void,
        register: event.registerContainerUpdatePre as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerUpdatePre as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleContainer,
    },
    {
        name: 'ContainerUpdateSuccess',
        emitter: event.emitContainerUpdateSuccess as (payload: never) => void,
        register: event.registerContainerUpdateSuccess as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerUpdateSuccess as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleContainer,
    },
    {
        name: 'ContainerUpdateFailure',
        emitter: event.emitContainerUpdateFailure as (payload: never) => void,
        register: event.registerContainerUpdateFailure as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterContainerUpdateFailure as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleContainer,
    },
    {
        name: 'WatcherStart',
        emitter: event.emitWatcherStart as (payload: never) => void,
        register: event.registerWatcherStart as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterWatcherStart as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleWatcher,
    },
    {
        name: 'WatcherStop',
        emitter: event.emitWatcherStop as (payload: never) => void,
        register: event.registerWatcherStop as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterWatcherStop as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: sampleWatcher,
    },
    {
        name: 'WatchStart',
        emitter: event.emitWatchStart as (payload: never) => void,
        register: event.registerWatchStart as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterWatchStart as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: { watcher: 'local', total: 1 },
    },
    {
        name: 'WatchProgress',
        emitter: event.emitWatchProgress as (payload: never) => void,
        register: event.registerWatchProgress as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterWatchProgress as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: {
            watcher: 'local',
            processed: 1,
            total: 1,
            container: sampleContainer,
        },
    },
    {
        name: 'WatchStop',
        emitter: event.emitWatchStop as (payload: never) => void,
        register: event.registerWatchStop as (
            handler: event.EventHandler<[never]>,
        ) => void,
        unregister: event.unregisterWatchStop as (
            handler: event.EventHandler<[never]>,
        ) => void,
        payload: { watcher: 'local', processed: 1, total: 1 },
    },
];

test.each(eventTestCases)(
    '$name channel executes registered handler on emit and stops after unregister',
    async ({ register, unregister, emitter, payload }) => {
        const handlerMock = jest.fn((item) => item);
        register(handlerMock);

        emitter(payload as never);
        expect(handlerMock).toHaveBeenCalledTimes(1);
        expect(handlerMock).toHaveBeenCalledWith(payload);

        unregister(handlerMock);
        emitter(payload as never);
        expect(handlerMock).toHaveBeenCalledTimes(1);
    },
);

test('emitContainerUpdated forwards both updated and previous container arguments', () => {
    const handler = jest.fn();
    event.registerContainerUpdated(handler);
    try {
        event.emitContainerUpdated(sampleContainer, samplePreviousContainer);
        expect(handler).toHaveBeenCalledWith(
            sampleContainer,
            samplePreviousContainer,
        );
    } finally {
        event.unregisterContainerUpdated(handler);
    }
});

describe('waitForPendingEvents', () => {
    test('should wait for asynchronous container report handlers to complete', async () => {
        let reportFinished = false;
        let reportsFinished = false;

        const reportHandler = jest.fn(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            reportFinished = true;
        });
        const reportsHandler = jest.fn(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            reportsFinished = true;
        });

        event.registerContainerReport(reportHandler);
        event.registerContainerReports(reportsHandler);

        event.emitContainerReport(sampleReport);
        event.emitContainerReports([sampleReport]);

        expect(reportFinished).toBe(false);
        expect(reportsFinished).toBe(false);

        await event.waitForPendingEvents();

        expect(reportFinished).toBe(true);
        expect(reportsFinished).toBe(true);

        event.unregisterContainerReport(reportHandler);
        event.unregisterContainerReports(reportsHandler);
    });

    test('should settle even if an async handler rejects', async () => {
        const failingHandler = jest.fn(async () => {
            throw new Error('trigger failure');
        });

        event.registerContainerReport(failingHandler);
        event.emitContainerReport(sampleReport);

        await expect(event.waitForPendingEvents()).resolves.toBeUndefined();

        event.unregisterContainerReport(failingHandler);
    });

    test('should properly unregister wrapped handlers and tolerate unregistering unknown handlers', () => {
        const handler = jest.fn();
        event.registerContainerReport(handler);
        event.unregisterContainerReport(handler);
        event.unregisterContainerReport(handler);
        event.emitContainerReport(sampleReport);
        expect(handler).not.toHaveBeenCalled();

        const reportsHandler = jest.fn();
        event.registerContainerReports(reportsHandler);
        event.unregisterContainerReports(reportsHandler);
        event.unregisterContainerReports(reportsHandler);
        event.emitContainerReports([sampleReport]);
        expect(reportsHandler).not.toHaveBeenCalled();
    });
});

describe('maxListeners', () => {
    test('should have maxListeners configured to 0 (unlimited)', () => {
        expect(event.getMaxListeners()).toBe(0);
    });

    test('should allow setting maxListeners', () => {
        const original = event.getMaxListeners();
        try {
            event.setMaxListeners(42);
            expect(event.getMaxListeners()).toBe(42);
        } finally {
            event.setMaxListeners(original);
        }
    });

    test('should allow registering more than 10 listeners without emitting MaxListenersExceededWarning', async () => {
        const warningListener = jest.fn();
        process.on('warning', warningListener);

        const handlers: Array<event.EventHandler<[ContainerReport[]]>> = [];
        try {
            for (let i = 0; i < 15; i++) {
                const handler = jest.fn();
                handlers.push(handler);
                event.registerContainerReports(handler);
            }

            // Yield event loop to allow any potential warning to be processed
            await new Promise((resolve) => setImmediate(resolve));

            expect(warningListener).not.toHaveBeenCalled();
        } finally {
            process.off('warning', warningListener);
            for (const handler of handlers) {
                event.unregisterContainerReports(handler);
            }
        }
    });
});
