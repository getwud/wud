import express from 'express';
import {
    listUsers,
    createUser,
    updateUser,
    deleteUser,
    deleteSessionsByUserId,
    getUserById,
    getUserByUsername,
    countAdminUsers,
    toSafeUser,
    UserRole,
} from '../store/user';
import { requireRole } from './rbac';
import { deleteTokensByUserId } from '../store/token';
import { rotateSession, SessionUser } from './auth';

const ROLE_RANK: Record<UserRole, number> = {
    ro: 1,
    rw: 2,
    admin: 3,
};

/**
 * User administration router (Admin only).
 */
export function init() {
    const router = express.Router();

    // All routes require Admin role
    router.use(requireRole(['admin']));

    // List all users
    router.get('/', requireRole(['admin'], 'read'), async (req, res) => {
        try {
            const users = await listUsers();
            res.json(users);
        } catch (e: any) {
            res.status(500).json({ error: e.message });
        }
    });

    // Create a new user
    router.post('/', requireRole(['admin'], 'write'), async (req, res) => {
        try {
            const { username, password, role } = req.body;
            if (!username || !password) {
                return res
                    .status(400)
                    .json({ error: 'Username and password are required' });
            }

            const existing = await getUserByUsername(username);
            if (existing) {
                return res
                    .status(409)
                    .json({ error: `User '${username}' already exists` });
            }

            const allowedRoles: UserRole[] = ['admin', 'rw', 'ro'];
            const userRole: UserRole = allowedRoles.includes(role)
                ? role
                : 'ro';

            const created = await createUser({
                username,
                password,
                role: userRole,
                provider: 'local',
            });

            res.status(201).json(toSafeUser(created));
        } catch (e: any) {
            res.status(500).json({ error: e.message });
        }
    });

    // Update a user (role or password)
    router.put('/:id', requireRole(['admin'], 'write'), async (req, res) => {
        try {
            const id = String(req.params.id);
            const { role, password, revokeTokens } = req.body;

            const existing = await getUserById(id);
            if (!existing) {
                return res.status(404).json({ error: 'User not found' });
            }

            if (
                password !== undefined &&
                password !== null &&
                typeof password !== 'string'
            ) {
                return res
                    .status(400)
                    .json({ error: 'password must be a string' });
            }

            const hasPasswordUpdate =
                typeof password === 'string' && password.length > 0;
            if (hasPasswordUpdate && existing.provider !== 'local') {
                return res.status(400).json({
                    error: 'Password can only be updated for local accounts',
                });
            }

            if (
                revokeTokens !== undefined &&
                typeof revokeTokens !== 'boolean'
            ) {
                return res
                    .status(400)
                    .json({ error: 'revokeTokens must be a boolean' });
            }

            // If demoting from admin, verify there is at least one other admin
            if (role && role !== 'admin' && existing.role === 'admin') {
                const adminCount = await countAdminUsers();
                if (adminCount <= 1) {
                    return res.status(400).json({
                        error: 'Cannot demote the last remaining administrator',
                    });
                }
            }

            const updateData: { role?: UserRole; password?: string } = {};
            if (role && ['admin', 'rw', 'ro'].includes(role)) {
                updateData.role = role;
            }
            if (hasPasswordUpdate) {
                updateData.password = password;
            }

            const updated = await updateUser(id, updateData);

            if (revokeTokens === true) {
                await deleteTokensByUserId(id);
            }

            const roleDemoted = Boolean(
                updateData.role &&
                ROLE_RANK[updateData.role] < ROLE_RANK[existing.role],
            );

            if (hasPasswordUpdate || roleDemoted) {
                const currentUser = (req as any).user;
                if (
                    currentUser?.id === id &&
                    !currentUser.token &&
                    req.session
                ) {
                    const sessionUser: SessionUser = {
                        id: updated.id,
                        username: updated.username,
                        role: updated.role,
                        provider: updated.provider,
                        preferences: updated.preferences,
                    };
                    let newSid: string | undefined;
                    try {
                        newSid = await rotateSession(req, sessionUser);
                    } catch (err) {
                        await deleteSessionsByUserId(id);
                        throw err;
                    }
                    await deleteSessionsByUserId(id, newSid);
                } else {
                    await deleteSessionsByUserId(id);
                }
            }

            res.json(toSafeUser(updated));
        } catch (e: any) {
            res.status(500).json({ error: e.message });
        }
    });

    // Revoke all API tokens for a user
    router.delete(
        '/:id/tokens',
        requireRole(['admin'], 'write'),
        async (req, res) => {
            try {
                const id = String(req.params.id);
                const existing = await getUserById(id);
                if (!existing) {
                    return res.status(404).json({ error: 'User not found' });
                }

                const revokedCount = await deleteTokensByUserId(id);
                res.json({
                    message: 'API tokens revoked successfully',
                    revokedCount,
                });
            } catch (e: any) {
                res.status(500).json({ error: e.message });
            }
        },
    );

    // Delete a user
    router.delete('/:id', requireRole(['admin'], 'write'), async (req, res) => {
        try {
            const id = String(req.params.id);
            const currentUser = (req as any).user;

            if (currentUser && currentUser.id === id) {
                return res
                    .status(400)
                    .json({ error: 'Cannot delete your own account' });
            }

            const existing = await getUserById(id);
            if (!existing) {
                return res.status(404).json({ error: 'User not found' });
            }

            if (existing.role === 'admin') {
                const adminCount = await countAdminUsers();
                if (adminCount <= 1) {
                    return res.status(400).json({
                        error: 'Cannot delete the last remaining administrator',
                    });
                }
            }

            await deleteUser(id);
            await deleteSessionsByUserId(id);
            res.sendStatus(204);
        } catch (e: any) {
            res.status(500).json({ error: e.message });
        }
    });

    return router;
}
