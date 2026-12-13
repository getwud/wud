// @ts-nocheck
import events from 'events';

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

const pendingHandlers: Promise<any>[] = [];
const wrappedContainerReportsHandlers = new Map();
const wrappedContainerReportHandlers = new Map();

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

/**
 * Emit ContainerReports event.
 * @param containerReports
 */
export function emitContainerReports(containerReports) {
    eventEmitter.emit(WUD_CONTAINER_REPORTS, containerReports);
}

/**
 * Register to ContainersResult event.
 * @param handler
 */
export function registerContainerReports(handler) {
    const wrapped = (...args) => {
        const res = handler(...args);
        if (res && typeof res.then === 'function') {
            pendingHandlers.push(res);
        }
        return res;
    };
    wrappedContainerReportsHandlers.set(handler, wrapped);
    eventEmitter.on(WUD_CONTAINER_REPORTS, wrapped);
}

/**
 * Emit a container rollback event.
 * @param rollbackReport
 */
export function emitContainerRollback(rollbackReport) {
    eventEmitter.emit(WUD_CONTAINER_ROLLBACK, rollbackReport);
}

/**
 * Register to container rollback event.
 * @param handler
 */
export function registerContainerRollback(handler) {
    eventEmitter.on(WUD_CONTAINER_ROLLBACK, handler);
}

export function unregisterContainerRollback(handler) {
    eventEmitter.off(WUD_CONTAINER_ROLLBACK, handler);
}

/**
 * Emit ContainerReport event.
 * @param containerReport
 */
export function emitContainerReport(containerReport) {
    eventEmitter.emit(WUD_CONTAINER_REPORT, containerReport);
}

/**
 * Register to ContainerReport event.
 * @param handler
 */
export function registerContainerReport(handler) {
    const wrapped = (...args) => {
        const res = handler(...args);
        if (res && typeof res.then === 'function') {
            pendingHandlers.push(res);
        }
        return res;
    };
    wrappedContainerReportHandlers.set(handler, wrapped);
    eventEmitter.on(WUD_CONTAINER_REPORT, wrapped);
}

/**
 * Emit container added.
 * @param containerAdded
 */
export function emitContainerAdded(containerAdded) {
    eventEmitter.emit(WUD_CONTAINER_ADDED, containerAdded);
}

/**
 * Register to container added event.
 * @param handler
 */
export function registerContainerAdded(handler) {
    eventEmitter.on(WUD_CONTAINER_ADDED, handler);
}

/**
 * Emit container updated.
 * @param containerUpdated
 * @param previousContainer the container as it was before the update, if known
 */
export function emitContainerUpdated(containerUpdated, previousContainer?) {
    eventEmitter.emit(
        WUD_CONTAINER_UPDATED,
        containerUpdated,
        previousContainer,
    );
}

/**
 * Register to container updated event.
 * @param handler
 */
export function registerContainerUpdated(handler) {
    eventEmitter.on(WUD_CONTAINER_UPDATED, handler);
}

/**
 * Emit container removed.
 * @param containerRemoved
 */
export function emitContainerRemoved(containerRemoved) {
    eventEmitter.emit(WUD_CONTAINER_REMOVED, containerRemoved);
}

/**
 * Register to container removed event.
 * @param handler
 */
export function registerContainerRemoved(handler) {
    eventEmitter.on(WUD_CONTAINER_REMOVED, handler);
}

export function emitContainerUpdatePre(containerUpdatePre) {
    eventEmitter.emit(WUD_CONTAINER_UPDATE_PRE, containerUpdatePre);
}

export function registerContainerUpdatePre(handler) {
    eventEmitter.on(WUD_CONTAINER_UPDATE_PRE, handler);
}

export function emitContainerUpdateSuccess(containerUpdateSuccess) {
    eventEmitter.emit(WUD_CONTAINER_UPDATE_SUCCESS, containerUpdateSuccess);
}

export function registerContainerUpdateSuccess(handler) {
    eventEmitter.on(WUD_CONTAINER_UPDATE_SUCCESS, handler);
}

