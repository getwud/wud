import { Container } from '../../../model/container';
import * as event from '../../../event';
import type { PerformUpdateOptions } from '../docker/Docker';
import { HealthVerdict, smokeTest, waitForHealthy } from '../docker/health';
import {
    RollbackConfig,
    isContainerAlreadyStoppedError,
} from '../docker/rollback';
import { RollbackReport, RollbackServiceOutcome } from '../Trigger';
import type Dockercompose from './Dockercompose';

export type RollbackServiceVerdict = RollbackServiceOutcome['verdict'];

/**
 * Extract error message safely from an unknown error.
 */
function getErrorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/**
 * Per-service state kept for the duration of a project transaction.
 */
interface TransactionService {
    serviceKey: string;
    container: Container;
    config: RollbackConfig;
    wasRunning: boolean;
    oldImageRef?: string;
    archiveName?: string;
    verdict?: RollbackServiceVerdict;
    reason?: string;
    reverted?: boolean;
    restoredContainerId?: string;
    recreateOnly?: boolean;
    s4PendingStart?: boolean;
}

export interface ProjectTransactionOptions {
    resolveContainerUpdateOptions?: (
        c: Container,
    ) => Partial<PerformUpdateOptions>;
    isRecreateOnly?: (c: Container) => boolean;
}

function serviceName(container: Container): string {
    return container.name || container.id;
}

