import joi from 'joi';
import { mapComponentsToList } from '../api/component';
import { McpMode } from '../configuration';
import logger from '../log';
import { Container, parseDurationMs } from '../model/container';
import * as registry from '../registry';
import * as storeContainer from '../store/container';
import { ApiTokenScope } from '../store/token';
import { getAssociatedTriggerIds } from '../triggers/associatedTriggers';
import {
    RollbackConfig,
    resolveRollbackConfig,
} from '../triggers/providers/docker/rollback';
import Trigger from '../triggers/providers/Trigger';
import {
    PULL_BASED_TRIGGER_TYPES,
    getUpstreamRefusalReason,
} from '../triggers/providers/upstream';
import {
    ContainerNotFoundInWatcherError,
    WatcherNotFoundError,
    findWatcherByNameOrId,
    findWatcherForContainer,
    isWatchActive,
    runSyncWatch,
    startAsyncWatch,
    watchSingleContainer,
} from '../watchers/watchOperations';
import { hasMcpScope } from './auth';
import {
    buildUpdateSummary,
    formatCompactContainer,
    normalizeHistoryRows,
} from './formatters';
import { mcpLocks } from './locks';
import {
    JSON_RPC_INVALID_PARAMS,
    McpAuthenticatedUser,
    McpContext,
    McpProtocolError,
    McpToolAnnotations,
    McpToolCallResult,
    McpToolDefinition,
} from './types';

const log = logger.child({ component: 'mcp.tools' });

export const MCP_MODE_RANK: Record<McpMode, number> = {
    readonly: 1,
    manage: 2,
    full: 3,
};

const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
};

interface RegisteredMcpTool {
    definition: McpToolDefinition;
    requiredMode: McpMode;
    requiredScope: ApiTokenScope;
    schema: joi.ObjectSchema;
    handler: (
        args: Record<string, unknown>,
        context: McpContext,
    ) => Promise<McpToolCallResult> | McpToolCallResult;
}

export interface FormattedTriggerItem {
    id: string;
    type: string;
    name: string;
    configuration?: Record<string, unknown>;
    supportsBatch: boolean;
    supportsSimulation: boolean;
    isMutating: boolean;
}

function isAdminContext(context?: McpContext): boolean {
    return context?.user?.role === 'admin';
}

function toJsonTextResult(payload: unknown): McpToolCallResult {
    return {
        content: [
            {
                type: 'text',
                text: JSON.stringify(payload, null, 2),
            },
        ],
    };
}

function toErrorResult(message: string): McpToolCallResult {
    return {
        isError: true,
        content: [
            {
                type: 'text',
                text: message,
            },
        ],
    };
}

export function listFormattedWatchers(includeConfiguration = true): unknown[] {
    const list = mapComponentsToList(
        registry.getState().watcher || {},
        includeConfiguration,
    );
    if (includeConfiguration) {
        return list;
    }
    return list.map(({ id, type, name }) => ({ id, type, name }));
}

export function listFormattedRegistries(
    includeConfiguration = true,
): unknown[] {
    const list = mapComponentsToList(
        registry.getState().registry || {},
        includeConfiguration,
    );
    if (includeConfiguration) {
        return list;
    }
    return list.map(({ id, type, name }) => ({ id, type, name }));
}

export function listFormattedTriggers(
    includeConfiguration = true,
): FormattedTriggerItem[] {
    const triggers = (registry.getState().trigger || {}) as Record<
        string,
        Trigger
    >;
    return Object.keys(triggers)
        .map((key): FormattedTriggerItem => {
            const trigger = triggers[key];
            return {
                id: key,
                type: trigger.type,
                name: trigger.name,
                ...(includeConfiguration
                    ? {
                          configuration: trigger.maskConfiguration() as Record<
                              string,
                              unknown
                          >,
                      }
                    : {}),
                supportsBatch:
                    typeof trigger.supportsBatch === 'function'
                        ? trigger.supportsBatch()
                        : false,
                supportsSimulation:
                    typeof trigger.supportsSimulation === 'function'
                        ? trigger.supportsSimulation()
                        : false,
                isMutating:
                    typeof trigger.isMutating === 'function'
                        ? trigger.isMutating()
                        : false,
            };
        })
        .sort(
            (a, b) =>
                a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
        );
}

function getAssociatedTriggersForContainer(
    container: Container,
    includeConfiguration = true,
): FormattedTriggerItem[] {
    const associatedIds = getAssociatedTriggerIds(container);
    return listFormattedTriggers(includeConfiguration)
        .filter((trigger) => associatedIds.has(trigger.id))
        .map((trigger) => {
            const threshold = associatedIds.get(trigger.id);
            if (threshold === undefined) {
                return trigger;
            }
            return {
                ...trigger,
                configuration: {
                    ...(trigger.configuration || {}),
                    threshold,
                },
            };
        });
}

const emptyArgsSchema = joi.object({}).default({});

const getUpdateSummarySchema = joi
    .object({
        watcher: joi.string().trim().min(1).optional(),
        stack: joi.string().trim().min(1).optional(),
    })
    .default({});

