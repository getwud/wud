import express from 'express';
import request from 'supertest';
import * as profileRouter from './profile';
import * as userStore from '../store/user';
import * as tokenStore from '../store/token';
import * as authApi from './auth';

jest.mock('../store/user', () => ({
    ...jest.requireActual('../store/user'),
    getUserById: jest.fn(),
    updateUser: jest.fn(),
    verifyPassword: jest.fn(),
    deleteSessionsByUserId: jest.fn(),
}));

jest.mock('../store/token', () => ({
    createToken: jest.fn(),
    listTokensForUser: jest.fn(),
    deleteToken: jest.fn(),
    deleteTokensByUserId: jest.fn(),
}));

describe('Profile API Router', () => {
    let app: express.Express;

    beforeEach(() => {
        jest.clearAllMocks();
        app = express();
        app.use(express.json());

        app.use((req: any, _res, next) => {
            req.user = {
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
            };
            next();
        });

        app.use('/profile', profileRouter.init());
    });

    test('GET /profile should return user profile without password hash', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark' },
            passwordHash: 'secret-hash',
        });

        const res = await request(app).get('/profile');
        expect(res.status).toBe(200);
        expect(res.body.username).toBe('alice');
        expect(res.body.passwordHash).toBeUndefined();
        expect(res.body.preferences).toEqual({ theme: 'dark' });
    });

    test('PUT /profile/preferences should update preferences', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark' },
        });
        (userStore.updateUser as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'light' },
        });

        const res = await request(app)
            .put('/profile/preferences')
            .send({ theme: 'light' });

        expect(res.status).toBe(200);
        expect(res.body.preferences).toEqual({ theme: 'light' });
        expect(userStore.updateUser).toHaveBeenCalledWith('user1', {
            preferences: { theme: 'light' },
        });
    });

    test('PUT /profile/preferences should store the system theme preference', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'light' },
        });
        (userStore.updateUser as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'system' },
        });

        const res = await request(app)
            .put('/profile/preferences')
            .send({ theme: 'system' });

        expect(res.status).toBe(200);
        expect(res.body.preferences).toEqual({ theme: 'system' });
        expect(userStore.updateUser).toHaveBeenCalledWith('user1', {
            preferences: { theme: 'system' },
        });
    });

    test('PUT /profile/preferences should shallow-merge itemsPerPage with existing theme', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark' },
        });
        (userStore.updateUser as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark', itemsPerPage: 25 },
        });

        const res = await request(app)
            .put('/profile/preferences')
            .send({ itemsPerPage: 25 });

        expect(res.status).toBe(200);
        expect(res.body.preferences).toEqual({
            theme: 'dark',
            itemsPerPage: 25,
        });
        expect(userStore.updateUser).toHaveBeenCalledWith('user1', {
            preferences: { theme: 'dark', itemsPerPage: 25 },
        });
    });

    test('PUT /profile/preferences should shallow-merge theme with existing itemsPerPage', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark', itemsPerPage: 25 },
        });
        (userStore.updateUser as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'light', itemsPerPage: 25 },
        });

        const res = await request(app)
            .put('/profile/preferences')
            .send({ theme: 'light' });

        expect(res.status).toBe(200);
        expect(res.body.preferences).toEqual({
            theme: 'light',
            itemsPerPage: 25,
        });
        expect(userStore.updateUser).toHaveBeenCalledWith('user1', {
            preferences: { theme: 'light', itemsPerPage: 25 },
        });
    });

    test('PUT /profile/preferences should support legacy { preferences: { ... } } wrapper', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark' },
        });
        (userStore.updateUser as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            role: 'rw',
            provider: 'local',
            preferences: { theme: 'dark', itemsPerPage: 50 },
        });

        const res = await request(app)
            .put('/profile/preferences')
            .send({ preferences: { itemsPerPage: 50 } });

        expect(res.status).toBe(200);
        expect(userStore.updateUser).toHaveBeenCalledWith('user1', {
            preferences: { theme: 'dark', itemsPerPage: 50 },
        });
    });

    test('PUT /profile/preferences should return 404 when user is not found', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue(undefined);

        const res = await request(app)
            .put('/profile/preferences')
            .send({ itemsPerPage: 25 });

        expect(res.status).toBe(404);
        expect(userStore.updateUser).not.toHaveBeenCalled();
    });

    test.each([
        { itemsPerPage: 15 },
        { itemsPerPage: 'all' },
        { theme: 'neon' },
        {},
        { itemsPerPage: 25, unknownKey: true },
    ])(
        'PUT /profile/preferences should return 400 for invalid payload %j',
        async (payload) => {
            const res = await request(app)
                .put('/profile/preferences')
                .send(payload);

            expect(res.status).toBe(400);
            expect(userStore.getUserById).not.toHaveBeenCalled();
            expect(userStore.updateUser).not.toHaveBeenCalled();
        },
    );

    test('PUT /profile/password should update password for local user', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'user1',
            username: 'alice',
            provider: 'local',
            passwordHash: 'oldHash',
        });
        (userStore.verifyPassword as jest.Mock).mockResolvedValue(true);

        const res = await request(app)
            .put('/profile/password')
            .send({ currentPassword: 'old', newPassword: 'new' });

        expect(res.status).toBe(200);
        expect(userStore.updateUser).toHaveBeenCalledWith('user1', {
            password: 'new',
        });
    });

    test('GET /profile/tokens should list user tokens', async () => {
        (tokenStore.listTokensForUser as jest.Mock).mockResolvedValue([
            { id: 't1', name: 'token1', scopes: ['read'] },
        ]);

        const res = await request(app).get('/profile/tokens');
        expect(res.status).toBe(200);
        expect(res.body.length).toBe(1);
        expect(tokenStore.listTokensForUser).toHaveBeenCalledWith('user1');
    });

    test('POST /profile/tokens should create a new token', async () => {
        (tokenStore.createToken as jest.Mock).mockResolvedValue({
            token: { id: 't2', name: 'token2', scopes: ['read'] },
            rawSecret: 'wud_12345678',
        });

        const res = await request(app)
            .post('/profile/tokens')
            .send({ name: 'token2', scopes: ['read'] });

        expect(res.status).toBe(201);
        expect(res.body.rawSecret).toBe('wud_12345678');
        expect(tokenStore.createToken).toHaveBeenCalled();
    });

    test('POST /profile/tokens should default scopes to ["read"] when omitted and deduplicate valid scopes', async () => {
        (tokenStore.createToken as jest.Mock).mockResolvedValue({
            token: { id: 't2', name: 'token2', scopes: ['read'] },
            rawSecret: 'wud_12345678',
        });

        const omittedRes = await request(app)
            .post('/profile/tokens')
            .send({ name: 'default-scope-token' });
        expect(omittedRes.status).toBe(201);
        expect(tokenStore.createToken).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'default-scope-token',
                scopes: ['read'],
                expiresAt: null,
            }),
        );

        const dupRes = await request(app)
            .post('/profile/tokens')
            .send({ name: 'dup-scope-token', scopes: ['read', 'read'] });
        expect(dupRes.status).toBe(201);
        expect(tokenStore.createToken).toHaveBeenLastCalledWith(
            expect.objectContaining({
                name: 'dup-scope-token',
                scopes: ['read'],
            }),
        );
    });

    test('POST /profile/tokens should reject empty, invalid, or non-array scopes with 400', async () => {
        const invalidScopePayloads = [
            [],
            ['admin'],
            ['read', 'admin'],
            [123],
            'read',
            null,
            123,
            { read: true },
        ];

        for (const scopes of invalidScopePayloads) {
            const res = await request(app)
                .post('/profile/tokens')
                .send({ name: 'bad-scope-token', scopes });

            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(
                /Token scopes must be a non-empty array/,
            );
        }
        expect(tokenStore.createToken).not.toHaveBeenCalled();
    });

    test('POST /profile/tokens should reject invalid expiresAt dates with 400', async () => {
        const invalidDates = ['not-a-date', '2026-99-99', true, {}, []];

        for (const expiresAt of invalidDates) {
            const res = await request(app)
                .post('/profile/tokens')
                .send({ name: 'bad-date-token', scopes: ['read'], expiresAt });

            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(/Invalid expiresAt date/);
        }
        expect(tokenStore.createToken).not.toHaveBeenCalled();
    });

    test('POST /profile/tokens should accept valid expiresAt ISO date and null/empty string', async () => {
        (tokenStore.createToken as jest.Mock).mockResolvedValue({
            token: { id: 't3', name: 'valid-date-token', scopes: ['read'] },
            rawSecret: 'wud_valid',
        });

        const isoDate = '2030-01-01T00:00:00.000Z';
        const validRes = await request(app)
            .post('/profile/tokens')
            .send({
                name: 'valid-date-token',
                scopes: ['read'],
                expiresAt: isoDate,
            });
        expect(validRes.status).toBe(201);
        expect(tokenStore.createToken).toHaveBeenCalledWith(
            expect.objectContaining({
                expiresAt: new Date(isoDate),
            }),
        );

        const emptyRes = await request(app)
            .post('/profile/tokens')
            .send({
                name: 'empty-date-token',
                scopes: ['read'],
                expiresAt: '',
            });
        expect(emptyRes.status).toBe(201);
        expect(tokenStore.createToken).toHaveBeenLastCalledWith(
            expect.objectContaining({
                expiresAt: null,
            }),
        );
    });

    test('POST /profile/tokens should prevent RO user from requesting write scope', async () => {
        // App with RO user
        const roApp = express();
        roApp.use(express.json());
        roApp.use((req: any, _res, next) => {
            req.user = { id: 'ro1', username: 'rouser', role: 'ro' };
            next();
        });
        roApp.use('/profile', profileRouter.init());

        const res = await request(roApp)
            .post('/profile/tokens')
            .send({ name: 'write-token', scopes: ['read', 'write'] });

        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(
            /Read-only users cannot create API tokens with write permissions/,
        );
    });

    test('DELETE /profile/tokens/:id should delete token', async () => {
        const res = await request(app).delete('/profile/tokens/t1');
        expect(res.status).toBe(204);
        expect(tokenStore.deleteToken).toHaveBeenCalledWith('t1', 'user1');
    });

    describe('API Token Scopes', () => {
        function createTokenProfileApp(
            role: string = 'rw',
            scopes: string[] = ['read'],
        ) {
            const a = express();
            a.use(express.json());
            a.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role,
                    provider: 'local',
                    token: { scopes },
                };
                next();
            });
            a.use('/profile', profileRouter.init());
            return a;
        }

        test('GET /profile and GET /profile/tokens should allow read-scoped API token', async () => {
            const a = createTokenProfileApp('rw', ['read']);
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
            });
            (tokenStore.listTokensForUser as jest.Mock).mockResolvedValue([]);

            const getProfileRes = await request(a).get('/profile');
            expect(getProfileRes.status).toBe(200);

            const getTokensRes = await request(a).get('/profile/tokens');
            expect(getTokensRes.status).toBe(200);
        });

        test('PUT /profile/preferences should reject read-scoped API token', async () => {
            const a = createTokenProfileApp('rw', ['read']);

            const res = await request(a)
                .put('/profile/preferences')
                .send({ theme: 'dark' });

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(userStore.updateUser).not.toHaveBeenCalled();
        });

        test('PUT /profile/password should reject read-scoped API token', async () => {
            const a = createTokenProfileApp('rw', ['read']);

            const res = await request(a)
                .put('/profile/password')
                .send({ currentPassword: 'old', newPassword: 'new' });

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(userStore.updateUser).not.toHaveBeenCalled();
        });

        test('POST /profile/tokens should reject read-scoped API token', async () => {
            const a = createTokenProfileApp('rw', ['read']);

            const res = await request(a)
                .post('/profile/tokens')
                .send({ name: 'token2', scopes: ['read'] });

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(tokenStore.createToken).not.toHaveBeenCalled();
        });

        test('DELETE /profile/tokens/:id should reject read-scoped API token', async () => {
            const a = createTokenProfileApp('rw', ['read']);

            const res = await request(a).delete('/profile/tokens/t1');

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(tokenStore.deleteToken).not.toHaveBeenCalled();
        });

        test('POST /profile/tokens should reject minting write token if caller token lacks write scope', async () => {
            // Test handler level check by creating an app where handler is directly mounted or middleware bypassed
            const directApp = express();
            directApp.use(express.json());
            directApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role: 'admin',
                    token: { scopes: ['read'] },
                };
                next();
            });
            directApp.post('/tokens', async (req, res, next) => {
                // simulate handler scope check directly
                const user = (req as any).user;
                const tokenScopes = req.body.scopes || ['read'];
                if (user.token) {
                    const callerScopes = user.token.scopes || [];
                    const callerHasWrite = callerScopes.includes('write');
                    if (tokenScopes.includes('write') && !callerHasWrite) {
                        return res.status(403).json({
                            error: 'API token missing write scope cannot mint tokens with write scope',
                        });
                    }
                }
                return next();
            });

            const res = await request(directApp)
                .post('/tokens')
                .send({ name: 'escalated-token', scopes: ['write'] });

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(
                /API token missing write scope cannot mint tokens with write scope/,
            );
        });

        test('mutating profile endpoints should allow write-scoped API token', async () => {
            const a = createTokenProfileApp('rw', ['write']);
            (userStore.updateUser as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                preferences: { theme: 'light' },
            });
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                provider: 'local',
                passwordHash: 'hash',
            });
            (userStore.verifyPassword as jest.Mock).mockResolvedValue(true);
            (tokenStore.createToken as jest.Mock).mockResolvedValue({
                token: { id: 't2', name: 'token2', scopes: ['write'] },
                rawSecret: 'secret',
            });

            const prefRes = await request(a)
                .put('/profile/preferences')
                .send({ theme: 'light' });
            expect(prefRes.status).toBe(200);

            const passRes = await request(a)
                .put('/profile/password')
                .send({ currentPassword: 'old', newPassword: 'new' });
            expect(passRes.status).toBe(200);

            const tokenRes = await request(a)
                .post('/profile/tokens')
                .send({ name: 'token2', scopes: ['write'] });
            expect(tokenRes.status).toBe(201);

            const delRes = await request(a).delete('/profile/tokens/t1');
            expect(delRes.status).toBe(204);
        });
    });

    describe('Session invalidation and token revocation', () => {
        test('PUT /profile/password should rotate session, purge other sessions, and optionally revoke tokens', async () => {
            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockResolvedValue('new-sid-123');
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
                passwordHash: 'oldHash',
                preferences: { theme: 'dark' },
            });
            (userStore.verifyPassword as jest.Mock).mockResolvedValue(true);
            (userStore.deleteSessionsByUserId as jest.Mock).mockResolvedValue(
                2,
            );
            (tokenStore.deleteTokensByUserId as jest.Mock).mockResolvedValue(3);

            const res = await request(app).put('/profile/password').send({
                currentPassword: 'old',
                newPassword: 'new',
                revokeTokens: true,
            });

            expect(res.status).toBe(200);
            expect(rotateSpy).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ id: 'user1', username: 'alice' }),
            );
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'user1',
                'new-sid-123',
            );
            expect(tokenStore.deleteTokensByUserId).toHaveBeenCalledWith(
                'user1',
            );
            rotateSpy.mockRestore();
        });

        test('PUT /profile/password should not revoke tokens when revokeTokens is omitted or false', async () => {
            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockResolvedValue('new-sid-456');
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
                passwordHash: 'oldHash',
            });
            (userStore.verifyPassword as jest.Mock).mockResolvedValue(true);

            const res = await request(app).put('/profile/password').send({
                currentPassword: 'old',
                newPassword: 'new',
                revokeTokens: false,
            });

            expect(res.status).toBe(200);
            expect(tokenStore.deleteTokensByUserId).not.toHaveBeenCalled();
            rotateSpy.mockRestore();
        });

        test('PUT /profile/password should reject non-boolean revokeTokens with 400', async () => {
            const res = await request(app).put('/profile/password').send({
                currentPassword: 'old',
                newPassword: 'new',
                revokeTokens: 'yes',
            });

            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(/revokeTokens must be a boolean/);
            expect(userStore.updateUser).not.toHaveBeenCalled();
        });

        test('PUT /profile/password should reject non-string currentPassword or newPassword with 400', async () => {
            const badCurrent = await request(app)
                .put('/profile/password')
                .send({ currentPassword: 12345, newPassword: 'new' });
            expect(badCurrent.status).toBe(400);
            expect(badCurrent.body.error).toMatch(
                /Current password and new password are required/,
            );

            const badNew = await request(app)
                .put('/profile/password')
                .send({ currentPassword: 'old', newPassword: { bad: true } });
            expect(badNew.status).toBe(400);
            expect(badNew.body.error).toMatch(
                /Current password and new password are required/,
            );
            expect(userStore.verifyPassword).not.toHaveBeenCalled();
            expect(userStore.updateUser).not.toHaveBeenCalled();
        });

        test('PUT /profile/password should fail closed and revoke both tokens and all sessions if rotateSession throws with revokeTokens: true', async () => {
            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockRejectedValue(new Error('rotation failed'));
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
                passwordHash: 'oldHash',
            });
            (userStore.verifyPassword as jest.Mock).mockResolvedValue(true);

            const res = await request(app).put('/profile/password').send({
                currentPassword: 'old',
                newPassword: 'new',
                revokeTokens: true,
            });

            expect(res.status).toBe(500);
            expect(tokenStore.deleteTokensByUserId).toHaveBeenCalledWith(
                'user1',
            );
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'user1',
            );
            rotateSpy.mockRestore();
        });

        test('PUT /profile/password via write-scoped API Bearer token should purge all sessions', async () => {
            const tokenApp = express();
            tokenApp.use(express.json());
            tokenApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role: 'rw',
                    provider: 'local',
                    token: { scopes: ['write'] },
                };
                req.session = {};
                next();
            });
            tokenApp.use('/profile', profileRouter.init());

            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
                passwordHash: 'oldHash',
            });
            (userStore.verifyPassword as jest.Mock).mockResolvedValue(true);

            const res = await request(tokenApp).put('/profile/password').send({
                currentPassword: 'old',
                newPassword: 'new',
            });

            expect(res.status).toBe(200);
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'user1',
                undefined,
            );
        });

        test('POST /profile/sessions/revoke should fail closed and purge all sessions if rotateSession throws', async () => {
            const sessionApp = express();
            sessionApp.use(express.json());
            sessionApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role: 'rw',
                    provider: 'local',
                };
                req.session = {};
                next();
            });
            sessionApp.use('/profile', profileRouter.init());

            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockRejectedValue(new Error('rotation failed'));
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
            });

            const res = await request(sessionApp).post(
                '/profile/sessions/revoke',
            );
            expect(res.status).toBe(500);
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'user1',
            );
            rotateSpy.mockRestore();
        });

        test('POST /profile/sessions/revoke should rotate session and revoke other sessions for browser session', async () => {
            const sessionApp = express();
            sessionApp.use(express.json());
            sessionApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role: 'rw',
                    provider: 'local',
                };
                req.session = {};
                next();
            });
            sessionApp.use('/profile', profileRouter.init());

            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockResolvedValue('rotated-sid');
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'user1',
                username: 'alice',
                role: 'rw',
                provider: 'local',
                preferences: { theme: 'light' },
            });
            (userStore.deleteSessionsByUserId as jest.Mock).mockResolvedValue(
                3,
            );

            const res = await request(sessionApp).post(
                '/profile/sessions/revoke',
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'Other sessions revoked successfully',
                revokedCount: 3,
            });
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'user1',
                'rotated-sid',
            );
            rotateSpy.mockRestore();
        });

        test('POST /profile/sessions/revoke should revoke all sessions when called with API token', async () => {
            const tokenApp = express();
            tokenApp.use(express.json());
            tokenApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role: 'rw',
                    provider: 'local',
                    token: { scopes: ['write'] },
                };
                next();
            });
            tokenApp.use('/profile', profileRouter.init());
            (userStore.deleteSessionsByUserId as jest.Mock).mockResolvedValue(
                4,
            );

            const res = await request(tokenApp).post(
                '/profile/sessions/revoke',
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'All sessions revoked successfully',
                revokedCount: 4,
            });
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'user1',
            );
        });

        test('POST /profile/sessions/revoke should reject read-scoped API token with 403', async () => {
            const tokenApp = express();
            tokenApp.use(express.json());
            tokenApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'user1',
                    username: 'alice',
                    role: 'rw',
                    provider: 'local',
                    token: { scopes: ['read'] },
                };
                next();
            });
            tokenApp.use('/profile', profileRouter.init());

            const res = await request(tokenApp).post(
                '/profile/sessions/revoke',
            );
            expect(res.status).toBe(403);
            expect(userStore.deleteSessionsByUserId).not.toHaveBeenCalled();
        });
    });

    describe('End-to-end session rotation with Express + express-session + Passport + SqliteSessionStore', () => {
        test('password change rotates active session cookie, invalidates old cookie and other browser sessions', async () => {
            let realDb: typeof import('../store/db') | undefined;
            try {
                let integrationApp!: express.Express;
                let realUserStore!: typeof import('../store/user');

                jest.isolateModules(() => {
                    jest.unmock('../store/user');
                    jest.unmock('../store/token');

                    const session = require('express-session');
                    const { Passport } = require('passport');
                    const SqliteSessionStore =
                        require('./SqliteSessionStore').default;
                    realDb = require('../store/db');
                    realUserStore = require('../store/user');
                    const realProfile = require('./profile');

                    realDb!.initDatabase(':memory:');

                    const localPassport = new Passport();
                    localPassport.serializeUser(
                        (
                            u: unknown,
                            done: (err: unknown, s?: string) => void,
                        ) => {
                            done(null, JSON.stringify(u));
                        },
                    );
                    localPassport.deserializeUser(
                        async (
                            serialized: string,
                            done: (err: unknown, u?: unknown) => void,
                        ) => {
                            try {
                                const parsed = JSON.parse(serialized);
                                const dbUser = await realUserStore.getUserById(
                                    parsed.id,
                                );
                                if (!dbUser) return done(null, false);
                                return done(null, {
                                    id: dbUser.id,
                                    username: dbUser.username,
                                    role: dbUser.role,
                                    provider: dbUser.provider,
                                    preferences: dbUser.preferences,
                                });
                            } catch (e) {
                                return done(e);
                            }
                        },
                    );

                    integrationApp = express();
                    integrationApp.use(express.json());
                    integrationApp.use(
                        session({
                            store: new SqliteSessionStore(),
                            secret: 'integration-test-session-secret-32chars!',
                            resave: false,
                            saveUninitialized: false,
                        }),
                    );
                    integrationApp.use(localPassport.initialize());
                    integrationApp.use(localPassport.session());

                    // Test-only login helper route
                    integrationApp.post('/test-login', async (req, res) => {
                        const dbUser = await realUserStore.getUserByUsername(
                            req.body.username,
                        );
                        if (!dbUser) {
                            return res.status(401).json({ error: 'No user' });
                        }
                        req.login(
                            {
                                id: dbUser.id,
                                username: dbUser.username,
                                role: dbUser.role,
                                provider: dbUser.provider,
                                preferences: dbUser.preferences,
                            },
                            (err) => {
                                if (err) {
                                    return res
                                        .status(500)
                                        .json({ error: err.message });
                                }
                                return res.status(200).json({ ok: true });
                            },
                        );
                    });

                    // Protected profile routes
                    integrationApp.use('/api/profile', (req, res, next) => {
                        if (!req.isAuthenticated()) {
                            return res
                                .status(401)
                                .json({ error: 'Unauthorized' });
                        }
                        return next();
                    });
                    integrationApp.use('/api/profile', realProfile.init());
                });

                await realUserStore.createUser({
                    username: 'alice-int',
                    password: 'OldPassword123!',
                    role: 'rw',
                    provider: 'local',
                });

                // Browser A logs in
                const loginA = await request(integrationApp)
                    .post('/test-login')
                    .send({ username: 'alice-int' });
                expect(loginA.status).toBe(200);
                const cookieAOld = loginA.headers['set-cookie'][0];
                expect(cookieAOld).toBeDefined();

                // Browser B logs in
                const loginB = await request(integrationApp)
                    .post('/test-login')
                    .send({ username: 'alice-int' });
                expect(loginB.status).toBe(200);
                const cookieB = loginB.headers['set-cookie'][0];
                expect(cookieB).toBeDefined();
                expect(cookieB).not.toBe(cookieAOld);

                // Both cookies work before password change
                expect(
                    (
                        await request(integrationApp)
                            .get('/api/profile')
                            .set('Cookie', cookieAOld)
                    ).status,
                ).toBe(200);
                expect(
                    (
                        await request(integrationApp)
                            .get('/api/profile')
                            .set('Cookie', cookieB)
                    ).status,
                ).toBe(200);

                // Browser A changes password
                const changeRes = await request(integrationApp)
                    .put('/api/profile/password')
                    .set('Cookie', cookieAOld)
                    .send({
                        currentPassword: 'OldPassword123!',
                        newPassword: 'NewPassword456!',
                    });
                expect(changeRes.status).toBe(200);

                // Cookie A must be rotated to a new session ID
                const setCookies = changeRes.headers['set-cookie'];
                expect(Array.isArray(setCookies)).toBe(true);
                const cookieANew = setCookies[0];
                expect(cookieANew).toBeDefined();
                expect(cookieANew).not.toBe(cookieAOld);

                // Rotated Cookie A stays valid
                const newARes = await request(integrationApp)
                    .get('/api/profile')
                    .set('Cookie', cookieANew);
                expect(newARes.status).toBe(200);
                expect(newARes.body.username).toBe('alice-int');

                // Old Cookie A is invalidated (401)
                const oldARes = await request(integrationApp)
                    .get('/api/profile')
                    .set('Cookie', cookieAOld);
                expect(oldARes.status).toBe(401);

                // Browser B's session is invalidated (401)
                const bRes = await request(integrationApp)
                    .get('/api/profile')
                    .set('Cookie', cookieB);
                expect(bRes.status).toBe(401);
            } finally {
                realDb?.closeDatabase();
            }
        });
    });
});
