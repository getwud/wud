import express, { Request, Response, Router } from 'express';
import nocache from './nocache';
import * as storeContainer from '../store/container';
import * as registry from '../registry';
import {
    ContainerNotFoundInWatcherError,
    runSyncWatch,
    startAsyncWatch,
    WatcherNotFoundError,
    watchSingleContainer,
} from '../watchers/watchOperations';
import { getServerConfiguration } from '../configuration';
import { getAssociatedTriggersForContainer } from './component';
import { isAdminRequest, requireRole } from './rbac';
import logger from '../log';
import joi from 'joi';
import { Container } from '../model/container';
import Watcher from '../watchers/Watcher';
import Trigger from '../triggers/providers/Trigger';

const log = logger.child({ component: 'container' });

const router: Router = express.Router();

const serverConfiguration = getServerConfiguration();

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Return registered watchers.
 */
function getWatchers(): Record<string, Watcher> {
    return registry.getState().watcher;
}

/**
 * Return registered triggers.
 */
function getTriggers(): Record<string, Trigger> {
    return registry.getState().trigger;
}

/**
 * Get containers from store.
 */
export function getContainersFromStore(
    query: Record<string, unknown>,
): Container[] {
    return storeContainer.getContainers(query);
}

/**
 * Get all (filtered) containers.
 */
export function getContainers(req: Request, res: Response): void {
    const { query } = req;
    res.status(200).json(
        getContainersFromStore(query as Record<string, unknown>),
    );
}

/**
 * Get a container by id.
 */
export function getContainer(req: Request, res: Response): void {
    const id = String(req.params.id);
    const container = storeContainer.getContainer(id);
    if (container) {
        res.status(200).json(container);
    } else {
        res.sendStatus(404);
    }
}

/**
 * Get container results history by id.
 */
export function getContainerHistory(req: Request, res: Response): Response {
    const id = String(req.params.id);
    const rawLimit = req.query?.limit;
    let limit = 50;
    if (rawLimit !== undefined && rawLimit !== '') {
        const strLimit = Array.isArray(rawLimit) ? rawLimit[0] : rawLimit;
        if (typeof strLimit !== 'string' || !/^\d+$/.test(strLimit.trim())) {
            return res.status(400).json({
                error: 'Bad Request',
                message:
                    'Invalid limit parameter (must be an integer between 1 and 200)',
            });
        }
        const parsed = parseInt(strLimit.trim(), 10);
        if (parsed < 1 || parsed > 200) {
            return res.status(400).json({
                error: 'Bad Request',
                message:
                    'Invalid limit parameter (must be an integer between 1 and 200)',
            });
        }
        limit = parsed;
    }

    const container = storeContainer.getContainer(id);
    if (!container) {
        return res.sendStatus(404);
    }

    const rows = storeContainer.getContainerHistory(id, limit);
    return res
        .status(200)
        .json(rows.map((row) => storeContainer.formatContainerHistoryRow(row)));
}

/**
 * Delete a container by id.
 */
export function deleteContainer(req: Request, res: Response): void {
    if (!serverConfiguration.feature.delete) {
        res.sendStatus(403);
    } else {
        const id = String(req.params.id);
        const container = storeContainer.getContainer(id);
        if (container) {
            storeContainer.deleteContainer(id);
            res.sendStatus(204);
        } else {
            res.sendStatus(404);
        }
    }
}

/**
 * Watch all containers.
 */
export async function watchContainers(
    req: Request,
    res: Response,
): Promise<Response | void> {
    const isAsync = req.query.async === 'true';

    try {
        const watchers = Object.values(getWatchers());
        if (!isAsync) {
            await runSyncWatch(watchers, 'all');
            return getContainers(req, res);
        }

        const { status, jobId } = startAsyncWatch(watchers, 'all');
        return res.status(202).json({ status, jobId });
    } catch (e: unknown) {
        const message = getErrorMessage(e);
        res.status(500).json({
            error: `Error when watching images (${message})`,
            message,
        });
    }
}

export async function getContainerTriggers(
    req: Request,
    res: Response,
): Promise<void> {
    const id = String(req.params.id);

    const container = storeContainer.getContainer(id);
    if (container) {
        const includeConfiguration = isAdminRequest(req);
        const associatedTriggers = getAssociatedTriggersForContainer(
            container,
            includeConfiguration,
        );
        res.status(200).json(associatedTriggers);
    } else {
        res.sendStatus(404);
    }
}

/**
 * Run trigger for a specific container.
 */
