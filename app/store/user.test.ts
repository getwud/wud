import { initDatabase, closeDatabase, getDb } from './db';
import { sessions } from './db/schema';
import { eq } from 'drizzle-orm';
import {
    createUser,
    getUserById,
    getUserByUsername,
    getUserByOidcIdentity,
    listUsers,
    updateUser,
    deleteUser,
    deleteSessionsByUserId,
    countUsers,
    countAdminUsers,
    countLocalUsers,
    hashPassword,
    verifyPassword,
    toSafeUser,
} from './user';

describe('User Store', () => {
    beforeAll(() => {
        initDatabase(':memory:');
    });

    afterAll(() => {
        closeDatabase();
    });

    test('should hash and verify passwords with bcrypt', async () => {
        const hash = await hashPassword('mySecretPassword');
        expect(hash).toMatch(/^\$2[aby]\$/);
        const isValid = await verifyPassword('mySecretPassword', hash);
        expect(isValid).toBe(true);

        const isInvalid = await verifyPassword('wrongPassword', hash);
        expect(isInvalid).toBe(false);
    });

    test('should verify empty or invalid password safely', async () => {
        expect(await verifyPassword('', '')).toBe(false);
        expect(await verifyPassword('pass', '')).toBe(false);
    });

    test('should create and retrieve a user by username and id', async () => {
        const user = await createUser({
            username: 'alice',
            password: 'alicepassword',
            role: 'admin',
            provider: 'local',
            preferences: { theme: 'dark' },
        });

        expect(user).toBeDefined();
        expect(user.id).toBeDefined();
        expect(user.username).toBe('alice');
        expect(user.role).toBe('admin');
        expect(user.provider).toBe('local');
        expect(user.preferences).toEqual({ theme: 'dark' });

        const retrievedById = await getUserById(user.id);
        expect(retrievedById).toBeDefined();
        expect(retrievedById?.username).toBe('alice');

        const retrievedByName = await getUserByUsername('alice');
        expect(retrievedByName).toBeDefined();
        expect(retrievedByName?.id).toBe(user.id);
    });

    test('should return undefined when user is not found', async () => {
        expect(await getUserById('non-existent')).toBeUndefined();
        expect(await getUserByUsername('non-existent')).toBeUndefined();
    });

    test('should list all users without exposing password hashes', async () => {
        await createUser({
            username: 'bob',
            password: 'bobpassword',
            role: 'rw',
        });

        const users = await listUsers();
        expect(users.length).toBeGreaterThanOrEqual(2);
        const alice = users.find((u) => u.username === 'alice');
        expect(alice).toBeDefined();
        expect((alice as any).passwordHash).toBeUndefined();
    });

    test('should persist the system theme preference', async () => {
        const user = await getUserByUsername('bob');
        expect(user).toBeDefined();

        const updated = await updateUser(user!.id, {
            preferences: { theme: 'system' },
        });
        expect(updated.preferences).toEqual({ theme: 'system' });

        const reloaded = await getUserByUsername('bob');
        expect(reloaded!.preferences).toEqual({ theme: 'system' });
    });

    test('should update a user', async () => {
        const user = await getUserByUsername('bob');
        expect(user).toBeDefined();

        const updated = await updateUser(user!.id, {
            role: 'admin',
            preferences: { theme: 'light' },
            password: 'newPassword123',
        });

        expect(updated.role).toBe('admin');
        expect(updated.preferences).toEqual({ theme: 'light' });

        const verified = await verifyPassword(
            'newPassword123',
            updated.passwordHash!,
        );
        expect(verified).toBe(true);
    });

    test('should count users and admin users', async () => {
        const total = await countUsers();
        const admins = await countAdminUsers();
        expect(total).toBeGreaterThanOrEqual(2);
        expect(admins).toBeGreaterThanOrEqual(2);
    });

    test('should count local users correctly', async () => {
        const initialLocal = await countLocalUsers();
        const oidcUser = await createUser({
            username: 'oidc-user',
            provider: 'oidc',
            role: 'ro',
        });
        // countLocalUsers should not increase when adding an OIDC user
        expect(await countLocalUsers()).toBe(initialLocal);

        const localUser = await createUser({
            username: 'another-local-user',
            provider: 'local',
            password: 'password',
            role: 'ro',
        });
        expect(await countLocalUsers()).toBe(initialLocal + 1);

        await deleteUser(localUser.id);
        await deleteUser(oidcUser.id);
        expect(await countLocalUsers()).toBe(initialLocal);
    });

    test('should delete a user and purge their active sessions', async () => {
        const user = await createUser({
            username: 'charlie',
            password: 'charliepassword',
            role: 'ro',
        });

        // Seed active sessions in database
        const db = getDb();
        db.insert(sessions)
            .values({
                sid: 'sess-charlie',
                content: {
                    passport: {
                        user: JSON.stringify({
                            id: user.id,
                            username: 'charlie',
                        }),
                    },
                },
                updatedAt: new Date(),
            })
            .run();

        db.insert(sessions)
            .values({
                sid: 'sess-other',
                content: {
                    passport: {
                        user: JSON.stringify({
                            id: 'other-user',
                            username: 'other',
                        }),
                    },
                },
                updatedAt: new Date(),
            })
            .run();

        expect(await getUserByUsername('charlie')).toBeDefined();
        await deleteUser(user.id);
        expect(await getUserByUsername('charlie')).toBeUndefined();

        // Charlie's session should be deleted, other session should remain
        const charlieSession = db
            .select()
            .from(sessions)
            .where(eq(sessions.sid, 'sess-charlie'))
            .get();
        const otherSession = db
            .select()
            .from(sessions)
            .where(eq(sessions.sid, 'sess-other'))
            .get();

        expect(charlieSession).toBeUndefined();
        expect(otherSession).toBeDefined();
    });

    test('deleteSessionsByUserId should safely handle malformed session contents', async () => {
        const db = getDb();
        db.insert(sessions)
            .values({
                sid: 'sess-corrupt',
                content: 'not-valid-json' as unknown as Record<string, unknown>,
                updatedAt: new Date(),
            })
            .run();

        await expect(deleteSessionsByUserId('any-id')).resolves.not.toThrow();

        const corruptSession = db
            .select()
            .from(sessions)
            .where(eq(sessions.sid, 'sess-corrupt'))
            .get();
        expect(corruptSession).toBeDefined();
    });

    test('should create, retrieve, and update OIDC identity and strip internal fields in listUsers/toSafeUser', async () => {
        const oidcUser = await createUser({
            username: 'oidc-bound@example.com',
            role: 'rw',
            provider: 'oidc',
            oidcIssuer: 'https://idp.example.com',
            oidcSubject: 'sub-123',
        });

        expect(oidcUser.oidcIssuer).toBe('https://idp.example.com');
        expect(oidcUser.oidcSubject).toBe('sub-123');

        const byIdentity = await getUserByOidcIdentity(
            'https://idp.example.com',
            'sub-123',
        );
        expect(byIdentity?.id).toBe(oidcUser.id);
        expect(
            await getUserByOidcIdentity('https://idp.example.com', 'other-sub'),
        ).toBeUndefined();

        const safe = toSafeUser(oidcUser);
        expect((safe as Record<string, unknown>).passwordHash).toBeUndefined();
        expect((safe as Record<string, unknown>).oidcIssuer).toBeUndefined();
        expect((safe as Record<string, unknown>).oidcSubject).toBeUndefined();

        const allUsers = await listUsers();
        const listedOidc = allUsers.find((u) => u.id === oidcUser.id);
        expect(listedOidc).toBeDefined();
        expect(
            (listedOidc as Record<string, unknown>).oidcIssuer,
        ).toBeUndefined();
        expect(
            (listedOidc as Record<string, unknown>).oidcSubject,
        ).toBeUndefined();

        // Duplicate (oidcIssuer, oidcSubject) must fail unique constraint
        await expect(
            createUser({
                username: 'oidc-duplicate-sub@example.com',
                role: 'ro',
                provider: 'oidc',
                oidcIssuer: 'https://idp.example.com',
                oidcSubject: 'sub-123',
            }),
        ).rejects.toMatchObject({
            cause: expect.objectContaining({
                message: expect.stringMatching(/UNIQUE constraint failed/),
            }),
        });

        // Updating legacy unbound OIDC user binds identity
        const legacyUser = await createUser({
            username: 'legacy-oidc@example.com',
            role: 'ro',
            provider: 'oidc',
        });
        expect(legacyUser.oidcIssuer).toBeNull();
        expect(legacyUser.oidcSubject).toBeNull();

        const boundLegacy = await updateUser(legacyUser.id, {
            oidcIssuer: 'https://idp.example.com',
            oidcSubject: 'sub-legacy',
        });
        expect(boundLegacy.oidcIssuer).toBe('https://idp.example.com');
        expect(boundLegacy.oidcSubject).toBe('sub-legacy');

        await deleteUser(oidcUser.id);
        await deleteUser(legacyUser.id);
    });

    test('deleteSessionsByUserId should preserve exceptSid and return deleted count', async () => {
        const user = await createUser({
            username: 'session-user',
            password: 'password123',
            role: 'rw',
        });

        const db = getDb();
        db.insert(sessions)
            .values([
                {
                    sid: 'sid-keep',
                    content: {
                        passport: {
                            user: JSON.stringify({
                                id: user.id,
                                username: 'session-user',
                            }),
                        },
                    },
                    updatedAt: new Date(),
                },
                {
                    sid: 'sid-revoke-1',
                    content: {
                        passport: {
                            user: JSON.stringify({
                                id: user.id,
                                username: 'session-user',
                            }),
                        },
                    },
                    updatedAt: new Date(),
                },
                {
                    sid: 'sid-revoke-2',
                    content: {
                        passport: {
                            user: {
                                id: user.id,
                                username: 'session-user',
                            },
                        },
                    },
                    updatedAt: new Date(),
                },
                {
                    sid: 'sid-other-user',
                    content: {
                        passport: {
                            user: JSON.stringify({
                                id: 'someone-else',
                                username: 'other',
                            }),
                        },
                    },
                    updatedAt: new Date(),
                },
            ])
            .run();

        const revokedExcept = await deleteSessionsByUserId(user.id, 'sid-keep');
        expect(revokedExcept).toBe(2);

        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'sid-keep'))
                .get(),
        ).toBeDefined();
        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'sid-revoke-1'))
                .get(),
        ).toBeUndefined();
        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'sid-revoke-2'))
                .get(),
        ).toBeUndefined();
        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'sid-other-user'))
                .get(),
        ).toBeDefined();

        const revokedRemaining = await deleteSessionsByUserId(user.id);
        expect(revokedRemaining).toBe(1);

        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'sid-keep'))
                .get(),
        ).toBeUndefined();
        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'sid-other-user'))
                .get(),
        ).toBeDefined();

        await deleteUser(user.id);
    });
});
