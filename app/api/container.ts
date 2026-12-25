// @ts-nocheck
import express from 'express';
import nocache from './nocache';
import * as storeContainer from '../store/container';
import * as registry from '../registry';
import * as event from '../event';
import { getServerConfiguration } from '../configuration';
import { mapComponentsToList } from './component';
import { getAssociatedTriggerIds } from '../triggers/associatedTriggers';
import { requireRole } from './rbac';
import logger from '../log';
import joi from 'joi';
import { Container } from '../model/container';
const log = logger.child({ component: 'container' });

const router = express.Router();

const serverConfiguration = getServerConfiguration();

/**
 * Return registered watchers.
 * @returns {{id: string}[]}
 */
function getWatchers() {
    return registry.getState().watcher;
}

/**
 * Return registered triggers.
 * @returns {{id: string}[]}
 */
function getTriggers() {
    return registry.getState().trigger;
}

/**
 * Get containers from store.
 * @param query
 * @returns {*}
 */
export function getContainersFromStore(query) {
    return storeContainer.getContainers(query);
}

/**
 * Get all (filtered) containers.
 * @param req
 * @param res
 */
export function getContainers(req, res) {
    const { query } = req;
    res.status(200).json(getContainersFromStore(query));
}

/**
 * Get a container by id.
 * @param req
 * @param res
 */
export function getContainer(req, res) {
    const { id } = req.params;
    const container = storeContainer.getContainer(id);
    if (container) {
        res.status(200).json(container);
    } else {
        res.sendStatus(404);
    }
}

/**
 * Get container results history by id.
 * @param req
 * @param res
 */