export async function runTriggerForContainer(
    req: Request,
    res: Response,
): Promise<void> {
    const id = String(req.params.id);
    const triggerType = String(req.params.triggerType);
    const triggerName = String(req.params.triggerName);
    const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as { overrideCooldown?: unknown })
            : undefined;
    const overrideCooldown =
        req.query?.overrideCooldown === 'true' ||
        req.query?.overrideCooldown === (true as unknown) ||
        body?.overrideCooldown === true ||
        body?.overrideCooldown === 'true';

    const containerToTrigger = storeContainer.getContainer(id);
    if (containerToTrigger) {
        const triggerToRun = getTriggers()[`${triggerType}.${triggerName}`];
        if (triggerToRun) {
            try {
                if (overrideCooldown) {
                    containerToTrigger.overrideCooldown = true;
                }
                await triggerToRun.trigger(containerToTrigger);
                log.info(
                    `Trigger executed with success (type=${triggerType}, name=${triggerName}, container=${JSON.stringify(containerToTrigger)})`,
                );
                res.status(200).json({});
            } catch (e: unknown) {
                const message = getErrorMessage(e);
                log.warn(
                    `Error when running trigger (type=${triggerType}, name=${triggerName}) (${message})`,
                );
                res.status(500).json({
                    error: 'Trigger execution failed',
                    message: `Error when running trigger (type=${triggerType}, name=${triggerName}) (${message})`,
                });
            }
        } else {
            res.status(404).json({
                error: 'Not found',
                message: 'Trigger not found',
            });
        }
    } else {
        res.status(404).json({
            error: 'Not found',
            message: 'Container not found',
        });
    }
}

interface RunTriggerForContainersBody {
    containers: string[];
    overrideCooldown?: boolean;
}

const runTriggerForContainersSchema = joi
    .object<RunTriggerForContainersBody>({
        containers: joi.array().items(joi.string().min(1)).min(1).required(),
        overrideCooldown: joi.boolean().truthy('true').falsy('false'),
    })
    .options({ stripUnknown: true, convert: true });

/**
 * Run a trigger once for a batch of containers.
 * Batch-capable triggers (e.g. dockercompose) receive all containers in a
 * single call so a compose stack is rewritten and recreated only once.
 */
export async function runTriggerForContainers(
    req: Request,
    res: Response,
): Promise<void> {
    const triggerType = String(req.params.triggerType);
    const triggerName = String(req.params.triggerName);

    const { error, value } = runTriggerForContainersSchema.validate(
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? req.body
            : {},
    );
    if (error) {
        res.status(400).json({
            error: 'Bad Request',
            message: `Invalid request body (${error.message})`,
        });
        return;
    }
    const containerIds: string[] = [...new Set<string>(value.containers)];

    const triggerToRun = getTriggers()[`${triggerType}.${triggerName}`];
    if (!triggerToRun) {
        res.status(404).json({
            error: 'Not found',
            message: 'Trigger not found',
        });
        return;
    }
    if (
        typeof triggerToRun.supportsBatch !== 'function' ||
        !triggerToRun.supportsBatch()
    ) {
        res.status(400).json({
            error: 'Bad Request',
            message: `Trigger ${triggerType}.${triggerName} does not support batch execution`,
        });
        return;
    }

    const containers: Container[] = [];
    const missingContainerIds: string[] = [];
    for (const id of containerIds) {
        const container = storeContainer.getContainer(id);
        if (container) {
            containers.push(container);
        } else {
            missingContainerIds.push(id);
        }
    }
    if (missingContainerIds.length > 0) {
        res.status(404).json({
            error: 'Not found',
            message: `Container not found (${missingContainerIds.join(', ')})`,
        });
        return;
    }

    // Apply the cooldown override before filtering: `updateAvailable` is a
    // getter that returns false while a container is cooling down unless
    // `overrideCooldown` is set.
    const overrideCooldown =
        req.query?.overrideCooldown === 'true' ||
        req.query?.overrideCooldown === (true as unknown) ||
        value.overrideCooldown === true;
    if (overrideCooldown) {
        containers.forEach((container) => {
            container.overrideCooldown = true;
        });
    }

    // Notification triggers do not filter on their own: only hand over
    // containers with a pending, non-snoozed update.
    const containersToTrigger = containers.filter((container) => {
        if (!container.updateAvailable || container.isSnoozed) {
            log.info(
                `Container ${container.name} has no pending update => skipped from batch (type=${triggerType}, name=${triggerName})`,
            );
            return false;
        }
        return true;
    });
    if (containersToTrigger.length === 0) {
        res.status(400).json({
            error: 'Bad Request',
            message: 'None of the containers has a pending update',
        });
        return;
    }

    const containerNames = containersToTrigger
        .map((container) => container.name)
        .join(', ');
    try {
        await triggerToRun.triggerBatch(containersToTrigger);
        log.info(
            `Trigger executed with success (type=${triggerType}, name=${triggerName}, containers=${containerNames})`,
        );
        res.status(200).json({});
    } catch (e: unknown) {
        const message = getErrorMessage(e);
        log.warn(
            `Error when running trigger (type=${triggerType}, name=${triggerName}, containers=${containerNames}) (${message})`,
        );
        res.status(500).json({
            error: 'Trigger execution failed',
            message: `Error when running trigger (type=${triggerType}, name=${triggerName}) (${message})`,
        });
    }
}

