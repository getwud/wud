import Dockerode from 'dockerode';
import { Logger } from 'pino';
import { Container } from '../../../model/container';
import {
    wudRollbackEnable,
    wudRollbackGrace,
    wudRollbackInterval,
    wudRollbackWindow,
} from '../../../watchers/providers/docker/label';
import { HealthVerdict, evaluateHealthGate } from './health';

/**
 * Resolved rollback configuration for a single container.
 */
export interface RollbackConfig {
    enabled: boolean;
    window: number;
    interval: number;
    grace: number;
}

/**
 * Trigger-level rollback defaults (Joi-validated trigger configuration).
 */
export interface RollbackTriggerDefaults {
    rollback: boolean;
    rollbackwindow: number;
    rollbackinterval: number;
    rollbackgrace: number;
}

/**
 * Details about a failed rollback step.
 */
export interface RollbackError {
    step?: string;
    message?: string;
    code?: string;
}

/**
 * Outcome of a rename-first swap, optionally health-gated.
 */
export interface SwapOutcome {
    rolledBack: boolean;
    reason?: HealthVerdict | string;
    durationMs: number;
    archiveName?: string;
    status: 'succeeded' | 'failed';
    error?: RollbackError;
    containerId?: string;
    cause?: unknown;
}

/**
 * Parse a `"true" | "false"` label value (case-insensitive).
 */
export function parseRollbackBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true') {
            return true;
        }
        if (normalized === 'false') {
            return false;
        }
    }
    return undefined;
}

/**
 * Parse a finite strictly-positive integer label value.
 */
export function parseRollbackInteger(value: unknown): number | undefined {
    if (typeof value === 'number') {
        return Number.isInteger(value) && value > 0 ? value : undefined;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
    }
    return undefined;
}

/**
 * Resolve the effective rollback configuration: per-container label wins over
 * the trigger-level default.
 */
export function resolveRollbackConfig(
    container: Container,
    triggerDefaults: RollbackTriggerDefaults,
): RollbackConfig {
    const labels = container.labels || {};
    return {
        enabled:
            parseRollbackBoolean(labels[wudRollbackEnable]) ??
            triggerDefaults.rollback === true,
        window:
            parseRollbackInteger(labels[wudRollbackWindow]) ??
            triggerDefaults.rollbackwindow,
        interval:
            parseRollbackInteger(labels[wudRollbackInterval]) ??
            triggerDefaults.rollbackinterval,
        grace:
            parseRollbackInteger(labels[wudRollbackGrace]) ??
            triggerDefaults.rollbackgrace,
    };
}

/**
 * Build the archive name keeping the old container as the rollback source.
 */
export function buildArchiveName(containerName: string): string {
    return `${containerName}-wud-old-${Date.now()}`;
}

/**
 * Check whether an error returned by `container.stop()` indicates that the
 * container is already stopped (Docker Engine HTTP 304 Not Modified, or
 * Podman / daemon messages reporting `'already stopped'` / `'not running'`).
 */
export function isContainerAlreadyStoppedError(err: unknown): boolean {
    if (
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        (err as { statusCode?: unknown }).statusCode === 304
    ) {
        return true;
    }
    const message = (
        err instanceof Error ? err.message : String(err ?? '')
    ).toLowerCase();
    return (
        message.includes('already stopped') || message.includes('not running')
    );
}

export interface ReplaceContainerOptions {
    /** The container currently running (the rollback source when archiving). */
    currentContainer: Dockerode.Container;
    /** Its inspected spec (used for the original name). */
    currentContainerSpec: Dockerode.ContainerInspectInfo;
    /** Create options for the replacement (already pointing at the new image). */
    createOptions: Dockerode.ContainerCreateOptions;
    /** Original container name. */
    containerName: string;
    /** Whether the container was running before the swap. */
    wasRunning: boolean;
    /** Resolved gate configuration (window/interval/grace). */
    gate: RollbackConfig;
    /** Keep the old container as `<name>-wud-old-<ts>` instead of removing it. */
    archive?: boolean;
    /** Keep the archive after a healthy verdict (caller commits/reverts later). */
    keepArchive?: boolean;
    /** Gate the replacement health; defaults to true. */
    gateHealth?: boolean;
    /** Emit rollback warning/reporting; defaults to true. */
    emitRollback?: boolean;
    /** Create the replacement container (provider helper, incl. multi-network fallback). */
    createNewContainer: (
        options: Dockerode.ContainerCreateOptions,
    ) => Promise<Dockerode.Container>;
    /** Archive name builder (injectable for tests). */
    buildArchiveName?: (containerName: string) => string;
    log: Logger;
}

