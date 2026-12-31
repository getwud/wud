import express from 'express';
import joi from 'joi';
import {
    getUserById,
    updateUser,
    verifyPassword,
    deleteSessionsByUserId,
    toSafeUser,
    UserPreferences,
} from '../store/user';
import {
    createToken,
    listTokensForUser,
    deleteToken,
    deleteTokensByUserId,
    ApiTokenScope,
} from '../store/token';
import { requireRole } from './rbac';
import { rotateSession, SessionUser } from './auth';

const VALID_TOKEN_SCOPES: readonly ApiTokenScope[] = ['read', 'write'];

const preferencesSchema = joi
    .object({
        theme: joi.string().valid('light', 'dark', 'system'),
        itemsPerPage: joi.number().integer().valid(10, 25, 50, 100, -1),
    })
    .min(1)
    .unknown(false);

/**
 * Profile & Token management router for authenticated users.
 */
export function init() {
    const router = express.Router();

    // Available to all authenticated roles
    router.use(requireRole(['admin', 'rw', 'ro']));

    // Get current profile
    router.get(
        '/',
        requireRole(['admin', 'rw', 'ro'], 'read'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                const fullUser = await getUserById(user.id);
                if (!fullUser) {
                    return res.status(404).json({ error: 'User not found' });
                }
                res.json(toSafeUser(fullUser));
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // Update preferences (e.g. theme, itemsPerPage)
    router.put(
        '/preferences',
        requireRole(['admin', 'rw', 'ro'], 'write'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                const rawPreferences =
                    req.body &&
                    typeof req.body === 'object' &&
                    'preferences' in req.body &&
                    req.body.preferences &&
                    typeof req.body.preferences === 'object' &&
                    !Array.isArray(req.body.preferences)
                        ? req.body.preferences
                        : req.body;

                const { error, value } =
                    preferencesSchema.validate(rawPreferences);
                if (error) {
                    return res.status(400).json({ error: error.message });
                }

                const existingUser = await getUserById(user.id);
                if (!existingUser) {
                    return res.status(404).json({ error: 'User not found' });
                }

                const mergedPreferences: UserPreferences = {
                    ...(existingUser.preferences ?? {}),
                    ...value,
                };

                const updated = await updateUser(user.id, {
                    preferences: mergedPreferences,
                });
                // Update session user preferences if present
                if ((req as any).user) {
                    (req as any).user.preferences = updated.preferences;
                }
                res.json(toSafeUser(updated));
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // Change password (local provider only)
    router.put(
        '/password',
        requireRole(['admin', 'rw', 'ro'], 'write'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                const { currentPassword, newPassword, revokeTokens } = req.body;

                if (
                    typeof currentPassword !== 'string' ||
                    typeof newPassword !== 'string' ||
                    !currentPassword ||
                    !newPassword
                ) {
                    return res.status(400).json({
                        error: 'Current password and new password are required',
                    });
                }

                if (
                    revokeTokens !== undefined &&
                    typeof revokeTokens !== 'boolean'
                ) {
                    return res.status(400).json({
                        error: 'revokeTokens must be a boolean',
                    });
                }

                const fullUser = await getUserById(user.id);
                if (
                    !fullUser ||
                    fullUser.provider !== 'local' ||
                    !fullUser.passwordHash
                ) {
                    return res.status(400).json({
                        error: 'Password can only be updated for local accounts',
                    });
                }

                const valid = await verifyPassword(
                    currentPassword,
                    fullUser.passwordHash,
                );
                if (!valid) {
                    return res
                        .status(400)
                        .json({ error: 'Current password is incorrect' });
                }

                await updateUser(user.id, { password: newPassword });

                if (revokeTokens === true) {
                    await deleteTokensByUserId(user.id);
                }

                const sessionUser: SessionUser = {
                    id: fullUser.id,
                    username: fullUser.username,
                    role: fullUser.role,
                    provider: fullUser.provider,
                    preferences: fullUser.preferences,
                };
                let newSid: string | undefined;
                try {
                    newSid = await rotateSession(req, sessionUser);
                } catch (err) {
                    await deleteSessionsByUserId(user.id);
                    throw err;
                }
                await deleteSessionsByUserId(user.id, newSid);

                res.json({ message: 'Password updated successfully' });
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // Revoke other active sessions (or all sessions if authenticated via API token)
    router.post(
        '/sessions/revoke',
        requireRole(['admin', 'rw', 'ro'], 'write'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                if (!user.token && req.session) {
                    const fullUser = await getUserById(user.id);
                    const sessionUser: SessionUser = {
                        id: fullUser?.id ?? user.id,
                        username: fullUser?.username ?? user.username,
                        role: fullUser?.role ?? user.role,
                        provider: fullUser?.provider ?? user.provider,
                        preferences: fullUser?.preferences ?? user.preferences,
                    };
                    let newSid: string | undefined;
                    try {
                        newSid = await rotateSession(req, sessionUser);
                    } catch (err) {
                        await deleteSessionsByUserId(user.id);
                        throw err;
                    }
                    const revokedCount = await deleteSessionsByUserId(
                        user.id,
                        newSid,
                    );
                    return res.json({
                        message: 'Other sessions revoked successfully',
                        revokedCount,
                    });
                }

                const revokedCount = await deleteSessionsByUserId(user.id);
                res.json({
                    message: 'All sessions revoked successfully',
                    revokedCount,
                });
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // List user API tokens
    router.get(
        '/tokens',
        requireRole(['admin', 'rw', 'ro'], 'read'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                const tokens = await listTokensForUser(user.id);
                res.json(tokens);
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // Create a new API token
    router.post(
        '/tokens',
        requireRole(['admin', 'rw', 'ro'], 'write'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                const { name, scopes, expiresAt } = req.body;

                if (!name) {
                    return res
                        .status(400)
                        .json({ error: 'Token name is required' });
                }

                let tokenScopes: ApiTokenScope[];
                if (scopes === undefined) {
                    tokenScopes = ['read'];
                } else if (
                    !Array.isArray(scopes) ||
                    scopes.length === 0 ||
                    !scopes.every(
                        (scope): scope is ApiTokenScope =>
                            typeof scope === 'string' &&
                            (VALID_TOKEN_SCOPES as readonly string[]).includes(
                                scope,
                            ),
                    )
                ) {
                    return res.status(400).json({
                        error: "Token scopes must be a non-empty array containing only 'read' or 'write'",
                    });
                } else {
                    tokenScopes = Array.from(new Set(scopes));
                }

                // Scope restriction: Read-Only users cannot create write tokens
                if (user.role === 'ro' && tokenScopes.includes('write')) {
                    return res.status(403).json({
                        error: 'Read-only users cannot create API tokens with write permissions',
                    });
                }

                // Scope restriction: API tokens cannot create tokens with scopes they do not hold
                if (user.token) {
                    const callerScopes: ApiTokenScope[] =
                        user.token.scopes || [];
                    const callerHasWrite = callerScopes.includes('write');
                    if (tokenScopes.includes('write') && !callerHasWrite) {
                        return res.status(403).json({
                            error: 'API token missing write scope cannot mint tokens with write scope',
                        });
                    }
                }

                let parsedExpiresAt: Date | null = null;
                if (
                    expiresAt !== undefined &&
                    expiresAt !== null &&
                    expiresAt !== ''
                ) {
                    if (
                        typeof expiresAt !== 'string' &&
                        typeof expiresAt !== 'number'
                    ) {
                        return res.status(400).json({
                            error: 'Invalid expiresAt date',
                        });
                    }
                    const candidate = new Date(expiresAt);
                    if (Number.isNaN(candidate.getTime())) {
                        return res.status(400).json({
                            error: 'Invalid expiresAt date',
                        });
                    }
                    parsedExpiresAt = candidate;
                }

                const result = await createToken({
                    userId: user.id,
                    name,
                    scopes: tokenScopes,
                    expiresAt: parsedExpiresAt,
                });

                res.status(201).json(result);
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // Revoke an API token
    router.delete(
        '/tokens/:id',
        requireRole(['admin', 'rw', 'ro'], 'write'),
        async (req, res) => {
            try {
                const user = (req as any).user;
                const id = String(req.params.id);
                await deleteToken(id, user.id);
                res.sendStatus(204);
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    return router;
}
