import { McpMode } from '../configuration';
import { ApiTokenScope } from '../store/token';
import { UserRole } from '../store/user';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
    '2025-06-18',
    '2025-03-26',
] as const;

export type McpProtocolVersion =
    (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

export const DEFAULT_MCP_PROTOCOL_VERSION: McpProtocolVersion = '2025-06-18';

export const JSON_RPC_PARSE_ERROR = -32700;
export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_INTERNAL_ERROR = -32603;
export const MCP_RATE_LIMITED = -32000;
export const MCP_RESOURCE_NOT_FOUND = -32002;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
    jsonrpc: '2.0';
    id?: JsonRpcId;
    method: string;
    params?: Record<string, unknown>;
}

export interface JsonRpcError {
    code: number;
    message: string;
    data?: unknown;
}

export interface JsonRpcSuccessResponse {
    jsonrpc: '2.0';
    id: JsonRpcId;
    result: unknown;
}

export interface JsonRpcErrorResponse {
    jsonrpc: '2.0';
    id: JsonRpcId;
    error: JsonRpcError;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpAuthenticatedUser {
    id?: string;
    username: string;
    role: UserRole;
    provider?: string;
    token?: {
        id: string;
        name?: string;
        scopes: ApiTokenScope[];
    };
}

export interface McpAuditMetadata {
    dryRun?: boolean;
    targetIds?: string[];
    triggerId?: string;
    overrideCooldown?: boolean;
    watcher?: string;
    async?: boolean;
}

export interface McpContext {
    user: McpAuthenticatedUser;
    mode: McpMode;
    audit?: McpAuditMetadata;
}

export interface McpToolAnnotations {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
}

export interface McpToolDefinition {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: McpToolAnnotations;
}

export interface McpToolTextContent {
    type: 'text';
    text: string;
}

export interface McpToolCallResult {
    content: McpToolTextContent[];
    isError?: boolean;
}

export interface McpResourceDefinition {
    uri: string;
    name: string;
    description: string;
    mimeType: string;
}

export interface McpResourceTemplateDefinition {
    uriTemplate: string;
    name: string;
    description: string;
    mimeType: string;
}

export interface McpResourceContent {
    uri: string;
    mimeType: string;
    text: string;
}

export interface McpPromptArgument {
    name: string;
    description: string;
    required?: boolean;
}

export interface McpPromptDefinition {
    name: string;
    description: string;
    arguments?: McpPromptArgument[];
}

export interface McpPromptMessage {
    role: 'user' | 'assistant';
    content: McpToolTextContent;
}

export interface McpPromptResult {
    description?: string;
    messages: McpPromptMessage[];
}

export class McpProtocolError extends Error {
    public readonly code: number;
    public readonly data?: unknown;

    constructor(code: number, message: string, data?: unknown) {
        super(message);
        this.name = 'McpProtocolError';
        this.code = code;
        this.data = data;
    }
}
