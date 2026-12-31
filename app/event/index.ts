import events from 'events';
import type { Container } from '../model/container';
import type { RollbackReport } from '../triggers/providers/Trigger';
import type Watcher from '../watchers/Watcher';
import type { ContainerReport } from '../watchers/Watcher';

export type EventHandler<TArgs extends unknown[]> = (...args: TArgs) => unknown;

export interface WatchStartEvent {
    watcher?: string;
    total: number;
}

export interface WatchProgressEvent {
    watcher?: string;
    processed: number;
    total: number;
    container?: Container;
}

export interface WatchStopEvent {
    watcher?: string;
    processed?: number;
    total?: number;
}

interface EventChannel<TArgs extends unknown[]> {
    emit: (...args: TArgs) => void;
    register: (handler: EventHandler<TArgs>) => void;
    unregister: (handler: EventHandler<TArgs>) => void;
}

interface EventChannelOptions {
    trackPending?: boolean;
}

// Build EventEmitter
const eventEmitter = new events.EventEmitter();
eventEmitter.setMaxListeners(0);

// Container related events
const WUD_CONTAINER_ADDED = 'wud:container-added';
const WUD_CONTAINER_UPDATED = 'wud:container-updated';
const WUD_CONTAINER_REMOVED = 'wud:container-removed';
const WUD_CONTAINER_REPORT = 'wud:container-report';
const WUD_CONTAINER_REPORTS = 'wud:container-reports';
const WUD_CONTAINER_ROLLBACK = 'wud:container-rollback';
const WUD_CONTAINER_UPDATE_PRE = 'wud:container-update-pre';
const WUD_CONTAINER_UPDATE_SUCCESS = 'wud:container-update-success';
const WUD_CONTAINER_UPDATE_FAILURE = 'wud:container-update-failure';

// Watcher events
const WUD_WATCH_START = 'wud:watch-start';
const WUD_WATCH_PROGRESS = 'wud:watch-progress';
const WUD_WATCH_STOP = 'wud:watch-stop';

// Watcher related events
const WUD_WATCHER_START = 'wud:watcher-start';
const WUD_WATCHER_STOP = 'wud:watcher-stop';

const pendingHandlers: PromiseLike<unknown>[] = [];

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return (
        Boolean(value) &&
        typeof (value as PromiseLike<unknown>).then === 'function'
    );
}

function createEventChannel<TArgs extends unknown[]>(
    eventName: string,
    options: EventChannelOptions = {},
): EventChannel<TArgs> {
    if (!options.trackPending) {
        return {
            emit: (...args: TArgs) => {
                eventEmitter.emit(eventName, ...args);
            },
            register: (handler: EventHandler<TArgs>) => {
                eventEmitter.on(eventName, handler);
            },
            unregister: (handler: EventHandler<TArgs>) => {
                eventEmitter.off(eventName, handler);
            },
        };
    }

    const wrappedHandlers = new Map<EventHandler<TArgs>, EventHandler<TArgs>>();

    return {
        emit: (...args: TArgs) => {
            eventEmitter.emit(eventName, ...args);
        },
        register: (handler: EventHandler<TArgs>) => {
            const wrapped: EventHandler<TArgs> = (...args: TArgs) => {
                const res = handler(...args);
                if (isPromiseLike(res)) {
                    pendingHandlers.push(res);
                }
                return res;
            };
            wrappedHandlers.set(handler, wrapped);
            eventEmitter.on(eventName, wrapped);
        },
        unregister: (handler: EventHandler<TArgs>) => {
            const wrapped = wrappedHandlers.get(handler) ?? handler;
            eventEmitter.off(eventName, wrapped);
            wrappedHandlers.delete(handler);
        },
    };
}

/**
 * Wait for all pending asynchronous event handlers to settle.
 */
export async function waitForPendingEvents(): Promise<void> {
    while (pendingHandlers.length > 0) {
        await Promise.allSettled(
            pendingHandlers.splice(0, pendingHandlers.length),
        );
    }
}

export const {
    emit: emitContainerReports,
    register: registerContainerReports,
    unregister: unregisterContainerReports,
} = createEventChannel<[containerReports: ContainerReport[]]>(
    WUD_CONTAINER_REPORTS,
    { trackPending: true },
);

export const {
    emit: emitContainerRollback,
    register: registerContainerRollback,
    unregister: unregisterContainerRollback,
} = createEventChannel<[rollbackReport: RollbackReport]>(
    WUD_CONTAINER_ROLLBACK,
);

export const {
    emit: emitContainerReport,
    register: registerContainerReport,
    unregister: unregisterContainerReport,
} = createEventChannel<[containerReport: ContainerReport]>(
    WUD_CONTAINER_REPORT,
    { trackPending: true },
);

export const {
    emit: emitContainerAdded,
    register: registerContainerAdded,
    unregister: unregisterContainerAdded,
} = createEventChannel<[containerAdded: Container]>(WUD_CONTAINER_ADDED);

export const {
    emit: emitContainerUpdated,
    register: registerContainerUpdated,
    unregister: unregisterContainerUpdated,
} = createEventChannel<
    [containerUpdated: Container, previousContainer?: Container]
>(WUD_CONTAINER_UPDATED);

export const {
    emit: emitContainerRemoved,
    register: registerContainerRemoved,
    unregister: unregisterContainerRemoved,
} = createEventChannel<[containerRemoved: Container]>(WUD_CONTAINER_REMOVED);

export const {
    emit: emitContainerUpdatePre,
    register: registerContainerUpdatePre,
    unregister: unregisterContainerUpdatePre,
} = createEventChannel<[containerUpdatePre: Container]>(
    WUD_CONTAINER_UPDATE_PRE,
);

export const {
    emit: emitContainerUpdateSuccess,
    register: registerContainerUpdateSuccess,
    unregister: unregisterContainerUpdateSuccess,
} = createEventChannel<[containerUpdateSuccess: Container]>(
    WUD_CONTAINER_UPDATE_SUCCESS,
);

export const {
    emit: emitContainerUpdateFailure,
    register: registerContainerUpdateFailure,
    unregister: unregisterContainerUpdateFailure,
} = createEventChannel<[containerUpdateFailure: Container]>(
    WUD_CONTAINER_UPDATE_FAILURE,
);

export const {
    emit: emitWatcherStart,
    register: registerWatcherStart,
    unregister: unregisterWatcherStart,
} = createEventChannel<[watcher: Watcher]>(WUD_WATCHER_START);

export const {
    emit: emitWatcherStop,
    register: registerWatcherStop,
    unregister: unregisterWatcherStop,
} = createEventChannel<[watcher: Watcher]>(WUD_WATCHER_STOP);

export const {
    emit: emitWatchStart,
    register: registerWatchStart,
    unregister: unregisterWatchStart,
} = createEventChannel<[data: WatchStartEvent]>(WUD_WATCH_START);

export const {
    emit: emitWatchProgress,
    register: registerWatchProgress,
    unregister: unregisterWatchProgress,
} = createEventChannel<[data: WatchProgressEvent]>(WUD_WATCH_PROGRESS);

export const {
    emit: emitWatchStop,
    register: registerWatchStop,
    unregister: unregisterWatchStop,
} = createEventChannel<[data: WatchStopEvent]>(WUD_WATCH_STOP);

/**
 * Set max listeners for the event emitter (0 for unlimited).
 * @param maxListeners
 */
export function setMaxListeners(maxListeners: number): void {
    eventEmitter.setMaxListeners(maxListeners);
}

/**
 * Get max listeners for the event emitter (0 means unlimited).
 */
export function getMaxListeners(): number {
    return eventEmitter.getMaxListeners();
}
