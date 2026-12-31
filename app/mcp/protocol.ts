import { getVersion } from '../configuration';
import { hasMcpScope } from './auth';
import { getPrompt, listPrompts } from './prompts';
import {
    listResources,
    listResourceTemplates,
    readResource,
} from './resources';
import { callTool, listToolsForContext, MCP_MODE_RANK } from './tools';
import {
    DEFAULT_MCP_PROTOCOL_VERSION,
    JSON_RPC_INTERNAL_ERROR,
    JSON_RPC_INVALID_PARAMS,
    JSON_RPC_INVALID_REQUEST,
    JSON_RPC_METHOD_NOT_FOUND,
    JsonRpcId,
    JsonRpcResponse,
    McpAuditMetadata,
    McpContext,
    McpProtocolError,
    McpProtocolVersion,
    SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from './types';

function makeErrorResponse(
    id: JsonRpcId,
    code: number,
    message: string,
    data?: unknown,
): JsonRpcResponse {
    return {
        jsonrpc: '2.0',
        id,
        error: data !== undefined ? { code, message, data } : { code, message },
    };
}

function makeSuccessResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
    return {
        jsonrpc: '2.0',
        id,
        result,
    };
}

function negotiateProtocolVersion(requested: unknown): McpProtocolVersion {
    if (
        typeof requested === 'string' &&
        (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(
            requested,
        )
    ) {
        return requested as McpProtocolVersion;
    }
    return DEFAULT_MCP_PROTOCOL_VERSION;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildInitializeInstructions(context: McpContext): string {
    const parts: string[] = [
        'Use get_update_summary and list_containers to inspect monitored containers and available updates, and get_container / get_container_history for release notes, compare links, and error history.',
    ];

    const canWrite = hasMcpScope(context.user, 'write');
    const modeRank = MCP_MODE_RANK[context.mode];

    if (canWrite && modeRank >= MCP_MODE_RANK.manage) {
        parts.push(
            'Use run_watch to refresh update checks and snooze_container / unsnooze_container to manage snoozes.',
        );
    }

    if (canWrite && modeRank >= MCP_MODE_RANK.full) {
        parts.push(
            'Always preview trigger actions with dryRun: true (the default) using run_container_trigger or run_batch_trigger before executing with dryRun: false.',
        );
    }

    return parts.join(' ');
}

export interface DispatchOutcome {
    response: JsonRpcResponse | null;
    method?: string;
    toolName?: string;
    resourceUri?: string;
    promptName?: string;
    protocolVersion?: McpProtocolVersion;
    isError?: boolean;
    audit?: McpAuditMetadata;
}

/**
 * Dispatch a single JSON-RPC 2.0 MCP request or notification.
 * Returns `response: null` for JSON-RPC notifications (HTTP 202 Accepted with empty body).
 */
export async function dispatchMcpRequest(
    payload: unknown,
    context: McpContext,
): Promise<DispatchOutcome> {
    if (!isPlainObject(payload)) {
        return {
            response: makeErrorResponse(
                null,
                JSON_RPC_INVALID_REQUEST,
                'Invalid Request: expected a single JSON-RPC 2.0 object',
            ),
            isError: true,
        };
    }

    const hasId = Object.prototype.hasOwnProperty.call(payload, 'id');
    const rawId = payload.id;
    let id: JsonRpcId = null;
    if (hasId) {
        if (typeof rawId === 'string' || typeof rawId === 'number') {
            id = rawId;
        } else if (rawId === null) {
            id = null;
        } else {
            return {
                response: makeErrorResponse(
                    null,
                    JSON_RPC_INVALID_REQUEST,
                    'Invalid Request: "id" must be a string, number, or null',
                ),
                isError: true,
            };
        }
    }

    if (payload.jsonrpc !== '2.0') {
        return {
            response: makeErrorResponse(
                id,
                JSON_RPC_INVALID_REQUEST,
                'Invalid Request: "jsonrpc" must be "2.0"',
            ),
            isError: true,
        };
    }

    if (typeof payload.method !== 'string' || payload.method.trim() === '') {
        return {
            response: makeErrorResponse(
                id,
                JSON_RPC_INVALID_REQUEST,
                'Invalid Request: "method" must be a non-empty string',
            ),
            isError: true,
        };
    }

    const method = payload.method;
    if (payload.params !== undefined && !isPlainObject(payload.params)) {
        return {
            response: makeErrorResponse(
                id,
                JSON_RPC_INVALID_PARAMS,
                'Invalid params: expected a JSON object',
            ),
            method,
            isError: true,
        };
    }
    const params = payload.params as Record<string, unknown> | undefined;

    // Notifications (no `id` field)
    if (!hasId) {
        if (
            method === 'notifications/initialized' ||
            method === 'notifications/cancelled'
        ) {
            return { response: null, method };
        }
        return { response: null, method };
    }

    try {
        switch (method) {
            case 'initialize': {
                const negotiated = negotiateProtocolVersion(
                    params?.protocolVersion,
                );
                return {
                    method,
                    protocolVersion: negotiated,
                    response: makeSuccessResponse(id, {
                        protocolVersion: negotiated,
                        capabilities: {
                            tools: { listChanged: false },
                            resources: {
                                subscribe: false,
                                listChanged: false,
                            },
                            prompts: { listChanged: false },
                        },
                        serverInfo: {
                            name: 'wud',
                            version: getVersion(),
                        },
                        instructions: buildInitializeInstructions(context),
                    }),
                };
            }

            case 'notifications/initialized':
                return { response: null, method };

            case 'ping':
                return { method, response: makeSuccessResponse(id, {}) };

            case 'tools/list':
                return {
                    method,
                    response: makeSuccessResponse(id, {
                        tools: listToolsForContext(context),
                    }),
                };

            case 'tools/call': {
                const toolName = params?.name;
                if (typeof toolName !== 'string' || toolName.trim() === '') {
                    throw new McpProtocolError(
                        JSON_RPC_INVALID_PARAMS,
                        'Missing or invalid "name" parameter for tools/call',
                    );
                }
                const result = await callTool(
                    toolName,
                    params?.arguments,
                    context,
                );
                const audit =
                    context.audit && Object.keys(context.audit).length > 0
                        ? context.audit
                        : undefined;
                return {
                    method,
                    toolName,
                    isError: Boolean(result.isError),
                    audit,
                    response: makeSuccessResponse(id, result),
                };
            }

            case 'resources/list':
                return {
                    method,
                    response: makeSuccessResponse(id, {
                        resources: listResources(),
                    }),
                };

            case 'resources/templates/list':
                return {
                    method,
                    response: makeSuccessResponse(id, {
                        resourceTemplates: listResourceTemplates(),
                    }),
                };

            case 'resources/read': {
                const uri = params?.uri;
                if (typeof uri !== 'string' || uri.trim() === '') {
                    throw new McpProtocolError(
                        JSON_RPC_INVALID_PARAMS,
                        'Missing or invalid "uri" parameter for resources/read',
                    );
                }
                const contents = readResource(uri, context);
                return {
                    method,
                    resourceUri: uri,
                    response: makeSuccessResponse(id, { contents }),
                };
            }

            case 'prompts/list':
                return {
                    method,
                    response: makeSuccessResponse(id, {
                        prompts: listPrompts(),
                    }),
                };

            case 'prompts/get': {
                const promptName = params?.name;
                if (
                    typeof promptName !== 'string' ||
                    promptName.trim() === ''
                ) {
                    throw new McpProtocolError(
                        JSON_RPC_INVALID_PARAMS,
                        'Missing or invalid "name" parameter for prompts/get',
                    );
                }
                const rawArgs = params?.arguments;
                if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
                    throw new McpProtocolError(
                        JSON_RPC_INVALID_PARAMS,
                        'Prompt "arguments" must be a JSON object',
                    );
                }
                const promptResult = getPrompt(
                    promptName,
                    rawArgs as Record<string, unknown> | undefined,
                );
                return {
                    method,
                    promptName,
                    response: makeSuccessResponse(id, promptResult),
                };
            }

            default:
                return {
                    method,
                    isError: true,
                    response: makeErrorResponse(
                        id,
                        JSON_RPC_METHOD_NOT_FOUND,
                        `Method not found: ${method}`,
                    ),
                };
        }
    } catch (err: unknown) {
        if (err instanceof McpProtocolError) {
            return {
                method,
                isError: true,
                response: makeErrorResponse(
                    id,
                    err.code,
                    err.message,
                    err.data,
                ),
            };
        }
        const message = err instanceof Error ? err.message : String(err);
        return {
            method,
            isError: true,
            response: makeErrorResponse(id, JSON_RPC_INTERNAL_ERROR, message),
        };
    }
}