export function getContainerHistory(req, res) {
    const { id } = req.params;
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
 * @param req
 * @param res
 */
export function deleteContainer(req, res) {
    if (!serverConfiguration.feature.delete) {
        res.sendStatus(403);
    } else {
        const { id } = req.params;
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
 * @param req
 * @param res
 * @returns {Promise<void>}
 */
let currentWatchJobId = null;

export async function watchContainers(req, res) {
    const isAsync = req.query.async === 'true';

    try {
        if (!isAsync) {
            await Promise.all(
                Object.values(getWatchers()).map((watcher) => watcher.watch()),
            );
            return getContainers(req, res);
        }

        if (currentWatchJobId) {
            return res
                .status(202)
                .json({ status: 'started', jobId: currentWatchJobId });
        }

        currentWatchJobId = require('crypto').randomUUID();
        const jobId = currentWatchJobId;

        res.status(202).json({ status: 'started', jobId });

        // Run async
        (async () => {
            try {
                await Promise.all(
                    Object.values(getWatchers()).map((watcher) =>
                        watcher.watch(),
                    ),
                );
            } catch (err) {
                log.error(`Error in background watch: ${err.message}`);
            } finally {
                if (currentWatchJobId === jobId) {
                    currentWatchJobId = null;
                }
            }
        })();
    } catch (e) {
        res.status(500).json({
            error: `Error when watching images (${e.message})`,
            message: e.message,
        });
    }
}

export async function getContainerTriggers(req, res) {
    const { id } = req.params;

    const container = storeContainer.getContainer(id);
    if (container) {
        const associatedTriggerIds = getAssociatedTriggerIds(container);
        const associatedTriggers = mapComponentsToList(getTriggers())
            .filter((trigger) => associatedTriggerIds.has(trigger.id))
            .map((trigger) => {
                const threshold = associatedTriggerIds.get(trigger.id);
                if (threshold === undefined) {
                    return trigger;
                }
                return {
                    ...trigger,
                    configuration: { ...trigger.configuration, threshold },
                };
            });
        res.status(200).json(associatedTriggers);
    } else {
        res.sendStatus(404);
    }
}

/**
 * Run trigger for a specific container.
 * @param {*} req
 * @param {*} res
 */
export async function runTriggerForContainer(req, res) {
    const { id, triggerType, triggerName } = req.params;
    const overrideCooldown =
        req.query?.overrideCooldown === 'true' ||
        req.query?.overrideCooldown === true ||
        req.body?.overrideCooldown === true ||
        req.body?.overrideCooldown === 'true';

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
            } catch (e) {
                log.warn(
                    `Error when running trigger (type=${triggerType}, name=${triggerName}) (${e.message})`,
                );
                res.status(500).json({
                    error: 'Trigger execution failed',
                    message: `Error when running trigger (type=${triggerType}, name=${triggerName}) (${e.message})`,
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

const runTriggerForContainersSchema = joi
    .object({
        containers: joi.array().items(joi.string().min(1)).min(1).required(),
        overrideCooldown: joi.boolean().truthy('true').falsy('false'),
    })
    .options({ stripUnknown: true, convert: true });

/**
 * Run a trigger once for a batch of containers.
 * Batch-capable triggers (e.g. dockercompose) receive all containers in a
 * single call so a compose stack is rewritten and recreated only once.
 * @param {*} req
 * @param {*} res
 */
export async function runTriggerForContainers(req, res) {
    const { triggerType, triggerName } = req.params;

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
        req.query?.overrideCooldown === true ||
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
    } catch (e) {
        log.warn(
            `Error when running trigger (type=${triggerType}, name=${triggerName}, containers=${containerNames}) (${e.message})`,
        );
        res.status(500).json({
            error: 'Trigger execution failed',
            message: `Error when running trigger (type=${triggerType}, name=${triggerName}) (${e.message})`,
        });
    }
}

/**
 * Watch an image.
 * @param req
 * @param res
 * @returns {Promise<void>}
 */
export async function watchContainer(req, res) {
    const { id } = req.params;

    const container = storeContainer.getContainer(id);
    if (container) {
        const watchers = getWatchers();
        const watcher =
            watchers[`docker.${container.watcher}`] ||
            Object.values(watchers).find((w) => w.name === container.watcher);
        if (!watcher) {
            res.status(500).json({
                error: 'Provider not found',
                message: `No provider found for container ${id} and provider ${container.watcher}`,
            });
        } else {
            try {
                // Ensure container is still in store
                // (for cases where it has been removed before running an new watchAll)
                const containers = await watcher.getContainers();
                const containerFound = containers.find(
                    (containerInList) => containerInList.id === container.id,
                );

                if (!containerFound) {
                    res.status(404).send();
                } else {
                    // Run watchContainer from the Provider
                    const containerReport =
                        await watcher.watchContainer(containerFound);
                    if (containerReport) {
                        event.emitContainerReports([containerReport]);
                    }
                    res.status(200).json(containerReport.container);
                }
            } catch (e) {
                res.status(500).json({
                    error: 'Watch failed',
                    message: `Error when watching container ${id} (${e.message})`,
                });
            }
        }
    } else {
        res.sendStatus(404);
    }
}

/**
 * Snooze container updates.
 * @param req
 * @param res
 */
export function snoozeContainer(req, res) {
    const { id } = req.params;
    const container = storeContainer.getContainer(id);
    if (!container) {
        return res.sendStatus(404);
    }
    const { version, until } = req.body || {};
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
    } catch (e) {
        return res.status(500).json({
            error: 'Snooze failed',
            message: e.message,
        });
    }
}

/**
 * Unsnooze container updates.
 * @param req
 * @param res
 */
export function unsnoozeContainer(req, res) {
    const { id } = req.params;
    const container = storeContainer.getContainer(id);
    if (!container) {
        return res.sendStatus(404);
    }
    try {
        const updated = storeContainer.unsnoozeContainer(id);
        return res.status(200).json(updated);
    } catch (e) {
        return res.status(500).json({
            error: 'Unsnooze failed',
            message: e.message,
        });
    }
}

/**
 * Init Router.
 * @returns {*}
 */
export function init() {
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
