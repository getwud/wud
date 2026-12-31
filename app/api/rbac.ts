import { Request, Response, NextFunction } from 'express';
import { UserRole } from '../store/user';
import { ApiTokenScope } from '../store/token';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Return true when the request is authenticated as an admin user.
 */
export function isAdminRequest(req: Request): boolean {
    const user = (req as { user?: { role?: UserRole } }).user;
    return user?.role === 'admin';
}

interface AuthenticatedRequest extends Request {
    user?: {
        role?: UserRole;
        token?: {
            scopes?: unknown;
        };
    };
}

/**
 * Verify that an API token attached to the request satisfies the required scope.
 * Returns an error message when forbidden, or null when allowed (including non-token requests).
 */
function checkApiTokenScope(
    req: AuthenticatedRequest,
    requiredScope?: ApiTokenScope,
): string | null {
    const token = req.user?.token;
    if (!token) {
        return null;
    }

    const tokenScopes = Array.isArray(token.scopes) ? token.scopes : [];
    const method = req.method ? req.method.toUpperCase() : '';
    const isSafeMethod = SAFE_METHODS.includes(method);
    const effectiveScope: ApiTokenScope =
        requiredScope || (isSafeMethod ? 'read' : 'write');

    if (effectiveScope === 'write') {
        if (!tokenScopes.includes('write')) {
            return 'Forbidden: API token missing write scope';
        }
    } else if (effectiveScope === 'read') {
        if (!tokenScopes.includes('read') && !tokenScopes.includes('write')) {
            return 'Forbidden: API token missing read scope';
        }
    }

    return null;
}

/**
 * Middleware to enforce API token scopes when a request is authenticated via an API token.
 * Requests authenticated via session / basic / OIDC pass through unchanged.
 */
export function requireTokenScope(requiredScope?: ApiTokenScope) {
    return (req: Request, res: Response, next: NextFunction) => {
        const scopeError = checkApiTokenScope(
            req as AuthenticatedRequest,
            requiredScope,
        );
        if (scopeError) {
            return res.status(403).json({ error: scopeError });
        }

        return next();
    };
}
/**
 * Middleware to require one of the specified roles,
 * and if an API token is used, enforce that the required scope is granted.
 */
export function requireRole(
    allowedRoles: UserRole[],
    requiredScope?: ApiTokenScope,
) {
    return (req: Request, res: Response, next: NextFunction) => {
        const authReq = req as AuthenticatedRequest;
        const user = authReq.user;
        if (!user || !user.role) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        // 1. Check user role against allowed roles
        if (!allowedRoles.includes(user.role)) {
            return res.status(403).json({
                error: `Forbidden: role '${user.role}' has insufficient permissions`,
            });
        }

        // 2. If request authenticated via an API token, verify scope
        const scopeError = checkApiTokenScope(authReq, requiredScope);
        if (scopeError) {
            return res.status(403).json({ error: scopeError });
        }

        return next();
    };
}