interface RollbackStepOptions {
    opts: ReplaceContainerOptions;
    newContainer: Dockerode.Container;
    archiveName: string;
    verdict: HealthVerdict | string;
    startTime: number;
    cause?: unknown;
}

export type ArchiveRestoreStep = 'S1' | 'S2' | 'S3' | 'S4';

export interface RestoreArchivedContainerOptions {
    /** Replacement container to stop (S1) and remove (S2). */
    newContainer: Dockerode.Container;
    /** Target name to restore the archive to (S3). */
    containerName: string;
    /** Whether to start the restored container (S4). */
    wasRunning: boolean;
    /**
     * Resolve the archived container handle right before S3 (rename),
     * avoiding archive lookup if S1/S2 fails.
     */
    getArchiveContainer: () =>
        Dockerode.Container | Promise<Dockerode.Container>;
    /**
     * Optional resolver for the handle to start in S4 (after S3 rename).
     * Defaults to the archive container handle returned by `getArchiveContainer`.
     */
    getContainerToStart?: (
        archiveContainer: Dockerode.Container,
    ) => Dockerode.Container | Promise<Dockerode.Container>;
    /** Warning message logged when S1 hits an already-stopped error. */
    alreadyStoppedMessage?: string;
    log: Logger;
}

export interface RestoreArchivedContainerResult {
    ok: boolean;
    archiveContainer?: Dockerode.Container;
    step?: ArchiveRestoreStep;
    error?: unknown;
}

/**
 * Restore an archived container under its original name in strict order
 * (S1 stop replacement, S2 remove replacement, S3 rename archive back,
 * S4 start restored container when `wasRunning` is true).
 *
 * Aborts immediately on the first failing step, leaving the container/archive
 * state unchanged (no half-revert).
 */
export async function restoreArchivedContainer(
    opts: RestoreArchivedContainerOptions,
): Promise<RestoreArchivedContainerResult> {
    const { newContainer, containerName, wasRunning, log } = opts;

    // S1 - stop the broken replacement.
    try {
        await newContainer.stop();
    } catch (e: unknown) {
        if (isContainerAlreadyStoppedError(e)) {
            log.warn(
                opts.alreadyStoppedMessage ??
                    'Replacement was already stopped before rollback',
            );
        } else {
            return { ok: false, step: 'S1', error: e };
        }
    }

    // S2 - remove it to free the original name.
    try {
        await newContainer.remove({ force: true });
    } catch (e: unknown) {
        return { ok: false, step: 'S2', error: e };
    }

    // S3 - restore the archive under the original name (consumes the source).
    let archiveContainer: Dockerode.Container;
    try {
        archiveContainer = await opts.getArchiveContainer();
        await archiveContainer.rename({ name: containerName });
    } catch (e: unknown) {
        return { ok: false, step: 'S3', error: e };
    }

    // S4 - restore liveness when it was running before the swap.
    if (wasRunning) {
        try {
            const containerToStart = opts.getContainerToStart
                ? await opts.getContainerToStart(archiveContainer)
                : archiveContainer;
            await containerToStart.start();
        } catch (e: unknown) {
            return { ok: false, step: 'S4', error: e };
        }
    }

    return { ok: true, archiveContainer };
}

/**
 * Restore the archived container under its original name.
 *
 * Strictly ordered (S1 stop new, S2 remove new, S3 rename archive back,
 * S4 start restored) so the rollback source is consumed only as the last
 * renaming step: a failure aborts before the next step, leaving the
 * container/archive state unchanged (no half-revert).
 */