/**
 * Watch an image.
 */
export async function watchContainer(
    req: Request,
    res: Response,
): Promise<void> {
    const id = String(req.params.id);

    const container = storeContainer.getContainer(id);
    if (container) {
        try {
            const containerReport = await watchSingleContainer(container);
            res.status(200).json(containerReport.container);
        } catch (e: unknown) {
            if (e instanceof WatcherNotFoundError) {
                res.status(500).json({
                    error: 'Provider not found',
                    message: `No provider found for container ${id} and provider ${container.watcher}`,
                });
            } else if (e instanceof ContainerNotFoundInWatcherError) {
                res.status(404).send();
            } else {
                res.status(500).json({
                    error: 'Watch failed',
                    message: `Error when watching container ${id} (${getErrorMessage(e)})`,
                });
            }
        }
    } else {
        res.sendStatus(404);
    }
}

/**
 * Snooze container updates.
 */
export function snoozeContainer(req: Request, res: Response): Response {
    const id = String(req.params.id);
    const container = storeContainer.getContainer(id);
    if (!container) {
        return res.sendStatus(404);
    }
    const { version, until } = (req.body || {}) as {
        version?: string;
        until?: number;
    };
    const targetVersion =
        version || container.result?.tag || container.result?.digest;
    if (!targetVersion) {
        return res.status(400).json({
            error: 'Bad request',
            message: 'No candidate version to snooze',
        });
    }
    try {
        const updated = storeContainer.snoozeContainer(
            id,
            targetVersion,
            until,
        );
        return res.status(200).json(updated);
    } catch (e: unknown) {
        return res.status(500).json({
            error: 'Snooze failed',
            message: getErrorMessage(e),
        });
    }
}

/**
 * Unsnooze container updates.
 */
export function unsnoozeContainer(req: Request, res: Response): Response {
    const id = String(req.params.id);
    const container = storeContainer.getContainer(id);
    if (!container) {
        return res.sendStatus(404);
    }
    try {
        const updated = storeContainer.unsnoozeContainer(id);
        return res.status(200).json(updated);
    } catch (e: unknown) {
        return res.status(500).json({
            error: 'Unsnooze failed',
            message: getErrorMessage(e),
        });
    }
}

/**
 * Init Router.
 */
export function init(): Router {
    router.use(nocache());
    router.get('/', requireRole(['admin', 'rw', 'ro'], 'read'), getContainers);
    router.post(
        '/watch',
        requireRole(['admin', 'rw'], 'write'),
        watchContainers,
    );
    router.post(
        '/triggers/:triggerType/:triggerName',
        requireRole(['admin', 'rw'], 'write'),
        runTriggerForContainers,
    );
    router.get(
        '/:id',
        requireRole(['admin', 'rw', 'ro'], 'read'),
        getContainer,
    );
    router.get(
        '/:id/history',
        requireRole(['admin', 'rw', 'ro'], 'read'),
        getContainerHistory,
    );
    router.delete(
        '/:id',
        requireRole(['admin', 'rw'], 'write'),
        deleteContainer,
    );
    router.post(
        '/:id/snooze',
        requireRole(['admin', 'rw'], 'write'),
        snoozeContainer,
    );
    router.delete(
        '/:id/snooze',
        requireRole(['admin', 'rw'], 'write'),
        unsnoozeContainer,
    );
    router.get(
        '/:id/triggers',
        requireRole(['admin', 'rw', 'ro'], 'read'),
        getContainerTriggers,
    );
    router.post(
        '/:id/triggers/:triggerType/:triggerName',
        requireRole(['admin', 'rw'], 'write'),
        runTriggerForContainer,
    );
    router.post(
        '/:id/watch',
        requireRole(['admin', 'rw'], 'write'),
        watchContainer,
    );
    return router;
}