function normalizeContainerName(name?: string): string | undefined {
    const normalized = name?.replace(/^\//, '');
    return normalized || undefined;
}

function recordRestartedProvider(
    restartedProviders: Set<string>,
    containerId?: string,
    containerName?: string,
): void {
    if (containerId) {
        restartedProviders.add(containerId);
    }
    const normalizedName = normalizeContainerName(containerName);
    if (normalizedName) {
        restartedProviders.add(normalizedName);
    }
}

/**
 * Snapshot the current state of a service before it is swapped so the whole
 * project can be reverted later.
 */
async function snapshotService(
    trigger: Dockercompose,
    service: TransactionService,
): Promise<void> {
    const watcher = trigger.getWatcher(service.container);
    const { dockerApi } = watcher;
    const currentContainer = await trigger.getCurrentContainer(
        dockerApi,
        service.container,
    );
    if (!currentContainer) {
        throw new Error(
            `Unable to inspect service ${serviceName(service.container)}`,
        );
    }
    const spec = await trigger.inspectContainer(currentContainer, trigger.log);
    service.wasRunning = spec.State.Running;
    service.oldImageRef = spec.Image;
}

/**
 * Evaluate the health gate of one opted-in service after its swap.
 */
async function gateService(
    trigger: Dockercompose,
    service: TransactionService,
): Promise<HealthVerdict> {
    const watcher = trigger.getWatcher(service.container);
    const { dockerApi } = watcher;
    const newContainer = await dockerApi.getContainer(service.container.name);
    let verdict: HealthVerdict = await waitForHealthy(
        newContainer,
        { window: service.config.window, interval: service.config.interval },
        trigger.log,
    );
    if (verdict === 'no-healthcheck') {
        verdict = await smokeTest(
            newContainer,
            { grace: service.config.grace, interval: service.config.interval },
            trigger.log,
        );
    }
    return verdict;
}

/**
 * Stop+remove the new container, restore the archive under the original name
 * and start it again if it was running (ordered, no half-revert).
 */
async function revertService(
    trigger: Dockercompose,
    service: TransactionService,
): Promise<boolean> {
    const log = trigger.log;
    const name = service.container.name;
    if (!service.archiveName) {
        log.error(
            `Unable to revert service ${name}: no rollback archive is available`,
        );
        return false;
    }
    try {
        const watcher = trigger.getWatcher(service.container);
        const { dockerApi } = watcher;
        const newContainer = await dockerApi.getContainer(name);
        try {
            await newContainer.stop();
        } catch (e: unknown) {
            if (!isContainerAlreadyStoppedError(e)) {
                throw e;
            }
            log.warn(
                `Replacement container for service ${name} was already stopped before revert`,
            );
        }
        await newContainer.remove({ force: true });
        const archive = await dockerApi.getContainer(service.archiveName);
        let archiveId: string | undefined;
        try {
            const spec = await archive.inspect();
            if (spec?.Id) {
                archiveId = spec.Id;
            }
        } catch {
            // fallback to archive.id
            archiveId = archive.id;
        }
        await archive.rename({ name });
        const restored = archiveId
            ? await dockerApi.getContainer(archiveId)
            : await dockerApi.getContainer(name);
        if (service.wasRunning) {
            await restored.start();
        }
        service.reverted = true;
        service.restoredContainerId = archiveId || archive.id;
        return true;
    } catch (e: unknown) {
        const message = getErrorMessage(e);
        log.error(
            `Failed to revert service ${name} (${message}); remaining archives left unchanged`,
        );
        return false;
    }
}

/**
 * Restart a service that was never swapped when the container whose network it
 * shares (`NetworkMode: container:<id|name>`) was itself reverted or restarted:
 * a running container stays in the network namespace of its provider's previous
 * run, which no longer has any connectivity. Returns the restarted container
 * id and name, or undefined when no restart was needed.
 */
async function restartNetworkDependent(
    trigger: Dockercompose,
    service: TransactionService,
    restartedProviders: Set<string>,
): Promise<{ id?: string; name?: string } | undefined> {
    if (restartedProviders.size === 0) {
        return undefined;
    }
    const { dockerApi } = trigger.getWatcher(service.container);
    const current = await dockerApi.getContainer(service.container.name);
    const spec = await current.inspect();
    const networkMode = spec.HostConfig?.NetworkMode ?? '';
    if (
        !networkMode.startsWith('container:') ||
        !restartedProviders.has(networkMode.slice('container:'.length)) ||
        !(spec.State?.Running || service.wasRunning)
    ) {
        return undefined;
    }
    await current.restart();
    trigger.log.info(
        `Restarted service ${service.serviceKey} to join the network of its reverted provider`,
    );
    return {
        id: spec.Id,
        name: spec.Name || service.container.name,
    };
}

/**
 * Remove the archive of a service after a successful commit.
 */
async function removeArchive(
    trigger: Dockercompose,
    service: TransactionService,
): Promise<void> {
    if (!service.archiveName) {
        return;
    }
    try {
        const watcher = trigger.getWatcher(service.container);
        const archive = await watcher.dockerApi.getContainer(
            service.archiveName,
        );
        await archive.remove({ force: true });
    } catch (e: unknown) {
        trigger.log.warn(
            `Unable to remove archive ${service.archiveName} (${getErrorMessage(e)})`,
        );
    }
}

/**
 * Prune the superseded image of a service after a successful commit.
 */
async function pruneService(
    trigger: Dockercompose,
    service: TransactionService,
): Promise<void> {
    if (!trigger.configuration.prune || service.recreateOnly === true) {
        return;
    }
    try {
        const watcher = trigger.getWatcher(service.container);
        await trigger.pruneImages(
            watcher.dockerApi,
            trigger.resolveRegistry(service.container),
            service.container,
            trigger.log,
        );
        await trigger.removePreviousImage(
            watcher.dockerApi,
            trigger.resolveRegistry(service.container),
            service.container,
            trigger.log,
        );
    } catch (e: unknown) {
        trigger.log.warn(
            `Unable to prune the previous image of ${serviceName(service.container)} (${getErrorMessage(e)})`,
        );
    }
}

/**
 * CLI-free project transaction (blueprint §2.4).
 *
 * Phase 0: pull every image, then implicit `.back`, before any mutation
 *          (abort on pull or write failure).
 * Phase 1: swap every service, in dependency order, with a rename-first
 *          archive (no rollback gate yet; `service_healthy` dependencies of
 *          later services are awaited through `gateDependency`).
 * Phase 2: gate only opted-in services, short-circuiting on the first failure.
 * Phase 3: commit (remove archives + deferred prune) or revert the whole
 * project (every recreated service, `.back` copied back only once all
 * services are restored).
 */
export async function performProjectTransaction(
    trigger: Dockercompose,
    composeFile: string,
    containersFiltered: Container[],
    mappings: { current: string; update: string; service?: string }[],
    gateDependency?: (container: Container) => Promise<void>,
    options?: ProjectTransactionOptions,
): Promise<boolean> {
    const log = trigger.log;

    const services: TransactionService[] = containersFiltered.map(
        (container) => ({
            serviceKey: serviceName(container),
            container,
            config: trigger.resolveRollback(container),
            wasRunning: false,
            recreateOnly: options?.isRecreateOnly?.(container) === true,
        }),
    );

    // PHASE 0 - pull every image first, so that a pull failure (rate limit,
    // registry outage) cannot interrupt the swaps of a half-updated project.
    try {
        for (const service of services) {
            if (!service.recreateOnly) {
                await trigger.preload(service.container);
            }
        }
    } catch (e: unknown) {
        log.error(
            `Unable to pull the images of ${composeFile} (${getErrorMessage(e)}); aborting before any container mutation`,
        );
        return false;
    }

    // PHASE 0 - implicit backup before any mutation.
    try {
        await trigger.ensureComposeBackup(composeFile);
        log.info(
            `Rollback enabled: forced backup of ${composeFile} as ${composeFile}.back`,
        );
    } catch (e: unknown) {
        log.error(
            `Unable to backup ${composeFile} before the rollback transaction (${getErrorMessage(e)}); aborting without mutating anything`,
        );
        return false;
    }

    // PHASE 0 - rewrite the compose file with the new versions.
    try {
        await trigger.rewriteComposeFile(composeFile, mappings);
    } catch (e: unknown) {
        log.error(
            `Unable to rewrite ${composeFile} (${getErrorMessage(e)}); aborting before any container mutation`,
        );
        return false;
    }

    // PHASE 1 - snapshot + swap every service, keeping archives.
    try {
        for (const service of services) {
            await snapshotService(trigger, service);
            const extraUpdateOptions =
                options?.resolveContainerUpdateOptions?.(service.container) ??
                {};
            const outcome = await trigger.performUpdate(service.container, {
                archive: true,
                keepArchive: true,
                gateHealth: false,
                deferPrune: true,
                runHooks: false,
                emitEvents: false,
                ...extraUpdateOptions,
            });
            if (outcome?.rolledBack || outcome?.status !== 'succeeded') {
                if (
                    outcome?.rolledBack &&
                    outcome.status === 'failed' &&
                    outcome.error?.step === 'S4'
                ) {
                    service.s4PendingStart = true;
                }
                const failureReason =
                    outcome?.reason ||
                    outcome?.error?.message ||
                    (outcome?.rolledBack ? 'rolled-back' : 'swap-failed');
                log.warn(
                    `Service ${service.serviceKey} update was rolled back or failed during swap (${failureReason})`,
                );
                service.verdict =
                    (outcome?.reason as RollbackServiceVerdict) || 'crashed';
                service.reason = String(failureReason);
                await finalizeRevert(
                    trigger,
                    composeFile,
                    services,
                    'swap-failed',
                    [service],
                );
                return false;
            }
            service.archiveName = outcome?.archiveName;
            if (gateDependency) {
                // Dependents declared `condition: service_healthy` on this
                // service: wait before swapping them (a throw reverts all).
                await gateDependency(service.container);
            }
        }
    } catch (e: unknown) {
        log.error(
            `Project transaction failed while swapping services (${getErrorMessage(e)}); reverting`,
        );
        await finalizeRevert(trigger, composeFile, services, 'swap-failed');
        return false;
    }

    // PHASE 2 - gate opted-in services only, short-circuit on first failure.
    const failures: TransactionService[] = [];
    for (const service of services.filter((s) => s.config.enabled)) {
        let verdict: HealthVerdict;
        try {
            verdict = await gateService(trigger, service);
        } catch (e: unknown) {
            verdict = 'crashed';
            log.warn(
                `Gate of ${service.serviceKey} errored (${getErrorMessage(e)}); treating as failed`,
            );
        }
        service.verdict = verdict;
        service.reason = verdict;
        if (verdict !== 'healthy') {
            failures.push(service);
            break;
        }
    }

    if (failures.length === 0) {
        // PHASE 3 - COMMIT.
        for (const service of services) {
            await removeArchive(trigger, service);
            await pruneService(trigger, service);
            try {
                const watcher = trigger.getWatcher(service.container);
                if (watcher?.dockerApi && watcher?.reconcileContainer) {
                    const newContainer = await watcher.dockerApi.getContainer(
                        service.container.name,
                    );
                    const newContainerSpec = await newContainer.inspect();
                    await watcher.reconcileContainer(newContainerSpec.Id, {
                        oldContainerId: service.container.id,
                        forceRefresh: true,
                    });
                }
            } catch (reconcileErr: unknown) {
                log.warn(
                    `Post-commit reconcile failed for service ${service.serviceKey}: ${getErrorMessage(reconcileErr)}`,
                );
            }
        }
        log.info(`Project ${composeFile} committed on the new versions`);
        return true;
    }

    // PHASE 3 - REVERT the whole project.
    await finalizeRevert(trigger, composeFile, services, undefined, failures);
    return false;
}

/**
 * Revert every recreated service and copy `.back` back only when all services
 * were restored. Emits a single project-scoped rollback event.
 */
async function finalizeRevert(
    trigger: Dockercompose,
    composeFile: string,
    services: TransactionService[],
    forcedError?: string,
    failures?: TransactionService[],
): Promise<void> {
    const log = trigger.log;
    const start = Date.now();
    let allReverted = true;
    // Containers started again by this revert, in dependency order (tracked by
    // both container ID and normalized container name), so that dependents of
    // their network namespace can be restarted after them.
    const restartedProviders = new Set<string>();

    for (const service of services) {
        if (service.s4PendingStart) {
            // S1-S3 already completed inside rollbackToArchive and only S4
            // (starting the already-renamed container) failed — e.g. because
            // its network_mode provider had not been reverted yet.
            try {
                const watcher = trigger.getWatcher(service.container);
                const { dockerApi } = watcher;
                const restored = await dockerApi.getContainer(
                    service.container.name,
                );
                let restoredId: string | undefined;
                try {
                    const spec = await restored.inspect();
                    if (spec?.Id) {
                        restoredId = spec.Id;
                    }
                } catch {
                    restoredId = restored.id || service.container.id;
                }
                if (service.wasRunning) {
                    await restored.start();
                }
                service.reverted = true;
                service.restoredContainerId =
                    restoredId || restored.id || service.container.id;
                if (service.wasRunning) {
                    recordRestartedProvider(
                        restartedProviders,
                        service.restoredContainerId,
                        service.container.name,
                    );
                }
                try {
                    if (watcher?.reconcileContainer) {
                        await watcher.reconcileContainer(
                            service.restoredContainerId,
                            {
                                forceRefresh: true,
                            },
                        );
                    }
                } catch (reconcileErr: unknown) {
                    log.warn(
                        `Post-revert reconcile failed for service ${service.serviceKey}: ${getErrorMessage(reconcileErr)}`,
                    );
                }
            } catch (e: unknown) {
                allReverted = false;
                log.error(
                    `Failed to start restored service ${service.container.name} (${getErrorMessage(e)}); remaining archives left unchanged`,
                );
            }
            continue;
        }
        // Services that were not yet swapped during an aborted swap phase
        // require no container rollback as their original container is intact,
        // but they lost their network if its provider was swapped and reverted.
        if (forcedError !== undefined && !service.archiveName) {
            try {
                const restarted = await restartNetworkDependent(
                    trigger,
                    service,
                    restartedProviders,
                );
                if (restarted) {
                    recordRestartedProvider(
                        restartedProviders,
                        restarted.id,
                        restarted.name,
                    );
                }
            } catch (e: unknown) {
                allReverted = false;
                log.error(
                    `Failed to restart service ${service.container.name} after its network provider was reverted (${getErrorMessage(e)})`,
                );
            }
            continue;
        }
        const restored = await revertService(trigger, service);
        if (!restored) {
            allReverted = false;
        } else {
            if (service.wasRunning) {
                recordRestartedProvider(
                    restartedProviders,
                    service.restoredContainerId,
                    service.container.name,
                );
            }
            try {
                const watcher = trigger.getWatcher(service.container);
                if (watcher?.reconcileContainer) {
                    const restoredId =
                        service.restoredContainerId || service.container.id;
                    await watcher.reconcileContainer(restoredId, {
                        forceRefresh: true,
                    });
                }
            } catch (reconcileErr: unknown) {
                log.warn(
                    `Post-revert reconcile failed for service ${service.serviceKey}: ${getErrorMessage(reconcileErr)}`,
                );
            }
        }
    }

    // Copy `.back` back only when the full revert succeeded.
    if (allReverted) {
        try {
            await trigger.restoreComposeFileFromBackup(composeFile);
            log.info(
                `Project ${composeFile} restored from ${composeFile}.back`,
            );
        } catch (e: unknown) {
            allReverted = false;
            log.error(
                `Unable to restore ${composeFile} from its backup (${getErrorMessage(e)})`,
            );
        }
    }

    const outcomeServices: RollbackServiceOutcome[] = services.map(
        (service) => {
            if (failures && failures.includes(service)) {
                return {
                    service: service.serviceKey,
                    containerName: serviceName(service.container),
                    verdict: service.verdict || 'crashed',
                    reason: service.reason || 'unknown',
                };
            }
            if (service.reverted) {
                return {
                    service: service.serviceKey,
                    containerName: serviceName(service.container),
                    verdict: 'project-revert',
                    reason: 'project-revert',
                };
            }
            return {
                service: service.serviceKey,
                containerName: serviceName(service.container),
                verdict: service.verdict || 'project-revert',
                reason: forcedError || 'restore-failed',
            };
        },
    );

    const report: RollbackReport = {
        scope: 'project',
        composeFile,
        services: outcomeServices,
        durationMs: Date.now() - start,
        status: allReverted ? 'succeeded' : 'failed',
        error: allReverted
            ? undefined
            : {
                  step: forcedError || 'revert',
                  message: 'project revert incomplete',
              },
    };

    log.warn(
        `Project ${composeFile} rolled back (status: ${report.status}, ${outcomeServices.length} services)`,
    );
    event.emitContainerRollback(report);
}
