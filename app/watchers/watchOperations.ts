import crypto from 'crypto';
import * as event from '../event';
import logger from '../log';
import { Container } from '../model/container';
import * as registry from '../registry';
import Watcher, { ContainerReport } from './Watcher';

const log = logger.child({ component: 'watchOperations' });

const activeWatchJobs = new Map<string, string>();

export class WatcherNotFoundError extends Error {
    public readonly containerId: string;
    public readonly watcherName: string;

    constructor(containerId: string, watcherName: string) {
        super(
            `No provider found for container ${containerId} and provider ${watcherName}`,
        );
        this.name = 'WatcherNotFoundError';
        this.containerId = containerId;
        this.watcherName = watcherName;
    }
}

export class ContainerNotFoundInWatcherError extends Error {
    public readonly containerId: string;

    constructor(containerId: string) {
        super(`Container ${containerId} not found in watcher`);
        this.name = 'ContainerNotFoundInWatcherError';
        this.containerId = containerId;
    }
}

export type WatcherLookupResult =
    | { status: 'found'; id: string; watcher: Watcher }
    | { status: 'not_found'; message: string }
    | { status: 'ambiguous'; message: string; candidates: string[] };

export interface AsyncWatchStartResult {
    status: 'started';
    jobId: string;
    deduplicated: boolean;
}

function getRegisteredWatchers(): Record<string, Watcher> {
    return (registry.getState().watcher || {}) as Record<string, Watcher>;
}

/**
 * Resolve a watcher by exact registry ID (e.g. `kubernetes.prod`),
 * shorthand Docker watcher name (`docker.${ref}`), or unique `watcher.name`.
 * Returns an ambiguity error if multiple providers share the same name.
 */
export function findWatcherByNameOrId(ref: string): WatcherLookupResult {
    const watchers = getRegisteredWatchers();

    if (Object.prototype.hasOwnProperty.call(watchers, ref)) {
        return { status: 'found', id: ref, watcher: watchers[ref] };
    }

    const dockerId = `docker.${ref}`;
    if (Object.prototype.hasOwnProperty.call(watchers, dockerId)) {
        return { status: 'found', id: dockerId, watcher: watchers[dockerId] };
    }

    const matches = Object.entries(watchers).filter(
        ([, watcher]) => watcher.name === ref,
    );
    if (matches.length === 1) {
        const [[id, watcher]] = matches;
        return { status: 'found', id, watcher };
    }
    if (matches.length > 1) {
        const candidates = matches.map(([id]) => id).sort();
        return {
            status: 'ambiguous',
            candidates,
            message: `Multiple watchers matched "${ref}". Specify the full watcher ID (${candidates.join(', ')}).`,
        };
    }

    return {
        status: 'not_found',
        message: `Watcher not found: "${ref}".`,
    };
}

/**
 * Locate the registered watcher responsible for a given container.
 */
export function findWatcherForContainer(
    container: Container,
): Watcher | undefined {
    const watchers = getRegisteredWatchers();
    return (
        watchers[`docker.${container.watcher}`] ||
        Object.values(watchers).find((w) => w.name === container.watcher)
    );
}

/**
 * Run a fresh watch check for a single container and emit its report.
 */
export async function watchSingleContainer(
    container: Container,
): Promise<ContainerReport> {
    const watcher = findWatcherForContainer(container);
    if (!watcher) {
        throw new WatcherNotFoundError(container.id, container.watcher);
    }

    const containers = await watcher.getContainers();
    const containerFound = containers.find(
        (containerInList) => containerInList.id === container.id,
    );
    if (!containerFound) {
        throw new ContainerNotFoundInWatcherError(container.id);
    }

    const containerReport = await watcher.watchContainer(containerFound);
    if (containerReport) {
        event.emitContainerReports([containerReport]);
    }
    return containerReport;
}

/**
 * Check whether an async or sync watch job is currently active for `scopeKey`.
 */
export function isWatchActive(scopeKey = 'all'): boolean {
    return activeWatchJobs.has(scopeKey);
}

/**
 * Start a background watch across the provided watchers, deduplicating
 * concurrent runs sharing the same `scopeKey`.
 */
export function startAsyncWatch(
    watchers: Watcher[],
    scopeKey = 'all',
): AsyncWatchStartResult {
    const existingJobId = activeWatchJobs.get(scopeKey);
    if (existingJobId) {
        return {
            status: 'started',
            jobId: existingJobId,
            deduplicated: true,
        };
    }

    const jobId = crypto.randomUUID();
    activeWatchJobs.set(scopeKey, jobId);

    (async () => {
        try {
            await Promise.all(watchers.map((watcher) => watcher.watch()));
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            log.error(`Error in background watch: ${message}`);
        } finally {
            if (activeWatchJobs.get(scopeKey) === jobId) {
                activeWatchJobs.delete(scopeKey);
            }
        }
    })();

    return {
        status: 'started',
        jobId,
        deduplicated: false,
    };
}

/**
 * Execute a synchronous watch across the provided watchers, tracking the
 * active scope in `activeWatchJobs` for the duration of the run.
 */
export async function runSyncWatch(
    watchers: Watcher[],
    scopeKey = 'all',
): Promise<void> {
    const jobId = crypto.randomUUID();
    const tracked = !activeWatchJobs.has(scopeKey);
    if (tracked) {
        activeWatchJobs.set(scopeKey, jobId);
    }
    try {
        await Promise.all(watchers.map((watcher) => watcher.watch()));
    } finally {
        if (tracked && activeWatchJobs.get(scopeKey) === jobId) {
            activeWatchJobs.delete(scopeKey);
        }
    }
}

/**
 * Clear all tracked in-flight watch jobs (intended for unit tests).
 */
export function resetWatchJobsForTest(): void {
    activeWatchJobs.clear();
}
