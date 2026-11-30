import express from 'express';
import request from 'supertest';
import * as userRouter from './user';
import * as userStore from '../store/user';
import * as tokenStore from '../store/token';
import * as authApi from './auth';

jest.mock('../store/user', () => ({
    ...jest.requireActual('../store/user'),
    listUsers: jest.fn(),
    createUser: jest.fn(),
    updateUser: jest.fn(),
    deleteUser: jest.fn(),
    deleteSessionsByUserId: jest.fn(),
    getUserById: jest.fn(),
    getUserByUsername: jest.fn(),
    countAdminUsers: jest.fn(),
}));

jest.mock('../store/token', () => ({
    deleteTokensByUserId: jest.fn(),
}));

describe('User API Router', () => {
    let app: express.Express;

    beforeEach(() => {
        jest.clearAllMocks();
        app = express();
        app.use(express.json());

        // Attach default admin user for authentication simulation
        app.use((req: any, _res, next) => {
            req.user = { id: 'admin1', username: 'admin', role: 'admin' };
            next();
        });

        app.use('/users', userRouter.init());
    });

    test('GET /users should list all users', async () => {
        (userStore.listUsers as jest.Mock).mockResolvedValue([
            { id: '1', username: 'user1', role: 'ro' },
            { id: '2', username: 'user2', role: 'admin' },
        ]);

        const res = await request(app).get('/users');
        expect(res.status).toBe(200);
        expect(res.body.length).toBe(2);
        expect(userStore.listUsers).toHaveBeenCalled();
    });

    test('POST /users should create a user', async () => {
        (userStore.getUserByUsername as jest.Mock).mockResolvedValue(null);
        (userStore.createUser as jest.Mock).mockResolvedValue({
            id: 'new1',
            username: 'newuser',
            role: 'rw',
            provider: 'local',
            passwordHash: 'hash123',
        });

        const res = await request(app)
            .post('/users')
            .send({ username: 'newuser', password: 'password', role: 'rw' });

        expect(res.status).toBe(201);
        expect(res.body.username).toBe('newuser');
        expect(res.body.passwordHash).toBeUndefined();
    });

    test('POST /users should reject duplicate username', async () => {
        (userStore.getUserByUsername as jest.Mock).mockResolvedValue({
            id: 'existing',
        });

        const res = await request(app)
            .post('/users')
            .send({ username: 'existing', password: 'password' });

        expect(res.status).toBe(409);
    });

    test('PUT /users/:id should update user', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'u1',
            username: 'user1',
            role: 'ro',
        });
        (userStore.updateUser as jest.Mock).mockResolvedValue({
            id: 'u1',
            username: 'user1',
            role: 'rw',
            passwordHash: 'hash',
        });

        const res = await request(app).put('/users/u1').send({ role: 'rw' });

        expect(res.status).toBe(200);
        expect(res.body.role).toBe('rw');
    });

    test('PUT /users/:id should prevent demoting the last admin', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'admin1',
            username: 'admin',
            role: 'admin',
        });
        (userStore.countAdminUsers as jest.Mock).mockResolvedValue(1);

        const res = await request(app)
            .put('/users/admin1')
            .send({ role: 'ro' });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/last remaining administrator/);
    });

    test('DELETE /users/:id should delete user and purge sessions', async () => {
        (userStore.getUserById as jest.Mock).mockResolvedValue({
            id: 'u2',
            username: 'other',
            role: 'ro',
        });

        const res = await request(app).delete('/users/u2');
        expect(res.status).toBe(204);
        expect(userStore.deleteUser).toHaveBeenCalledWith('u2');
        expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith('u2');
    });

    test('DELETE /users/:id should prevent deleting own account', async () => {
        const res = await request(app).delete('/users/admin1');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/Cannot delete your own account/);
    });

    describe('API Token Scopes', () => {
        let tokenApp: express.Express;

        function createTokenApp(scopes: string[]) {
            const a = express();
            a.use(express.json());
            a.use((req: any, _res, next) => {
                req.user = {
                    id: 'admin1',
                    username: 'admin',
                    role: 'admin',
                    token: { scopes },
                };
                next();
            });
            a.use('/users', userRouter.init());
            return a;
        }

        test('GET /users should allow read-scoped API token', async () => {
            tokenApp = createTokenApp(['read']);
            (userStore.listUsers as jest.Mock).mockResolvedValue([]);

            const res = await request(tokenApp).get('/users');
            expect(res.status).toBe(200);
        });

        test('POST /users should reject read-scoped API token with 403', async () => {
            tokenApp = createTokenApp(['read']);

            const res = await request(tokenApp).post('/users').send({
                username: 'newuser',
                password: 'password',
                role: 'ro',
            });

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(userStore.createUser).not.toHaveBeenCalled();
        });

        test('PUT /users/:id should reject read-scoped API token with 403', async () => {
            tokenApp = createTokenApp(['read']);

            const res = await request(tokenApp)
                .put('/users/u1')
                .send({ role: 'rw' });

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(userStore.updateUser).not.toHaveBeenCalled();
        });

        test('DELETE /users/:id should reject read-scoped API token with 403', async () => {
            tokenApp = createTokenApp(['read']);

            const res = await request(tokenApp).delete('/users/u2');

            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing write scope/);
            expect(userStore.deleteUser).not.toHaveBeenCalled();
        });

        test('mutating endpoints should allow write-scoped API token', async () => {
            tokenApp = createTokenApp(['write']);
            (userStore.getUserByUsername as jest.Mock).mockResolvedValue(null);
            (userStore.createUser as jest.Mock).mockResolvedValue({
                id: 'new1',
                username: 'newuser',
                role: 'ro',
            });
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'other',
                role: 'ro',
            });
            (userStore.updateUser as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'other',
                role: 'rw',
            });

            const postRes = await request(tokenApp).post('/users').send({
                username: 'newuser',
                password: 'password',
                role: 'ro',
            });
            expect(postRes.status).toBe(201);

            const putRes = await request(tokenApp)
                .put('/users/u2')
                .send({ role: 'rw' });
            expect(putRes.status).toBe(200);

            const delRes = await request(tokenApp).delete('/users/u2');
            expect(delRes.status).toBe(204);
        });
    });

    describe('Session invalidation and token revocation', () => {
        test('PUT /users/:id should purge sessions when resetting another local user password', async () => {
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'bob',
                role: 'rw',
                provider: 'local',
            });
            (userStore.updateUser as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'bob',
                role: 'rw',
                provider: 'local',
            });

            const res = await request(app)
                .put('/users/u2')
                .send({ password: 'NewPassword123!', revokeTokens: true });

            expect(res.status).toBe(200);
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith('u2');
            expect(tokenStore.deleteTokensByUserId).toHaveBeenCalledWith('u2');
        });

        test('PUT /users/:id should reject password update for non-local OIDC account', async () => {
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'u-oidc',
                username: 'oidc-user',
                role: 'ro',
                provider: 'oidc',
            });

            const res = await request(app)
                .put('/users/u-oidc')
                .send({ password: 'NewPassword123!' });

            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(
                /Password can only be updated for local accounts/,
            );
            expect(userStore.updateUser).not.toHaveBeenCalled();
        });

        test('PUT /users/:id should reject non-string password or non-boolean revokeTokens', async () => {
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'bob',
                role: 'rw',
                provider: 'local',
            });

            const badPwd = await request(app)
                .put('/users/u2')
                .send({ password: 12345 });
            expect(badPwd.status).toBe(400);
            expect(badPwd.body.error).toMatch(/password must be a string/);

            const badRevoke = await request(app)
                .put('/users/u2')
                .send({ revokeTokens: 'true' });
            expect(badRevoke.status).toBe(400);
            expect(badRevoke.body.error).toMatch(
                /revokeTokens must be a boolean/,
            );
        });

        test('PUT /users/:id should purge sessions on role demotion but not on role promotion', async () => {
            (userStore.getUserById as jest.Mock).mockResolvedValueOnce({
                id: 'u2',
                username: 'bob',
                role: 'rw',
                provider: 'local',
            });
            (userStore.updateUser as jest.Mock).mockResolvedValueOnce({
                id: 'u2',
                username: 'bob',
                role: 'ro',
                provider: 'local',
            });

            const demoteRes = await request(app)
                .put('/users/u2')
                .send({ role: 'ro' });
            expect(demoteRes.status).toBe(200);
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith('u2');

            jest.clearAllMocks();

            (userStore.getUserById as jest.Mock).mockResolvedValueOnce({
                id: 'u2',
                username: 'bob',
                role: 'ro',
                provider: 'local',
            });
            (userStore.updateUser as jest.Mock).mockResolvedValueOnce({
                id: 'u2',
                username: 'bob',
                role: 'rw',
                provider: 'local',
            });

            const promoteRes = await request(app)
                .put('/users/u2')
                .send({ role: 'rw' });
            expect(promoteRes.status).toBe(200);
            expect(userStore.deleteSessionsByUserId).not.toHaveBeenCalled();
        });

        test('PUT /users/:id should rotate own session when admin resets own password via browser session', async () => {
            const sessionApp = express();
            sessionApp.use(express.json());
            sessionApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'admin1',
                    username: 'admin',
                    role: 'admin',
                    provider: 'local',
                };
                req.session = {};
                next();
            });
            sessionApp.use('/users', userRouter.init());

            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockResolvedValue('admin-rotated-sid');
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'admin1',
                username: 'admin',
                role: 'admin',
                provider: 'local',
            });
            (userStore.updateUser as jest.Mock).mockResolvedValue({
                id: 'admin1',
                username: 'admin',
                role: 'admin',
                provider: 'local',
            });

            const res = await request(sessionApp)
                .put('/users/admin1')
                .send({ password: 'NewAdminPassword!' });

            expect(res.status).toBe(200);
            expect(rotateSpy).toHaveBeenCalled();
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'admin1',
                'admin-rotated-sid',
            );
            rotateSpy.mockRestore();
        });

        test('PUT /users/:id self-update should fail closed and revoke both tokens and all sessions if rotateSession throws with revokeTokens: true', async () => {
            const sessionApp = express();
            sessionApp.use(express.json());
            sessionApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'admin1',
                    username: 'admin',
                    role: 'admin',
                    provider: 'local',
                };
                req.session = {};
                next();
            });
            sessionApp.use('/users', userRouter.init());

            const rotateSpy = jest
                .spyOn(authApi, 'rotateSession')
                .mockRejectedValue(new Error('rotation failed'));
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'admin1',
                username: 'admin',
                role: 'admin',
                provider: 'local',
            });
            (userStore.updateUser as jest.Mock).mockResolvedValue({
                id: 'admin1',
                username: 'admin',
                role: 'admin',
                provider: 'local',
            });

            const res = await request(sessionApp).put('/users/admin1').send({
                password: 'NewAdminPassword!',
                revokeTokens: true,
            });

            expect(res.status).toBe(500);
            expect(tokenStore.deleteTokensByUserId).toHaveBeenCalledWith(
                'admin1',
            );
            expect(userStore.deleteSessionsByUserId).toHaveBeenCalledWith(
                'admin1',
            );
            rotateSpy.mockRestore();
        });

        test('DELETE /users/:id/tokens should revoke all API tokens for target user', async () => {
            (userStore.getUserById as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'bob',
                role: 'rw',
                provider: 'local',
            });
            (tokenStore.deleteTokensByUserId as jest.Mock).mockResolvedValue(2);

            const res = await request(app).delete('/users/u2/tokens');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                message: 'API tokens revoked successfully',
                revokedCount: 2,
            });
            expect(tokenStore.deleteTokensByUserId).toHaveBeenCalledWith('u2');
        });

        test('DELETE /users/:id/tokens should return 404 when user does not exist', async () => {
            (userStore.getUserById as jest.Mock).mockResolvedValue(undefined);

            const res = await request(app).delete('/users/missing/tokens');
            expect(res.status).toBe(404);
            expect(tokenStore.deleteTokensByUserId).not.toHaveBeenCalled();
        });

        test('DELETE /users/:id/tokens should reject read-scoped API token with 403', async () => {
            const readTokenApp = express();
            readTokenApp.use(express.json());
            readTokenApp.use((req: any, _res, next) => {
                req.user = {
                    id: 'admin1',
                    username: 'admin',
                    role: 'admin',
                    token: { scopes: ['read'] },
                };
                next();
            });
            readTokenApp.use('/users', userRouter.init());

            const res = await request(readTokenApp).delete('/users/u2/tokens');
            expect(res.status).toBe(403);
            expect(tokenStore.deleteTokensByUserId).not.toHaveBeenCalled();
        });
    });
});
