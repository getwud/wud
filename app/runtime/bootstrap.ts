/**
 * WUD bootstrap orchestrator.
 * Two modes:
 * - server: full startup (store -> auth -> prometheus -> registry -> api).
 * - oneshot: components registration only (no store, no auth, no server).
 */
import Dockerode from 'dockerode';
import { Logger } from 'pino';
import * as registry from '../registry';
import { cleanupSelfUpdateHelper } from '../triggers/providers/docker/self';
import { RunMode } from './mode';

interface SelfUpdateTriggerLike {
    configuration?: {
        selfupdate?: boolean;
        prune?: boolean;
        selfupdatetimeout?: number;
    };
}

interface DockerWatcherLike {
    type?: string;
    dockerApi?: Dockerode;
    log?: Logger;
}

const DEFAULT_SELF_UPDATE_TIMEOUT_MS = 120_000;
const CLEANUP_WAIT_BUFFER_MS = 30_000;

/**
 * Schedule best-effort background cleanup of any completed `wud-self-update`
 * helper container (and its superseded image when `prune` is enabled) across
 * registered Docker watchers whenever a trigger has `selfupdate` enabled.
 */
export function scheduleSelfUpdateCleanup(): Promise<boolean>[] {
    if (typeof registry.getState !== 'function') {
        return [];
    }
    const state = registry.getState();
    const triggers = Object.values(
        state?.trigger ?? {},
    ) as SelfUpdateTriggerLike[];
    const selfUpdateTriggers = triggers.filter(
        (t) => t.configuration?.selfupdate === true,
    );
    if (selfUpdateTriggers.length === 0) {
        return [];
    }

    const prune = selfUpdateTriggers.some(
        (t) => t.configuration?.prune === true,
    );
    const maxHealthTimeoutMs = Math.max(
        ...selfUpdateTriggers.map((t) =>
            typeof t.configuration?.selfupdatetimeout === 'number'
                ? t.configuration.selfupdatetimeout
                : DEFAULT_SELF_UPDATE_TIMEOUT_MS,
        ),
    );
    const maxWaitMs = maxHealthTimeoutMs + CLEANUP_WAIT_BUFFER_MS;

    const watchers = Object.values(state?.watcher ?? {}) as DockerWatcherLike[];
    const tasks: Promise<boolean>[] = [];
    for (const watcher of watchers) {
        if (watcher.type !== 'docker' || !watcher.dockerApi || !watcher.log) {
            continue;
        }
        const task = cleanupSelfUpdateHelper(watcher.dockerApi, watcher.log, {
            prune,
            maxWaitMs,
        }).catch(() => false);
        tasks.push(task);
    }
    return tasks;
}

/**
 * Bootstrap WUD for the given run mode.
 * In one-shot mode the store is never initialized and no background task
 * (cron, watch at start, docker events, signal handlers, HTTP server) runs.
 */
export async function bootstrap(options: { mode: RunMode }) {
    if (options.mode === 'oneshot') {
        await registry.registerComponents();
        return;
    }

    // Server startup order (preserved from the legacy main):
    // store.init -> bootstrapAuth -> prometheus.init -> registry.init -> api.init
    const store = await import('../store');
    const { bootstrapAuth } = await import('../store/auth_bootstrap');
    const prometheus = await import('../prometheus');
    const api = await import('../api');

    await store.store.init();
    await bootstrapAuth();
    prometheus.init();
    await registry.init();
    await api.init();
    scheduleSelfUpdateCleanup();
}