const listContainersSchema = joi
    .object({
        updateAvailable: joi.boolean().optional(),
        watcher: joi.string().trim().min(1).optional(),
        stack: joi.string().trim().min(1).optional(),
        status: joi.string().trim().min(1).optional(),
        semverDiff: joi
            .string()
            .valid(
                'major',
                'minor',
                'patch',
                'prerelease',
                'rebuild',
                'same',
                'unknown',
            )
            .optional(),
        isSnoozed: joi.boolean().optional(),
        isCoolingDown: joi.boolean().optional(),
        hasError: joi.boolean().optional(),
        search: joi.string().trim().min(1).max(200).optional(),
        includeLabels: joi.boolean().default(false),
        limit: joi.number().integer().min(1).max(500).default(100),
        offset: joi.number().integer().min(0).default(0),
    })
    .default({});

const getContainerSchema = joi
    .object({
        id: joi.string().trim().min(1).optional(),
        watcher: joi.string().trim().min(1).optional(),
        name: joi.string().trim().min(1).optional(),
        historyLimit: joi.number().integer().min(0).max(200).default(10),
    })
    .or('id', 'name');

const getContainerHistorySchema = joi.object({
    id: joi.string().trim().min(1).required(),
    limit: joi.number().integer().min(1).max(200).default(20),
});

const runWatchSchema = joi
    .object({
        watcher: joi.string().trim().min(1).optional(),
        containerId: joi.string().trim().min(1).optional(),
        async: joi.boolean().default(false),
    })
    .nand('watcher', 'containerId')
    .default({});

const snoozeContainerSchema = joi
    .object({
        id: joi.string().trim().min(1).required(),
        duration: joi
            .string()
            .trim()
            .min(1)
            .custom((value: string, helpers: joi.CustomHelpers) => {
                const ms = parseDurationMs(value);
                if (ms === undefined || ms <= 0) {
                    return helpers.error('any.invalid');
                }
                return value;
            }, 'positive duration')
            .optional(),
        until: joi
            .number()
            .integer()
            .custom((value: number, helpers: joi.CustomHelpers) => {
                if (value <= Date.now()) {
                    return helpers.error('number.greater', {
                        limit: Date.now(),
                    });
                }
                return value;
            }, 'future timestamp')
            .optional(),
        version: joi.string().trim().min(1).optional(),
    })
    .nand('duration', 'until');

const unsnoozeContainerSchema = joi.object({
    id: joi.string().trim().min(1).required(),
});

const runContainerTriggerSchema = joi.object({
    containerId: joi.string().trim().min(1).required(),
    triggerType: joi.string().trim().min(1).required(),
    triggerName: joi.string().trim().min(1).required(),
    dryRun: joi.boolean().default(true),
    overrideCooldown: joi.boolean().default(false),
});

const runBatchTriggerSchema = joi.object({
    containerIds: joi
        .array()
        .items(joi.string().trim().min(1))
        .min(1)
        .max(100)
        .required(),
    triggerType: joi.string().trim().min(1).required(),
    triggerName: joi.string().trim().min(1).required(),
    dryRun: joi.boolean().default(true),
    overrideCooldown: joi.boolean().default(false),
});

interface TriggerContainerPreview {
    containerId: string;
    containerName: string;
    watcher: string;
    stack?: string;
    currentTag?: string;
    targetTag?: string;
    currentDigest?: string;
    targetDigest?: string;
    semverDiff?: string;
    eligible: boolean;
    blockedReason?: string;
    isSnoozed: boolean;
    isCoolingDown: boolean;
    overrideCooldown: boolean;
    rollback?: RollbackConfig;
}

function getRegisteredTrigger(triggerId: string): Trigger | undefined {
    const triggers = (registry.getState().trigger || {}) as Record<
        string,
        Trigger
    >;
    return Object.prototype.hasOwnProperty.call(triggers, triggerId)
        ? triggers[triggerId]
        : undefined;
}

function resolveTriggerRollbackPreview(
    container: Container,
    trigger: Trigger,
): RollbackConfig | undefined {
    if (trigger.type !== 'docker' && trigger.type !== 'dockercompose') {
        return undefined;
    }
    const config = trigger.configuration || {};
    return resolveRollbackConfig(container, {
        rollback: config.rollback === true,
        rollbackwindow:
            typeof config.rollbackwindow === 'number'
                ? config.rollbackwindow
                : 300_000,
        rollbackinterval:
            typeof config.rollbackinterval === 'number'
                ? config.rollbackinterval
                : 10_000,
        rollbackgrace:
            typeof config.rollbackgrace === 'number'
                ? config.rollbackgrace
                : 10_000,
    });
}

