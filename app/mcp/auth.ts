import { NextFunction, Request, RequestHandler, Response } from 'express';
import passport from 'passport';
import * as apiAuth from '../api/auth';
import { ApiTokenScope } from '../store/token';
import { UserRole } from '../store/user';
import { McpAuthenticatedUser } from './types';

export interface McpRequest extends Request {
    user?: McpAuthenticatedUser;
}

const READ_ROLES: ReadonlySet<UserRole> = new Set(['admin', 'rw', 'ro']);
const WRITE_ROLES: ReadonlySet<UserRole> = new Set(['admin', 'rw']);

/**
 * Check whether an authenticated MCP user has the required RBAC role and API token scope.
 */
export function hasMcpScope(
    user: McpAuthenticatedUser | undefined,
    scope: ApiTokenScope,
): boolean {
    if (!user || !user.role) {
        return false;
    }

    if (scope === 'write') {
        if (!WRITE_ROLES.has(user.role)) {
            return false;
        }
        if (user.token) {
            const scopes = user.token.scopes || [];
            return scopes.includes('write');
        }
        return true;
    }

    if (!READ_ROLES.has(user.role)) {
        return false;
    }
    if (user.token) {
        const scopes = user.token.scopes || [];
        return scopes.includes('read') || scopes.includes('write');
    }
    return true;
}

/**
 * Express middleware validating the `Origin` header to protect against DNS rebinding and cross-origin abuse.
 * Allows missing `Origin` (CLI / desktop / server clients), same-origin requests, or explicitly allowlisted origins.
 */
export function validateOrigin(allowedOrigins: string[]): RequestHandler {
    const normalizedAllowed = allowedOrigins.map((origin) =>
        origin.trim().replace(/\/+$/, ''),
    );
    const allowAll = normalizedAllowed.includes('*');

    return (req: Request, res: Response, next: NextFunction): void => {
        const rawOrigin = req.get('origin');
        if (!rawOrigin) {
            next();
            return;
        }

        if (allowAll) {
            next();
            return;
        }

        const normalizedOrigin = rawOrigin.trim().replace(/\/+$/, '');
        const host = req.get('host');
        if (host) {
            const sameOrigin = `${req.protocol}://${host}`.replace(/\/+$/, '');
            if (normalizedOrigin.toLowerCase() === sameOrigin.toLowerCase()) {
                next();
                return;
            }
        }

        if (normalizedAllowed.includes(normalizedOrigin)) {
            next();
            return;
        }

        res.status(403)
            .set('Content-Type', 'application/json')
            .send(
                JSON.stringify({
                    error: 'Forbidden',
                    message: 'Origin not allowed',
                }),
            );
    };
}

function sendJsonError(res: Response, status: number, message: string): void {
    res.status(status)
        .set('Content-Type', 'application/json')
        .send(
            JSON.stringify({
                error: status === 401 ? 'Unauthorized' : 'Forbidden',
                message,
            }),
        );
}

/**
 * Stateless MCP authentication middleware.
 * Strictly rejects cookie-only browser sessions (`connect.sid`) by unconditionally
 * clearing `req.user` before delegating to Passport with `{ session: false }`.
 * Supports WUD API Bearer tokens (`Bearer wud_*`), OIDC Bearer tokens, and HTTP Basic auth.
 */
export function requireMcpAuthentication(
    req: Request,
    res: Response,
    next: NextFunction,
): void {
    const mcpReq = req as McpRequest;
    // Unconditionally clear any session-deserialized user to prevent cookie-only CSRF
    // and Passport strategies' `req.isAuthenticated()` short-circuit.
    mcpReq.user = undefined;

    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || authHeader.trim() === '') {
        sendJsonError(res, 401, 'Missing Authorization header');
        return;
    }

    let strategies: string | string[];

    if (authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice('Bearer '.length).trim();
        if (!token) {
            sendJsonError(res, 401, 'Empty Bearer token');
            return;
        }
        if (token.startsWith('wud_')) {
            strategies = 'bearer';
        } else {
            const oidcStrategies = apiAuth
                .getAllIds()
                .filter((id) => id.startsWith('oidc.'));
            if (oidcStrategies.length === 0) {
                sendJsonError(res, 401, 'Unauthorized');
                return;
            }
            strategies = oidcStrategies;
        }
    } else if (authHeader.startsWith('Basic ')) {
        const basicStrategies = apiAuth
            .getAllIds()
            .filter((id) => id.startsWith('basic.'));
        if (basicStrategies.length === 0) {
            sendJsonError(res, 401, 'Unauthorized');
            return;
        }
        strategies = basicStrategies;
    } else {
        sendJsonError(res, 401, 'Unsupported Authorization scheme');
        return;
    }

    const authenticate = passport.authenticate(
        strategies,
        { session: false },
        (err: unknown, user: McpAuthenticatedUser | false | null) => {
            if (err) {
                sendJsonError(res, 401, 'Authentication failed');
                return;
            }
            if (!user) {
                sendJsonError(res, 401, 'Unauthorized');
                return;
            }
            if (!hasMcpScope(user, 'read')) {
                sendJsonError(
                    res,
                    403,
                    'Forbidden: insufficient role or API token scope',
                );
                return;
            }
            mcpReq.user = user;
            next();
        },
    ) as RequestHandler;

    authenticate(req, res, next);
}