async function rollbackToArchive({
    opts,
    newContainer,
    archiveName,
    verdict,
    startTime,
    cause,
}: RollbackStepOptions): Promise<SwapOutcome> {
    const { log, containerName } = opts;
    const durationMs = () => Date.now() - startTime;

    const fail = (step: string, err: unknown): SwapOutcome => {
        const error: RollbackError = {
            step,
            message: err instanceof Error ? err.message : String(err),
            code: (err as { code?: string })?.code,
        };
        log.error(
            {
                event: 'rollback-failed',
                containerName,
                archiveName,
                step,
                error,
            },
            `Rollback failed at ${step} (${error.message}); ` +
                `container/archive state left unchanged. ` +
                `Archive kept as ${archiveName} for manual recovery.`,
        );
        return {
            rolledBack: true,
            reason: verdict,
            durationMs: durationMs(),
            status: 'failed',
            error,
            archiveName,
            ...(cause !== undefined ? { cause } : {}),
        };
    };

    const restore = await restoreArchivedContainer({
        newContainer,
        containerName,
        wasRunning: opts.wasRunning,
        getArchiveContainer: () => opts.currentContainer,
        log,
    });
    if (!restore.ok) {
        return fail(restore.step, restore.error);
    }

    if (opts.emitRollback !== false) {
        log.warn(
            `Rollback succeeded: ${containerName} restored (reason: ${verdict})`,
        );
    } else {
        log.warn(
            `Restored previous container ${containerName} after replacement failure (reason: ${verdict})`,
        );
    }
    return {
        rolledBack: true,
        reason: verdict,
        durationMs: durationMs(),
        status: 'succeeded',
        archiveName,
        containerId: opts.currentContainer.id,
        ...(cause !== undefined ? { cause } : {}),
    };
}

/**
 * Replace a container, optionally gating the replacement on its health and
 * rolling back to the previous container when it does not prove healthy.
 *
 * With `archive` (rename-first), the old container is renamed
 * `<name>-wud-old-<ts>` before the replacement is created under the original
 * name, so it stays available as the rollback source until the verdict.
 */
export async function replaceContainerWithHealthGate(
    opts: ReplaceContainerOptions,
): Promise<SwapOutcome> {
    const { log, containerName } = opts;
    const startTime = Date.now();
    const gateHealth = opts.gateHealth !== false && opts.wasRunning;

    // No archive: plain replacement (no rollback source available).
    if (opts.archive !== true) {
        if (opts.wasRunning) {
            await opts.currentContainer.stop();
        }
        await opts.currentContainer.remove({ force: true });
        const newContainer = await opts.createNewContainer(opts.createOptions);
        if (opts.wasRunning) {
            await newContainer.start();
        }
        return {
            rolledBack: false,
            durationMs: Date.now() - startTime,
            status: 'succeeded',
            containerId: newContainer.id,
        };
    }

    const archiveName = (opts.buildArchiveName || buildArchiveName)(
        containerName,
    );

    // Stop the old container before renaming if it was running, avoiding port collisions.
    if (opts.wasRunning) {
        await opts.currentContainer.stop();
    }

    // Rename the old container out of the way; the archive is the
    // rollback source for the whole gate.
    await opts.currentContainer.rename({ name: archiveName });

    let newContainer: Dockerode.Container;
    try {
        newContainer = await opts.createNewContainer(opts.createOptions);
    } catch (e) {
        // Nothing started yet: restore the archive name and rethrow.
        log.warn(
            `Unable to create the replacement for ${containerName}; restoring the previous container`,
        );
        try {
            await opts.currentContainer.rename({ name: containerName });
            if (opts.wasRunning) {
                await opts.currentContainer.start();
            }
        } catch (restoreError) {
            log.error(
                { err: restoreError },
                `Unable to restore the original name ${containerName} (still archived as ${archiveName})`,
            );
        }
        throw e;
    }

    if (opts.wasRunning) {
        try {
            await newContainer.start();
        } catch (e) {
            return rollbackToArchive({
                opts,
                newContainer,
                archiveName,
                verdict: 'crashed',
                startTime,
                cause: e,
            });
        }
    }

    let verdict: HealthVerdict = 'healthy';
    if (gateHealth) {
        verdict = await evaluateHealthGate(newContainer, opts.gate, log);
    }

    if (verdict === 'healthy') {
        if (opts.keepArchive !== true) {
            try {
                await opts.currentContainer.remove({ force: true });
            } catch (e) {
                log.warn(
                    `Unable to remove the archived container ${archiveName} (${e})`,
                );
            }
        }
        return {
            rolledBack: false,
            durationMs: Date.now() - startTime,
            status: 'succeeded',
            archiveName: opts.keepArchive === true ? archiveName : undefined,
            containerId: newContainer.id,
        };
    }

    return rollbackToArchive({
        opts,
        newContainer,
        archiveName,
        verdict,
        startTime,
    });
}