function evaluateTriggerEligibility(
    container: Container,
    trigger: Trigger,
    overrideCooldown: boolean,
): TriggerContainerPreview {
    const isSnoozed = Boolean(container.isSnoozed);
    const isCoolingDown = Boolean(container.isCoolingDown);
    const hasPendingUpdate = overrideCooldown
        ? Boolean(container.updateAvailable) || isCoolingDown
        : Boolean(container.updateAvailable);

    let blockedReason: string | undefined;
    if (isSnoozed) {
        blockedReason = container.snoozedVersion
            ? `Container "${container.name}" is snoozed for version "${container.snoozedVersion}".`
            : `Container "${container.name}" is currently snoozed.`;
    } else if (isCoolingDown && !overrideCooldown) {
        blockedReason = container.coolingDownUntil
            ? `Container "${container.name}" is in cool-down until ${new Date(container.coolingDownUntil).toISOString()}. Pass overrideCooldown: true to bypass.`
            : `Container "${container.name}" is in cool-down. Pass overrideCooldown: true to bypass.`;
    } else if (!hasPendingUpdate) {
        blockedReason = `Container "${container.name}" has no pending update available.`;
    } else if (PULL_BASED_TRIGGER_TYPES.includes(trigger.type)) {
        const upstreamRefusal = getUpstreamRefusalReason(
            container,
            trigger.type,
        );
        if (upstreamRefusal) {
            blockedReason = upstreamRefusal;
        }
    }

    const rollback = resolveTriggerRollbackPreview(container, trigger);

    return {
        containerId: container.id,
        containerName: container.name,
        watcher: container.watcher,
        stack: container.stack,
        currentTag: container.image?.tag?.value,
        targetTag: container.result?.tag,
        currentDigest: container.image?.digest?.value,
        targetDigest: container.result?.digest,
        semverDiff: container.updateKind?.semverDiff,
        eligible: blockedReason === undefined,
        blockedReason,
        isSnoozed,
        isCoolingDown,
        overrideCooldown,
        rollback,
    };
}