export function emitContainerUpdateFailure(containerUpdateFailure) {
    eventEmitter.emit(WUD_CONTAINER_UPDATE_FAILURE, containerUpdateFailure);
}

export function registerContainerUpdateFailure(handler) {
    eventEmitter.on(WUD_CONTAINER_UPDATE_FAILURE, handler);
}

export function emitWatcherStart(watcher) {
    eventEmitter.emit(WUD_WATCHER_START, watcher);
}

export function registerWatcherStart(handler) {
    eventEmitter.on(WUD_WATCHER_START, handler);
}

export function emitWatcherStop(watcher) {
    eventEmitter.emit(WUD_WATCHER_STOP, watcher);
}

export function registerWatcherStop(handler) {
    eventEmitter.on(WUD_WATCHER_STOP, handler);
}

export function emitWatchStart(data) {
    eventEmitter.emit(WUD_WATCH_START, data);
}

export function registerWatchStart(handler) {
    eventEmitter.on(WUD_WATCH_START, handler);
}

export function emitWatchProgress(data) {
    eventEmitter.emit(WUD_WATCH_PROGRESS, data);
}

export function registerWatchProgress(handler) {
    eventEmitter.on(WUD_WATCH_PROGRESS, handler);
}

export function emitWatchStop(data) {
    eventEmitter.emit(WUD_WATCH_STOP, data);
}

export function registerWatchStop(handler) {
    eventEmitter.on(WUD_WATCH_STOP, handler);
}

export function unregisterContainerReports(handler) {
    const wrapped = wrappedContainerReportsHandlers.get(handler) || handler;
    eventEmitter.off(WUD_CONTAINER_REPORTS, wrapped);
    wrappedContainerReportsHandlers.delete(handler);
}
export function unregisterContainerReport(handler) {
    const wrapped = wrappedContainerReportHandlers.get(handler) || handler;
    eventEmitter.off(WUD_CONTAINER_REPORT, wrapped);
    wrappedContainerReportHandlers.delete(handler);
}
export function unregisterContainerAdded(handler) {
    eventEmitter.off(WUD_CONTAINER_ADDED, handler);
}
export function unregisterContainerUpdated(handler) {
    eventEmitter.off(WUD_CONTAINER_UPDATED, handler);
}
export function unregisterContainerRemoved(handler) {
    eventEmitter.off(WUD_CONTAINER_REMOVED, handler);
}
export function unregisterContainerUpdatePre(handler) {
    eventEmitter.off(WUD_CONTAINER_UPDATE_PRE, handler);
}
export function unregisterContainerUpdateSuccess(handler) {
    eventEmitter.off(WUD_CONTAINER_UPDATE_SUCCESS, handler);
}
export function unregisterContainerUpdateFailure(handler) {
    eventEmitter.off(WUD_CONTAINER_UPDATE_FAILURE, handler);
}
export function unregisterWatcherStart(handler) {
    eventEmitter.off(WUD_WATCHER_START, handler);
}
export function unregisterWatcherStop(handler) {
    eventEmitter.off(WUD_WATCHER_STOP, handler);
}
export function unregisterWatchStart(handler) {
    eventEmitter.off(WUD_WATCH_START, handler);
}
export function unregisterWatchProgress(handler) {
    eventEmitter.off(WUD_WATCH_PROGRESS, handler);
}
export function unregisterWatchStop(handler) {
    eventEmitter.off(WUD_WATCH_STOP, handler);
}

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

/**
 * Optional version evidence changed.
 * This is a display-only invalidation signal.
 */
const WUD_VERSION_EVIDENCE_CHANGED = 'wud:version-evidence-changed';

export function emitVersionEvidenceChanged(): void {
    eventEmitter.emit(WUD_VERSION_EVIDENCE_CHANGED, {});
}

export function registerVersionEvidenceChanged(handler: () => void): void {
    eventEmitter.on(WUD_VERSION_EVIDENCE_CHANGED, handler);
}

export function unregisterVersionEvidenceChanged(handler: () => void): void {
    eventEmitter.off(WUD_VERSION_EVIDENCE_CHANGED, handler);
}
