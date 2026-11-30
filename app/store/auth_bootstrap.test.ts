import { initDatabase, closeDatabase, getDb } from './db';
import { sessions } from './db/schema';
import { eq } from 'drizzle-orm';
import { bootstrapAuth } from './auth_bootstrap';
import * as configuration from '../configuration';
import {
    countAdminUsers,
    createUser,
    getUserByUsername,
    verifyPassword,
} from './user';

jest.mock('../configuration', () => ({
    ...jest.requireActual('../configuration'),
    getAuthenticationConfigurations: jest.fn(),
    wudEnvVars: {},
    get: jest.fn(),
}));

describe('Auth Bootstrap', () => {
    beforeEach(() => {
        initDatabase(':memory:');
        jest.clearAllMocks();
    });

    afterEach(() => {
        closeDatabase();
    });

    test('should bootstrap administrator from WUD_AUTH_ADMIN environment variables', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({});
        (configuration.get as jest.Mock).mockReturnValue({
            user: 'admin_test',
            password: 'supersecretpassword',
        });

        await bootstrapAuth();

        const admin = await getUserByUsername('admin_test');
        expect(admin).toBeDefined();
        expect(admin?.role).toBe('admin');
        expect(admin?.provider).toBe('local');
        expect(await countAdminUsers()).toBe(1);
    });

    test('should allow startup if OIDC is configured with admin group', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({
            oidc: {
                discovery: 'https://oidc.example.com',
                admingroup: 'wud-admins',
            },
        });
        (configuration.get as jest.Mock).mockReturnValue(undefined);

        // Should not throw error
        await expect(bootstrapAuth()).resolves.not.toThrow();
    });

    test('should allow startup if named OIDC instance is configured with admin group', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({
            oidc: {
                authentik: {
                    discovery: 'https://oidc.example.com',
                    admingroup: 'wud-admins',
                },
            },
        });
        (configuration.get as jest.Mock).mockReturnValue(undefined);

        // Should not throw error
        await expect(bootstrapAuth()).resolves.not.toThrow();
    });

    test('should throw fail-fast error when DB is empty and no admin config exists', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({});
        (configuration.get as jest.Mock).mockReturnValue(undefined);

        await expect(bootstrapAuth()).rejects.toThrow(
            'Authentication is mandatory: No administrator user found. Please set WUD_AUTH_ADMIN_USER and WUD_AUTH_ADMIN_PASSWORD, or configure WUD_AUTH_OIDC_{name}_ADMINGROUP.',
        );
    });

    test('should refuse to bootstrap local admin when username is occupied by an OIDC account', async () => {
        await createUser({
            username: 'admin_oidc',
            role: 'ro',
            provider: 'oidc',
            oidcIssuer: 'https://idp.example.com',
            oidcSubject: 'sub-admin',
        });

        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({});
        (configuration.get as jest.Mock).mockReturnValue({
            user: 'admin_oidc',
            password: 'supersecretpassword',
        });

        await expect(bootstrapAuth()).rejects.toThrow(
            "Cannot bootstrap local administrator 'admin_oidc': username is already occupied by a 'oidc' account",
        );

        const untouched = await getUserByUsername('admin_oidc');
        expect(untouched?.provider).toBe('oidc');
        expect(untouched?.role).toBe('ro');
        expect(untouched?.passwordHash).toBeNull();
    });

    test('should keep existing sessions when bootstrap credentials are unchanged on restart', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({});
        (configuration.get as jest.Mock).mockReturnValue({
            user: 'admin_restart',
            password: 'samePassword123',
        });

        await bootstrapAuth();
        const admin = (await getUserByUsername('admin_restart'))!;
        const initialHash = admin.passwordHash;

        const db = getDb();
        db.insert(sessions)
            .values({
                sid: 'admin-sess-1',
                content: {
                    passport: {
                        user: JSON.stringify({
                            id: admin.id,
                            username: admin.username,
                        }),
                    },
                },
                updatedAt: new Date(),
            })
            .run();

        // Re-run bootstrap with same password
        await bootstrapAuth();

        const afterRestart = (await getUserByUsername('admin_restart'))!;
        expect(afterRestart.passwordHash).toBe(initialHash);
        const sess = db
            .select()
            .from(sessions)
            .where(eq(sessions.sid, 'admin-sess-1'))
            .get();
        expect(sess).toBeDefined();
    });

    test('should purge active sessions when bootstrap admin password changes', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({});
        (configuration.get as jest.Mock).mockReturnValue({
            user: 'admin_rotate',
            password: 'oldPassword123',
        });

        await bootstrapAuth();
        const admin = (await getUserByUsername('admin_rotate'))!;

        const db = getDb();
        db.insert(sessions)
            .values({
                sid: 'admin-sess-old',
                content: {
                    passport: {
                        user: JSON.stringify({
                            id: admin.id,
                            username: admin.username,
                        }),
                    },
                },
                updatedAt: new Date(),
            })
            .run();

        // Change bootstrap password
        (configuration.get as jest.Mock).mockReturnValue({
            user: 'admin_rotate',
            password: 'newPassword456',
        });
        await bootstrapAuth();

        const updated = (await getUserByUsername('admin_rotate'))!;
        expect(
            await verifyPassword('newPassword456', updated.passwordHash!),
        ).toBe(true);
        const sess = db
            .select()
            .from(sessions)
            .where(eq(sessions.sid, 'admin-sess-old'))
            .get();
        expect(sess).toBeUndefined();
    });

    test('should purge active sessions when legacy basic auth hash changes', async () => {
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({
            basic: {
                user: 'legacy_admin',
                hash: '$2a$10$hash1',
            },
        });
        (configuration.get as jest.Mock).mockReturnValue(undefined);

        await bootstrapAuth();
        const admin = (await getUserByUsername('legacy_admin'))!;

        const db = getDb();
        db.insert(sessions)
            .values({
                sid: 'legacy-sess-1',
                content: {
                    passport: {
                        user: JSON.stringify({
                            id: admin.id,
                            username: admin.username,
                        }),
                    },
                },
                updatedAt: new Date(),
            })
            .run();

        // Unchanged hash keeps session
        await bootstrapAuth();
        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'legacy-sess-1'))
                .get(),
        ).toBeDefined();

        // Changed hash invalidates session
        (
            configuration.getAuthenticationConfigurations as jest.Mock
        ).mockReturnValue({
            basic: {
                user: 'legacy_admin',
                hash: '$2a$10$hash2',
            },
        });
        await bootstrapAuth();
        expect(
            db
                .select()
                .from(sessions)
                .where(eq(sessions.sid, 'legacy-sess-1'))
                .get(),
        ).toBeUndefined();
    });
});
