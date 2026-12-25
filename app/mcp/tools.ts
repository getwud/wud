import joi from 'joi';
import { byString, byValues } from 'sort-es';
import { mapComponentsToList } from '../api/component';
import { McpMode } from '../configuration';
import { Container } from '../model/container';
import * as registry from '../registry';
import * as storeContainer from '../store/container';
import { ApiTokenScope } from '../store/token';
import { getAssociatedTriggerIds } from '../triggers/associatedTriggers';
import Trigger from '../triggers/providers/Trigger';
import { hasMcpScope } from './auth';
import {
    buildUpdateSummary,
    formatCompactContainer,
    normalizeHistoryRows,
} from './formatters';
import {
    JSON_RPC_INVALID_PARAMS,
    McpContext,
    McpProtocolError,
    McpToolAnnotations,
    McpToolCallResult,
    McpToolDefinition,
} from './types';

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
    configuration: Record<string, unknown>;
    supportsBatch: boolean;
    supportsSimulation: boolean;
    isMutating: boolean;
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

export function listFormattedWatchers(): unknown[] {
    return mapComponentsToList(registry.getState().watcher || {});
}

export function listFormattedRegistries(): unknown[] {
    return mapComponentsToList(registry.getState().registry || {});
}

export function listFormattedTriggers(): FormattedTriggerItem[] {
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
                configuration: trigger.maskConfiguration() as Record<
                    string,
                    unknown
                >,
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
            byValues([
                [(x: FormattedTriggerItem) => x.type, byString()],
                [(x: FormattedTriggerItem) => x.name, byString()],
            ]),
        );
}

function getAssociatedTriggersForContainer(
    container: Container,
): FormattedTriggerItem[] {
    const associatedIds = getAssociatedTriggerIds(container);
    return listFormattedTriggers()
        .filter((trigger) => associatedIds.has(trigger.id))
        .map((trigger) => {
            const threshold = associatedIds.get(trigger.id);
            if (threshold === undefined) {
                return trigger;
            }
            return {
                ...trigger,
                configuration: {
                    ...trigger.configuration,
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
        handler: (args) => {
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
                associatedTriggers:
                    getAssociatedTriggersForContainer(container),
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
        handler: () => toJsonTextResult(listFormattedWatchers()),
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
        handler: () => toJsonTextResult(listFormattedTriggers()),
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
        handler: () => toJsonTextResult(listFormattedRegistries()),
    },
];

const TOOLS_BY_NAME = new Map<string, RegisteredMcpTool>(
    MCP_TOOLS.map((tool) => [tool.definition.name, tool]),
);

/**
 * List MCP tools available for the configured server mode.
 */
export function listToolsForMode(mode: McpMode): McpToolDefinition[] {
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