const MCP_TOOLS: RegisteredMcpTool[] = [
    {
        definition: {
            name: 'get_update_summary',
            description:
                'Get an aggregated summary of monitored containers, pending updates by SemVer kind, snoozed/cooling-down counts, errors, and breakdowns by watcher and stack.',
            inputSchema: {
                type: 'object',
                properties: {
                    watcher: {
                        type: 'string',
                        description: 'Optional watcher name filter.',
                    },
                    stack: {
                        type: 'string',
                        description: 'Optional Compose stack name filter.',
                    },
                },
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: getUpdateSummarySchema,
        handler: (args) => {
            const watcher = args.watcher as string | undefined;
            const stack = args.stack as string | undefined;
            const query: Record<string, string> = {};
            if (watcher) {
                query.watcher = watcher;
            }
            if (stack) {
                query.stack = stack;
            }
            const containers = storeContainer.getContainers(query);
            return toJsonTextResult(buildUpdateSummary(containers));
        },
    },
    {
        definition: {
            name: 'list_containers',
            description:
                'List monitored containers with optional filtering, search, and pagination. Omits raw labels by default to keep responses compact.',
            inputSchema: {
                type: 'object',
                properties: {
                    updateAvailable: {
                        type: 'boolean',
                        description:
                            'Filter by whether an update is available.',
                    },
                    watcher: {
                        type: 'string',
                        description: 'Filter by watcher name.',
                    },
                    stack: {
                        type: 'string',
                        description: 'Filter by Compose stack name.',
                    },
                    status: {
                        type: 'string',
                        description: 'Filter by container status.',
                    },
                    semverDiff: {
                        type: 'string',
                        enum: [
                            'major',
                            'minor',
                            'patch',
                            'prerelease',
                            'rebuild',
                            'same',
                            'unknown',
                        ],
                        description: 'Filter by updateKind.semverDiff.',
                    },
                    isSnoozed: {
                        type: 'boolean',
                        description: 'Filter by snoozed state.',
                    },
                    isCoolingDown: {
                        type: 'boolean',
                        description: 'Filter by cool-down state.',
                    },
                    hasError: {
                        type: 'boolean',
                        description:
                            'Filter by whether the container has a check error.',
                    },
                    search: {
                        type: 'string',
                        description:
                            'Case-insensitive substring match against name, displayName, image name, or stack.',
                    },
                    includeLabels: {
                        type: 'boolean',
                        default: false,
                        description: 'Include raw container labels in results.',
                    },
                    limit: {
                        type: 'integer',
                        minimum: 1,
                        maximum: 500,
                        default: 100,
                        description: 'Maximum number of containers to return.',
                    },
                    offset: {
                        type: 'integer',
                        minimum: 0,
                        default: 0,
                        description: 'Pagination offset.',
                    },
                },
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: listContainersSchema,
        handler: (args) => {
            const updateAvailable = args.updateAvailable as boolean | undefined;
            const watcher = args.watcher as string | undefined;
            const stack = args.stack as string | undefined;
            const status = args.status as string | undefined;
            const semverDiff = args.semverDiff as string | undefined;
            const isSnoozed = args.isSnoozed as boolean | undefined;
            const isCoolingDown = args.isCoolingDown as boolean | undefined;
            const hasError = args.hasError as boolean | undefined;
            const search = args.search as string | undefined;
            const includeLabels = Boolean(args.includeLabels);
            const limit = (args.limit as number) ?? 100;
            const offset = (args.offset as number) ?? 0;

            let containers = storeContainer.getContainers();
            if (watcher !== undefined) {
                containers = containers.filter((c) => c.watcher === watcher);
            }
            if (stack !== undefined) {
                containers = containers.filter((c) => c.stack === stack);
            }
            if (status !== undefined) {
                containers = containers.filter((c) => c.status === status);
            }
            if (updateAvailable !== undefined) {
                containers = containers.filter(
                    (c) => Boolean(c.updateAvailable) === updateAvailable,
                );
            }
            if (semverDiff !== undefined) {
                containers = containers.filter(
                    (c) => c.updateKind?.semverDiff === semverDiff,
                );
            }
            if (isSnoozed !== undefined) {
                containers = containers.filter(
                    (c) => Boolean(c.isSnoozed) === isSnoozed,
                );
            }
            if (isCoolingDown !== undefined) {
                containers = containers.filter(
                    (c) => Boolean(c.isCoolingDown) === isCoolingDown,
                );
            }
            if (hasError !== undefined) {
                containers = containers.filter(
                    (c) => Boolean(c.error?.message) === hasError,
                );
            }
            if (search !== undefined) {
                const needle = search.toLowerCase();
                containers = containers.filter((c) => {
                    const haystacks = [
                        c.name,
                        c.displayName,
                        c.image?.name,
                        c.stack,
                    ];
                    return haystacks.some(
                        (h) =>
                            typeof h === 'string' &&
                            h.toLowerCase().includes(needle),
                    );
                });
            }

            const total = containers.length;
            const items = containers
                .slice(offset, offset + limit)
                .map((c) => formatCompactContainer(c, { includeLabels }));

            return toJsonTextResult({
                total,
                limit,
                offset,
                containers: items,
            });
        },
    },
    {
        definition: {
            name: 'get_container',
            description:
                'Get detailed information for a single container by id or name (optionally scoped by watcher), including compareUrl, associated triggers, and recent check history.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Exact container ID.',
                    },
                    name: {
                        type: 'string',
                        description: 'Exact container name.',
                    },
                    watcher: {
                        type: 'string',
                        description:
                            'Optional watcher name to disambiguate duplicate container names.',
                    },
                    historyLimit: {
                        type: 'integer',
                        minimum: 0,
                        maximum: 200,
                        default: 10,
                        description:
                            'Number of recent history entries to include (0 to omit).',
                    },
                },
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: getContainerSchema,
        handler: (args, context) => {
            const id = args.id as string | undefined;
            const name = args.name as string | undefined;
            const watcher = args.watcher as string | undefined;
            const historyLimit = (args.historyLimit as number) ?? 10;

            let container: Container | undefined;
            if (id) {
                container = storeContainer.getContainer(id);
                if (!container) {
                    return toErrorResult(`Container not found for id "${id}".`);
                }
            } else if (name) {
                const query: Record<string, string> = { name };
                if (watcher) {
                    query.watcher = watcher;
                }
                const matches = storeContainer.getContainers(query);
                if (matches.length === 0) {
                    return toErrorResult(
                        watcher
                            ? `Container not found for name "${name}" in watcher "${watcher}".`
                            : `Container not found for name "${name}".`,
                    );
                }
                if (matches.length > 1) {
                    const candidates = matches
                        .map((m) => `${m.id} (watcher=${m.watcher})`)
                        .join(', ');
                    return toErrorResult(
                        `Multiple containers matched name "${name}". Specify "id" or "watcher". Matches: ${candidates}`,
                    );
                }
                [container] = matches;
            }

            if (!container) {
                return toErrorResult('Container not found.');
            }

            const recentHistory =
                historyLimit > 0
                    ? normalizeHistoryRows(
                          storeContainer.getContainerHistory(
                              container.id,
                              historyLimit,
                          ),
                      )
                    : [];

            return toJsonTextResult({
                ...formatCompactContainer(container, { includeLabels: true }),
                associatedTriggers: getAssociatedTriggersForContainer(
                    container,
                    isAdminContext(context),
                ),
                recentHistory,
            });
        },
    },
    {
        definition: {
            name: 'get_container_history',
            description:
                'Get the normalized check and update history for a specific container.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Container ID.',
                    },
                    limit: {
                        type: 'integer',
                        minimum: 1,
                        maximum: 200,
                        default: 20,
                        description:
                            'Maximum number of history entries to return.',
                    },
                },
                required: ['id'],
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: getContainerHistorySchema,
        handler: (args) => {
            const id = args.id as string;
            const limit = (args.limit as number) ?? 20;
            const container = storeContainer.getContainer(id);
            if (!container) {
                return toErrorResult(`Container not found for id "${id}".`);
            }
            const history = normalizeHistoryRows(
                storeContainer.getContainerHistory(id, limit),
            );
            return toJsonTextResult({
                containerId: id,
                count: history.length,
                history,
            });
        },
    },
    {
        definition: {
            name: 'list_watchers',
            description:
                'List all configured WUD watchers with secrets masked.',
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: emptyArgsSchema,
        handler: (_args, context) =>
            toJsonTextResult(listFormattedWatchers(isAdminContext(context))),
    },
    {
        definition: {
            name: 'list_triggers',
            description:
                'List all configured WUD triggers with secrets masked, including batch, simulation, and mutation capabilities.',
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: emptyArgsSchema,
        handler: (_args, context) =>
            toJsonTextResult(listFormattedTriggers(isAdminContext(context))),
    },
    {
        definition: {
            name: 'list_registries',
            description:
                'List all configured WUD container registries with secrets masked.',
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        requiredMode: 'readonly',
        requiredScope: 'read',
        schema: emptyArgsSchema,
        handler: (_args, context) =>
            toJsonTextResult(listFormattedRegistries(isAdminContext(context))),
    },
    {
        definition: {
            name: 'run_watch',
            description:
                'Trigger a fresh container update check across all watchers, a specific watcher, or a single container. Supports synchronous (default) and asynchronous execution with deduplication.',
            inputSchema: {
                type: 'object',
                properties: {
                    watcher: {
                        type: 'string',
                        description:
                            'Optional watcher ID (e.g. "docker.local", "kubernetes.prod") or shorthand watcher name. Cannot be combined with containerId.',
                    },
                    containerId: {
                        type: 'string',
                        description:
                            'Optional single container ID to check. Cannot be combined with watcher.',
                    },
                    async: {
                        type: 'boolean',
                        default: false,
                        description:
                            'Run the watch asynchronously in the background and return immediately with a jobId.',
                    },
                },
                additionalProperties: false,
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: true,
            },
        },
        requiredMode: 'manage',
        requiredScope: 'write',
        schema: runWatchSchema,
        handler: async (args, context) => {
            const watcherRef = args.watcher as string | undefined;
            const containerId = args.containerId as string | undefined;
            const isAsync = Boolean(args.async);

            if (context.audit) {
                context.audit.async = isAsync;
                if (watcherRef) {
                    context.audit.watcher = watcherRef;
                }
                if (containerId) {
                    context.audit.targetIds = [containerId];
                }
            }

            if (containerId) {
                const container = storeContainer.getContainer(containerId);
                if (!container) {
                    return toErrorResult(
                        `Container not found for id "${containerId}".`,
                    );
                }

                const lockKey = `watch:container:${containerId}`;
                if (isAsync) {
                    const watcher = findWatcherForContainer(container);
                    if (!watcher) {
                        return toErrorResult(
                            `No provider found for container "${containerId}" and provider "${container.watcher}".`,
                        );
                    }
                    if (!mcpLocks.tryAcquire([lockKey])) {
                        return toJsonTextResult({
                            status: 'started',
                            scope: 'container',
                            containerId,
                            deduplicated: true,
                        });
                    }
                    (async () => {
                        try {
                            await watchSingleContainer(container);
                        } catch (err: unknown) {
                            const message =
                                err instanceof Error
                                    ? err.message
                                    : String(err);
                            log.error(
                                `Error in background container watch (${containerId}): ${message}`,
                            );
                        } finally {
                            mcpLocks.release([lockKey]);
                        }
                    })();
                    return toJsonTextResult({
                        status: 'started',
                        scope: 'container',
                        containerId,
                        deduplicated: false,
                    });
                }

                try {
                    const lockResult = await mcpLocks.withLocks([lockKey], () =>
                        watchSingleContainer(container),
                    );
                    if (!lockResult.acquired) {
                        return toErrorResult(
                            `Watch already in progress for container "${containerId}".`,
                        );
                    }
                    return toJsonTextResult({
                        status: 'completed',
                        scope: 'container',
                        containerId,
                        changed: lockResult.value.changed,
                        container: formatCompactContainer(
                            lockResult.value.container,
                        ),
                    });
                } catch (err: unknown) {
                    if (
                        err instanceof WatcherNotFoundError ||
                        err instanceof ContainerNotFoundInWatcherError
                    ) {
                        return toErrorResult(err.message);
                    }
                    const message =
                        err instanceof Error ? err.message : String(err);
                    return toErrorResult(
                        `Error watching container "${containerId}": ${message}`,
                    );
                }
            }

            if (watcherRef) {
                const resolved = findWatcherByNameOrId(watcherRef);
                if (resolved.status !== 'found') {
                    return toErrorResult(resolved.message);
                }
                const watcherId =
                    typeof resolved.watcher.getId === 'function'
                        ? resolved.watcher.getId()
                        : resolved.id;
                const scopeKey = `watcher:${watcherId}`;
                if (context.audit) {
                    context.audit.watcher = watcherId;
                }

                if (isAsync) {
                    const result = startAsyncWatch(
                        [resolved.watcher],
                        scopeKey,
                    );
                    return toJsonTextResult({
                        status: result.status,
                        scope: 'watcher',
                        watcher: watcherId,
                        jobId: result.jobId,
                        deduplicated: result.deduplicated,
                    });
                }

                if (isWatchActive(scopeKey)) {
                    return toErrorResult(
                        `Watch already in progress for watcher "${watcherId}".`,
                    );
                }

                try {
                    const lockResult = await mcpLocks.withLocks(
                        [`watch:${scopeKey}`],
                        () => runSyncWatch([resolved.watcher], scopeKey),
                    );
                    if (!lockResult.acquired) {
                        return toErrorResult(
                            `Watch already in progress for watcher "${watcherId}".`,
                        );
                    }
                    const containers = storeContainer.getContainers({
                        watcher: resolved.watcher.name,
                    });
                    return toJsonTextResult({
                        status: 'completed',
                        scope: 'watcher',
                        watcher: watcherId,
                        summary: buildUpdateSummary(containers),
                    });
                } catch (err: unknown) {
                    const message =
                        err instanceof Error ? err.message : String(err);
                    return toErrorResult(
                        `Error watching watcher "${watcherId}": ${message}`,
                    );
                }
            }

            const watchers = Object.values(registry.getState().watcher || {});
            const scopeKey = 'all';

            if (isAsync) {
                const result = startAsyncWatch(watchers, scopeKey);
                return toJsonTextResult({
                    status: result.status,
                    scope: 'all',
                    watchersCount: watchers.length,
                    jobId: result.jobId,
                    deduplicated: result.deduplicated,
                });
            }

            if (isWatchActive(scopeKey)) {
                return toErrorResult('A global watch is already in progress.');
            }

            try {
                const lockResult = await mcpLocks.withLocks(['watch:all'], () =>
                    runSyncWatch(watchers, scopeKey),
                );
                if (!lockResult.acquired) {
                    return toErrorResult(
                        'A global watch is already in progress.',
                    );
                }
                return toJsonTextResult({
                    status: 'completed',
                    scope: 'all',
                    watchersCount: watchers.length,
                    summary: buildUpdateSummary(storeContainer.getContainers()),
                });
            } catch (err: unknown) {
                const message =
                    err instanceof Error ? err.message : String(err);
                return toErrorResult(`Error watching containers: ${message}`);
            }
        },
    },
    {
        definition: {
            name: 'snooze_container',
            description:
                'Snooze update notifications and triggers for a container until a future timestamp, for a relative duration, or until a newer version is released.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Container ID to snooze.',
                    },
                    duration: {
                        type: 'string',
                        description:
                            'Optional positive duration string (e.g. "24h", "7d", "1w"). Cannot be combined with until.',
                    },
                    until: {
                        type: 'integer',
                        description:
                            'Optional future epoch timestamp in milliseconds. Cannot be combined with duration.',
                    },
                    version: {
                        type: 'string',
                        description:
                            'Optional candidate version/tag/digest to snooze. Defaults to the container result tag or digest.',
                    },
                },
                required: ['id'],
                additionalProperties: false,
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
        },
        requiredMode: 'manage',
        requiredScope: 'write',
        schema: snoozeContainerSchema,
        handler: (args, context) => {
            const id = args.id as string;
            const duration = args.duration as string | undefined;
            const until = args.until as number | undefined;
            const version = args.version as string | undefined;

            if (context.audit) {
                context.audit.targetIds = [id];
            }

            const container = storeContainer.getContainer(id);
            if (!container) {
                return toErrorResult(`Container not found for id "${id}".`);
            }

            const targetVersion =
                version || container.result?.tag || container.result?.digest;
            if (!targetVersion) {
                return toErrorResult(
                    `No candidate version to snooze for container "${id}". Provide an explicit "version" or wait for an available update.`,
                );
            }

            let resolvedUntil: number | undefined;
            if (duration) {
                const durationMs = parseDurationMs(duration);
                if (durationMs === undefined || durationMs <= 0) {
                    return toErrorResult(
                        `Invalid snooze duration "${duration}".`,
                    );
                }
                resolvedUntil = Date.now() + durationMs;
            } else if (until !== undefined) {
                resolvedUntil = until;
            }

            const updated = storeContainer.snoozeContainer(
                id,
                targetVersion,
                resolvedUntil,
            );
            return toJsonTextResult({
                snoozed: true,
                container: formatCompactContainer(updated),
            });
        },
    },
    {
        definition: {
            name: 'unsnooze_container',
            description:
                'Clear an active snooze on a container so pending updates surface again.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Container ID to unsnooze.',
                    },
                },
                required: ['id'],
                additionalProperties: false,
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
        },
        requiredMode: 'manage',
        requiredScope: 'write',
        schema: unsnoozeContainerSchema,
        handler: (args, context) => {
            const id = args.id as string;
            if (context.audit) {
                context.audit.targetIds = [id];
            }

            const container = storeContainer.getContainer(id);
            if (!container) {
                return toErrorResult(`Container not found for id "${id}".`);
            }

            const updated = storeContainer.unsnoozeContainer(id);
            return toJsonTextResult({
                snoozed: false,
                container: formatCompactContainer(updated),
            });
        },
    },
    {
        definition: {
            name: 'run_container_trigger',
            description:
                'Preview (dryRun: true, default) or execute (dryRun: false) an associated trigger for a single container. Enforces trigger association, snooze, cool-down, upstream-tracking refusal, and concurrency locking.',
            inputSchema: {
                type: 'object',
                properties: {
                    containerId: {
                        type: 'string',
                        description: 'Target container ID.',
                    },
                    triggerType: {
                        type: 'string',
                        description:
                            'Trigger type (e.g. "docker", "dockercompose", "discord").',
                    },
                    triggerName: {
                        type: 'string',
                        description: 'Configured trigger name.',
                    },
                    dryRun: {
                        type: 'boolean',
                        default: true,
                        description:
                            'When true (default), returns an execution preview with zero side effects. Set false to execute.',
                    },
                    overrideCooldown: {
                        type: 'boolean',
                        default: false,
                        description:
                            'When true, bypasses an active update cool-down window.',
                    },
                },
                required: ['containerId', 'triggerType', 'triggerName'],
                additionalProperties: false,
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: false,
                openWorldHint: true,
            },
        },
        requiredMode: 'full',
        requiredScope: 'write',
        schema: runContainerTriggerSchema,
        handler: async (args, context) => {
            const containerId = args.containerId as string;
            const triggerType = args.triggerType as string;
            const triggerName = args.triggerName as string;
            const dryRun = args.dryRun !== false;
            const overrideCooldown = Boolean(args.overrideCooldown);
            const triggerId = `${triggerType}.${triggerName}`;

            if (context.audit) {
                context.audit.dryRun = dryRun;
                context.audit.targetIds = [containerId];
                context.audit.triggerId = triggerId;
                context.audit.overrideCooldown = overrideCooldown;
            }

            const container = storeContainer.getContainer(containerId);
            if (!container) {
                return toErrorResult(
                    `Container not found for id "${containerId}".`,
                );
            }

            const trigger = getRegisteredTrigger(triggerId);
            if (!trigger) {
                return toErrorResult(`Trigger not found: "${triggerId}".`);
            }

            const associatedTriggerIds = getAssociatedTriggerIds(container);
            if (!associatedTriggerIds.has(triggerId)) {
                return toErrorResult(
                    `Trigger "${triggerId}" is not associated with container "${containerId}".`,
                );
            }

            const isMutating =
                typeof trigger.isMutating === 'function'
                    ? trigger.isMutating()
                    : false;
            const preview = evaluateTriggerEligibility(
                container,
                trigger,
                overrideCooldown,
            );

            if (dryRun) {
                return toJsonTextResult({
                    dryRun: true,
                    executed: false,
                    triggerId,
                    triggerType,
                    triggerName,
                    isMutating,
                    canExecute: preview.eligible,
                    blockedReason: preview.blockedReason,
                    preview,
                });
            }

            if (!preview.eligible) {
                return toErrorResult(
                    `Cannot execute trigger "${triggerId}" for container "${containerId}": ${preview.blockedReason}`,
                );
            }

            const lockKey = isMutating
                ? `mutating:container:${containerId}`
                : `trigger:${triggerId}:container:${containerId}`;

            try {
                const lockResult = await mcpLocks.withLocks(
                    [lockKey],
                    async () => {
                        if (overrideCooldown) {
                            container.overrideCooldown = true;
                        }
                        await trigger.trigger(container);
                    },
                );

                if (!lockResult.acquired) {
                    return toErrorResult(
                        `Another operation is already in progress for container "${containerId}".`,
                    );
                }

                return toJsonTextResult({
                    dryRun: false,
                    executed: true,
                    triggerId,
                    triggerType,
                    triggerName,
                    isMutating,
                    canExecute: true,
                    preview,
                });
            } catch (err: unknown) {
                const message =
                    err instanceof Error ? err.message : String(err);
                return toErrorResult(
                    `Error executing trigger "${triggerId}" for container "${containerId}": ${message}`,
                );
            }
        },
    },
    {
        definition: {
            name: 'run_batch_trigger',
            description:
                'Preview (dryRun: true, default) or execute (dryRun: false) a batch-capable trigger across multiple containers in a single atomic batch.',
            inputSchema: {
                type: 'object',
                properties: {
                    containerIds: {
                        type: 'array',
                        items: { type: 'string' },
                        minItems: 1,
                        maxItems: 100,
                        description:
                            'List of target container IDs (1-100, automatically deduplicated).',
                    },
                    triggerType: {
                        type: 'string',
                        description:
                            'Batch-capable trigger type (e.g. "dockercompose", "discord").',
                    },
                    triggerName: {
                        type: 'string',
                        description: 'Configured trigger name.',
                    },
                    dryRun: {
                        type: 'boolean',
                        default: true,
                        description:
                            'When true (default), previews eligible and skipped containers with zero side effects. Set false to execute.',
                    },
                    overrideCooldown: {
                        type: 'boolean',
                        default: false,
                        description:
                            'When true, bypasses active update cool-down windows.',
                    },
                },
                required: ['containerIds', 'triggerType', 'triggerName'],
                additionalProperties: false,
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: false,
                openWorldHint: true,
            },
        },
        requiredMode: 'full',
        requiredScope: 'write',
        schema: runBatchTriggerSchema,
        handler: async (args, context) => {
            const rawIds = args.containerIds as string[];
            const containerIds = [...new Set(rawIds)];
            const triggerType = args.triggerType as string;
            const triggerName = args.triggerName as string;
            const dryRun = args.dryRun !== false;
            const overrideCooldown = Boolean(args.overrideCooldown);
            const triggerId = `${triggerType}.${triggerName}`;

            if (context.audit) {
                context.audit.dryRun = dryRun;
                context.audit.targetIds = containerIds;
                context.audit.triggerId = triggerId;
                context.audit.overrideCooldown = overrideCooldown;
            }

            const trigger = getRegisteredTrigger(triggerId);
            if (!trigger) {
                return toErrorResult(`Trigger not found: "${triggerId}".`);
            }

            if (
                typeof trigger.supportsBatch !== 'function' ||
                !trigger.supportsBatch()
            ) {
                return toErrorResult(
                    `Trigger "${triggerId}" does not support batch execution.`,
                );
            }

            const containers: Container[] = [];
            const missingIds: string[] = [];
            for (const id of containerIds) {
                const container = storeContainer.getContainer(id);
                if (container) {
                    containers.push(container);
                } else {
                    missingIds.push(id);
                }
            }
            if (missingIds.length > 0) {
                return toErrorResult(
                    `Container(s) not found: ${missingIds.join(', ')}.`,
                );
            }

            const unassociatedIds = containers
                .filter((c) => !getAssociatedTriggerIds(c).has(triggerId))
                .map((c) => c.id);
            if (unassociatedIds.length > 0) {
                return toErrorResult(
                    `Trigger "${triggerId}" is not associated with container(s): ${unassociatedIds.join(', ')}.`,
                );
            }

            const isMutating =
                typeof trigger.isMutating === 'function'
                    ? trigger.isMutating()
                    : false;

            const eligibleContainers: Container[] = [];
            const eligiblePreviews: TriggerContainerPreview[] = [];
            const skippedPreviews: TriggerContainerPreview[] = [];

            for (const container of containers) {
                const preview = evaluateTriggerEligibility(
                    container,
                    trigger,
                    overrideCooldown,
                );
                if (preview.eligible) {
                    eligibleContainers.push(container);
                    eligiblePreviews.push(preview);
                } else {
                    skippedPreviews.push(preview);
                }
            }

            if (dryRun) {
                return toJsonTextResult({
                    dryRun: true,
                    executed: false,
                    triggerId,
                    triggerType,
                    triggerName,
                    isMutating,
                    canExecute: eligibleContainers.length > 0,
                    counts: {
                        requested: containerIds.length,
                        eligible: eligiblePreviews.length,
                        skipped: skippedPreviews.length,
                    },
                    eligible: eligiblePreviews,
                    skipped: skippedPreviews,
                });
            }

            if (eligibleContainers.length === 0) {
                return toErrorResult(
                    `No eligible containers to execute trigger "${triggerId}" (${skippedPreviews.length} skipped).`,
                );
            }

            const lockKeys = eligibleContainers.map((c) =>
                isMutating
                    ? `mutating:container:${c.id}`
                    : `trigger:${triggerId}:container:${c.id}`,
            );

            try {
                const lockResult = await mcpLocks.withLocks(
                    lockKeys,
                    async () => {
                        if (overrideCooldown) {
                            eligibleContainers.forEach((c) => {
                                c.overrideCooldown = true;
                            });
                        }
                        await trigger.triggerBatch(eligibleContainers);
                    },
                );

                if (!lockResult.acquired) {
                    return toErrorResult(
                        'Another operation is already in progress for one or more target containers.',
                    );
                }

                return toJsonTextResult({
                    dryRun: false,
                    executed: true,
                    triggerId,
                    triggerType,
                    triggerName,
                    isMutating,
                    counts: {
                        requested: containerIds.length,
                        eligible: eligiblePreviews.length,
                        skipped: skippedPreviews.length,
                    },
                    eligible: eligiblePreviews,
                    skipped: skippedPreviews,
                });
            } catch (err: unknown) {
                const message =
                    err instanceof Error ? err.message : String(err);
                return toErrorResult(
                    `Error executing batch trigger "${triggerId}": ${message}`,
                );
            }
        },
    },
];

const TOOLS_BY_NAME = new Map<string, RegisteredMcpTool>(
    MCP_TOOLS.map((tool) => [tool.definition.name, tool]),
);

/**
 * List MCP tools available for the given request context, filtering by both
 * server mode AND the authenticated caller's RBAC role / API token scope.
 */
export function listToolsForContext(context: McpContext): McpToolDefinition[] {
    const activeRank = MCP_MODE_RANK[context.mode];
    return MCP_TOOLS.filter(
        (tool) =>
            MCP_MODE_RANK[tool.requiredMode] <= activeRank &&
            hasMcpScope(context.user, tool.requiredScope),
    ).map((tool) => tool.definition);
}

/**
 * List MCP tools available for the configured server mode (and optionally
 * filtered by caller scope when `user` is supplied).
 */
export function listToolsForMode(
    mode: McpMode,
    user?: McpAuthenticatedUser,
): McpToolDefinition[] {
    if (user) {
        return listToolsForContext({ mode, user });
    }
    const activeRank = MCP_MODE_RANK[mode];
    return MCP_TOOLS.filter(
        (tool) => MCP_MODE_RANK[tool.requiredMode] <= activeRank,
    ).map((tool) => tool.definition);
}

/**
 * Validate and execute an MCP tool call.
 */
export async function callTool(
    name: string,
    rawArgs: unknown,
    context: McpContext,
): Promise<McpToolCallResult> {
    const tool = TOOLS_BY_NAME.get(name);
    if (!tool) {
        throw new McpProtocolError(
            JSON_RPC_INVALID_PARAMS,
            `Unknown tool: ${name}`,
        );
    }

    if (MCP_MODE_RANK[tool.requiredMode] > MCP_MODE_RANK[context.mode]) {
        throw new McpProtocolError(
            JSON_RPC_INVALID_PARAMS,
            `Tool "${name}" is not enabled in MCP mode "${context.mode}"`,
        );
    }

    if (!hasMcpScope(context.user, tool.requiredScope)) {
        return toErrorResult(
            `Forbidden: insufficient role or API token scope for tool "${name}".`,
        );
    }

    if (
        rawArgs !== undefined &&
        (typeof rawArgs !== 'object' ||
            rawArgs === null ||
            Array.isArray(rawArgs))
    ) {
        throw new McpProtocolError(
            JSON_RPC_INVALID_PARAMS,
            'Tool arguments must be a JSON object',
        );
    }

    const { error, value } = tool.schema.validate(rawArgs ?? {}, {
        abortEarly: false,
        convert: true,
        allowUnknown: false,
    });
    if (error) {
        throw new McpProtocolError(
            JSON_RPC_INVALID_PARAMS,
            `Invalid arguments for tool "${name}": ${error.message}`,
        );
    }

    return await tool.handler(value as Record<string, unknown>, context);
}
