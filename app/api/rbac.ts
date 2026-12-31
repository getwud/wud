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

/**
 * Middleware to require one of the specified roles,
 * and if an API token is used, enforce that the required scope is granted.
 */
export function requireRole(
    allowedRoles: UserRole[],
    requiredScope?: ApiTokenScope,
) {
    return (req: Request, res: Response, next: NextFunction) => {
        const user = (req as any).user;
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
        if (user.token) {
            const tokenScopes: ApiTokenScope[] = user.token.scopes || [];
            const method = req.method ? req.method.toUpperCase() : '';
            const isSafeMethod = SAFE_METHODS.includes(method);
            const effectiveScope: ApiTokenScope =
                requiredScope || (isSafeMethod ? 'read' : 'write');

            if (effectiveScope === 'write') {
                if (!tokenScopes.includes('write')) {
                    return res.status(403).json({
                        error: 'Forbidden: API token missing write scope',
                    });
                }
            } else if (effectiveScope === 'read') {
                if (
                    !tokenScopes.includes('read') &&
                    !tokenScopes.includes('write')
                ) {
                    return res.status(403).json({
                        error: 'Forbidden: API token missing read scope',
                    });
                }
            }
        }

        return next();
    };
}
