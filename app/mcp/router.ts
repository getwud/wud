import express, { NextFunction, Request, Response, Router } from 'express';
import nocache from '../api/nocache';
import { McpConfiguration } from '../configuration';
import logger from '../log';
import { McpRequest, requireMcpAuthentication, validateOrigin } from './auth';
import { dispatchMcpRequest } from './protocol';
import { createMcpRateLimitMiddleware } from './rateLimit';
import {
    DEFAULT_MCP_PROTOCOL_VERSION,
    JSON_RPC_INVALID_REQUEST,
    JSON_RPC_PARSE_ERROR,
    McpProtocolVersion,
    SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from './types';

const log = logger.child({ component: 'mcp' });

/**
 * Serialize JSON explicitly to bypass Express's global `json replacer`
 * which converts `undefined` values to `null`.
 */
function sendRawJson(res: Response, status: number, payload: unknown): void {
    res.status(status)
        .set('Content-Type', 'application/json')
        .send(JSON.stringify(payload));
}

function acceptsJson(acceptHeader: string | undefined): boolean {
    if (!acceptHeader || acceptHeader.trim() === '') {
        return true;
    }
    const mediaRanges = acceptHeader
        .split(',')
        .map((part) => part.split(';')[0].trim().toLowerCase());
    return mediaRanges.some(
        (range) =>
            range === 'application/json' ||
            range === '*/*' ||
            range === 'application/*',
    );
}

function parseProtocolVersionHeader(
    headerValue: string | undefined,
): { valid: true; version?: McpProtocolVersion } | { valid: false } {
    if (!headerValue || headerValue.trim() === '') {
        return { valid: true, version: undefined };
    }
    const trimmed = headerValue.trim();
    if (
        (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(trimmed)
    ) {
        return { valid: true, version: trimmed as McpProtocolVersion };
    }
    return { valid: false };
}

function handleMethodNotAllowed(_req: Request, res: Response): void {
    res.set('Allow', 'POST');
    sendRawJson(res, 405, {
        jsonrpc: '2.0',
        id: null,
        error: {
            code: JSON_RPC_INVALID_REQUEST,
            message:
                'Method Not Allowed: this stateless MCP endpoint only supports POST',
        },
    });
}

/**
 * Initialize the stateless Streamable HTTP MCP Express router.
 */
export function init(configuration: McpConfiguration): Router {
    const router = express.Router();
    const { middleware: rateLimitMiddleware } = createMcpRateLimitMiddleware(
        configuration.ratelimit,
    );

    router.use(nocache());
    router.use(validateOrigin(configuration.allowedOrigins));
    router.use(express.json());

    router.get('/', handleMethodNotAllowed);
    router.delete('/', handleMethodNotAllowed);

    router.post(
        '/',
        requireMcpAuthentication,
        rateLimitMiddleware,
        async (req: Request, res: Response): Promise<void> => {
            const startTime = Date.now();
            const mcpReq = req as McpRequest;
            const user = mcpReq.user;

            if (!acceptsJson(req.get('accept'))) {
                sendRawJson(res, 406, {
                    jsonrpc: '2.0',
                    id: null,
                    error: {
                        code: JSON_RPC_INVALID_REQUEST,
                        message:
                            'Not Acceptable: Accept header must allow application/json',
                    },
                });
                return;
            }

            const protocolHeader = parseProtocolVersionHeader(
                req.get('mcp-protocol-version'),
            );
            if (!protocolHeader.valid) {
                sendRawJson(res, 400, {
                    jsonrpc: '2.0',
                    id: null,
                    error: {
                        code: JSON_RPC_INVALID_REQUEST,
                        message: `Unsupported MCP-Protocol-Version. Supported versions: ${SUPPORTED_MCP_PROTOCOL_VERSIONS.join(', ')}`,
                    },
                });
                return;
            }

            if (!user) {
                sendRawJson(res, 401, {
                    error: 'Unauthorized',
                    message: 'Authentication required',
                });
                return;
            }

            const outcome = await dispatchMcpRequest(req.body, {
                user,
                mode: configuration.mode,
                audit: {},
            });

            const responseProtocolVersion =
                outcome.protocolVersion ??
                protocolHeader.version ??
                DEFAULT_MCP_PROTOCOL_VERSION;
            res.set('MCP-Protocol-Version', responseProtocolVersion);

            const status = outcome.response === null ? 202 : 200;
            const durationMs = Date.now() - startTime;

            log.info(
                {
                    method: outcome.method,
                    tool: outcome.toolName,
                    resource: outcome.resourceUri,
                    prompt: outcome.promptName,
                    user: user.username,
                    role: user.role,
                    tokenId: user.token?.id,
                    status,
                    isError: Boolean(outcome.isError),
                    durationMs,
                    ...(outcome.audit ?? {}),
                },
                'MCP request handled',
            );

            if (outcome.response === null) {
                res.status(202).end();
                return;
            }

            sendRawJson(res, 200, outcome.response);
        },
    );

    // Handle malformed JSON bodies cleanly as JSON-RPC Parse Error (-32700)
    router.use(
        (
            err: unknown,
            _req: Request,
            res: Response,
            next: NextFunction,
        ): void => {
            if (
                err instanceof SyntaxError &&
                'status' in err &&
                (err as { status?: number }).status === 400
            ) {
                sendRawJson(res, 400, {
                    jsonrpc: '2.0',
                    id: null,
                    error: {
                        code: JSON_RPC_PARSE_ERROR,
                        message: 'Parse error: invalid JSON payload',
                    },
                });
                return;
            }
            next(err);
        },
    );

    return router;
}
