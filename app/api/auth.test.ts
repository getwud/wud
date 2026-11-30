import express from 'express';
import request from 'supertest';
import * as auth from './auth';
import * as registry from '../registry';
import * as configuration from '../configuration';
import { countLocalUsers, getUserById } from '../store/user';

jest.mock('./SqliteSessionStore', () => {
    const session = require('express-session');
    return jest.fn().mockImplementation(() => new session.MemoryStore());
});

jest.mock('../store/user', () => ({
    ...jest.requireActual('../store/user'),
    getUserById: jest.fn(),
    countLocalUsers: jest.fn(),
}));

jest.mock('../store', () => ({
    store: {
        getConfiguration: jest.fn(() => ({
            path: '/tmp',
            file: 'wud.sqlite',
        })),
    },
}));

jest.mock('../registry', () => ({
    getState: jest.fn(() => ({
        authentication: {
            mockAuth: {
                getId: () => 'mockAuth',
                getStrategy: () => ({ name: 'mockStrategy' }),
                getStrategyDescription: () => ({
                    type: 'mock',
                    name: 'Mock Auth',
                    logoutUrl: 'http://logout',
                }),
            },
        },
    })),
}));

jest.mock('getmac', () => jest.fn(() => '00:00:00:00:00:00'));
jest.mock('uuid', () => ({
    v5: jest.fn(() => '12345678-1234-5678-1234-567812345678'),
}));

jest.mock('../configuration', () => ({
    getVersion: jest.fn(() => '1.0.0'),
    getLogLevel: jest.fn(() => 'info'),
    wudEnvVars: {},
}));

const wudEnvVars = configuration.wudEnvVars as Record<
    string,
    string | undefined
>;

describe('API Auth', () => {
    let app: express.Express;
    let serializeUserFn: (
        user: unknown,
        done: (err: unknown, serialized?: unknown) => void,
    ) => void;
    let deserializeUserFn: (
        serialized: unknown,
        done: (err: unknown, user?: unknown) => void,
    ) => Promise<void>;

    beforeEach(() => {
        jest.clearAllMocks();
        delete wudEnvVars.WUD_AUTH_SESSION_SECRET;
        (registry.getState as jest.Mock).mockReturnValue({
            authentication: {
                mockAuth: {
                    getId: () => 'mockAuth',
                    getStrategy: () => ({ name: 'mockStrategy' }),
                    getStrategyDescription: () => ({
                        type: 'mock',
                        name: 'Mock Auth',
                        logoutUrl: 'http://logout',
                    }),
                },
            },
        });
        (countLocalUsers as jest.Mock).mockResolvedValue(1);
        app = express();
        app.use(express.json());

        // Mock passport authentication middleware so it passes
        const passport = require('passport');
        jest.spyOn(passport, 'authenticate').mockImplementation(
            () => (req: any, res: any, next: any) => {
                req.user = { username: 'testuser' };
                req.isAuthenticated = () => true;
                next();
            },
        );
        jest.spyOn(passport, 'initialize').mockImplementation(
            () => (req: any, res: any, next: any) => {
                req.logout = jest.fn((cb: any) => {
                    if (typeof cb === 'function') cb(null);
                });
                req.isAuthenticated = () => true;
                req.user = { username: 'testuser' };
                next();
            },
        );
        jest.spyOn(passport, 'session').mockImplementation(
            () => (req: any, res: any, next: any) => next(),
        );
        jest.spyOn(passport, 'serializeUser').mockImplementation(
            (fn: unknown) => {
                serializeUserFn = fn as (
                    user: unknown,
                    done: (err: unknown, serialized?: unknown) => void,
                ) => void;
            },
        );
        jest.spyOn(passport, 'deserializeUser').mockImplementation(
            (fn: unknown) => {
                deserializeUserFn = fn as (
                    serialized: unknown,
                    done: (err: unknown, user?: unknown) => void,
                ) => Promise<void>;
            },
        );

        auth.init(app);
    });

    test('GET /auth/strategies should return unique strategies', async () => {
        const res = await request(app).get('/auth/strategies');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([
            { type: 'mock', name: 'Mock Auth', logoutUrl: 'http://logout' },
        ]);
    });

    test('GET /auth/strategies should exclude basic strategy when countLocalUsers is 0', async () => {
        (countLocalUsers as jest.Mock).mockResolvedValue(0);
        (registry.getState as jest.Mock).mockReturnValue({
            authentication: {
                basicAuth: {
                    getId: () => 'basicAuth',
                    getStrategy: () => ({ name: 'basic' }),
                    getStrategyDescription: () => ({
                        type: 'basic',
                        name: 'Local Credentials',
                    }),
                },
                oidcAuth: {
                    getId: () => 'oidcAuth',
                    getStrategy: () => ({ name: 'oidc' }),
                    getStrategyDescription: () => ({
                        type: 'oidc',
                        name: 'Keycloak',
                    }),
                },
            },
        });

        const res = await request(app).get('/auth/strategies');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([{ type: 'oidc', name: 'Keycloak' }]);
        expect(countLocalUsers).toHaveBeenCalled();
    });

    test('GET /auth/strategies should include basic strategy when countLocalUsers > 0', async () => {
        (countLocalUsers as jest.Mock).mockResolvedValue(2);
        (registry.getState as jest.Mock).mockReturnValue({
            authentication: {
                basicAuth: {
                    getId: () => 'basicAuth',
                    getStrategy: () => ({ name: 'basic' }),
                    getStrategyDescription: () => ({
                        type: 'basic',
                        name: 'Local Credentials',
                    }),
                },
                oidcAuth: {
                    getId: () => 'oidcAuth',
                    getStrategy: () => ({ name: 'oidc' }),
                    getStrategyDescription: () => ({
                        type: 'oidc',
                        name: 'Keycloak',
                    }),
                },
            },
        });

        const res = await request(app).get('/auth/strategies');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([
            { type: 'oidc', name: 'Keycloak' },
            { type: 'basic', name: 'Local Credentials' },
        ]);
        expect(countLocalUsers).toHaveBeenCalled();
    });

    test('POST /auth/login should return user', async () => {
        const res = await request(app).post('/auth/login');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ username: 'testuser' });
    });

    test('GET /auth/user should return current user', async () => {
        const res = await request(app).get('/auth/user');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ username: 'testuser' });
    });

    test('POST /auth/logout should clear session', async () => {
        // We override the passport mock to mock req.logout
        const tempApp = express();
        tempApp.use(express.json());
        auth.init(tempApp);
        tempApp.use((err: any, req: any, res: any) => {
            console.error(err);
            res.status(500).json({ error: err.message });
        });

        const res = await request(tempApp).post('/auth/logout');
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('logoutUrl');
    });

    test('requireAuthentication middleware should proceed if authenticated', () => {
        const req = { isAuthenticated: () => true } as any;
        const res = {} as any;
        const next = jest.fn();
        auth.requireAuthentication(req, res, next);
        expect(next).toHaveBeenCalled();
    });

    test('requireAuthentication middleware should call passport if not authenticated', () => {
        const req = { isAuthenticated: () => false } as any;
        const res = {} as any;
        const next = jest.fn();

        auth.requireAuthentication(req, res, next);
        // Since we mocked passport.authenticate to call next() and set user
        expect(req.user).toEqual({ username: 'testuser' });
        expect(next).toHaveBeenCalled();
    });

    describe('requireAuthentication with a bearer token', () => {
        const bearer = (token: string) =>
            ({
                isAuthenticated: () => false,
                headers: { authorization: `Bearer ${token}` },
            }) as any;
        const response = () => {
            const res: any = {};
            res.set = jest.fn().mockReturnValue(res);
            res.status = jest.fn().mockReturnValue(res);
            res.json = jest.fn().mockReturnValue(res);
            return res;
        };
        const accessTokenAuth = (verifyAccessToken: jest.Mock) => ({
            getId: () => 'oidc.keycloak',
            acceptsAccessTokens: () => true,
            verifyAccessToken,
        });
        const withAuthentications = (authentication: object) =>
            (registry.getState as jest.Mock).mockReturnValue({
                authentication,
            });

        test('should send wud_ tokens to the API token strategy', () => {
            const verifyAccessToken = jest.fn();
            withAuthentications({ oidc: accessTokenAuth(verifyAccessToken) });
            const passport = require('passport');
            const next = jest.fn();

            auth.requireAuthentication(bearer('wud_abc'), response(), next);

            expect(passport.authenticate).toHaveBeenCalledWith('bearer', {
                session: false,
            });
            expect(verifyAccessToken).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalled();
        });

        test('should keep the API token strategy when no authentication accepts access tokens', () => {
            withAuthentications({
                basic: { acceptsAccessTokens: () => false },
            });
            const passport = require('passport');

            auth.requireAuthentication(
                bearer('eyJ.jwt'),
                response(),
                jest.fn(),
            );

            expect(passport.authenticate).toHaveBeenCalledWith('bearer', {
                session: false,
            });
        });

        test('should authenticate a valid access token', async () => {
            const user = {
                username: 'svc',
                role: 'rw',
                token: { scopes: ['read', 'write'] },
            };
            withAuthentications({
                basic: { acceptsAccessTokens: () => false },
                oidc: accessTokenAuth(jest.fn().mockResolvedValue(user)),
            });
            const req = bearer('eyJ.jwt');
            const next = jest.fn();

            await auth.requireAuthentication(req, response(), next);

            expect(req.user).toBe(user);
            expect(next).toHaveBeenCalledWith();
        });

        test('should try each authentication that accepts access tokens', async () => {
            const second = jest.fn().mockResolvedValue({ username: 'svc' });
            withAuthentications({
                first: accessTokenAuth(jest.fn().mockResolvedValue(undefined)),
                second: accessTokenAuth(second),
            });
            const next = jest.fn();

            await auth.requireAuthentication(
                bearer('eyJ.jwt'),
                response(),
                next,
            );

            expect(second).toHaveBeenCalledWith('eyJ.jwt');
            expect(next).toHaveBeenCalledWith();
        });

        test('should reject an invalid access token with 401', async () => {
            withAuthentications({
                oidc: accessTokenAuth(jest.fn().mockResolvedValue(undefined)),
            });
            const res = response();
            const next = jest.fn();

            await auth.requireAuthentication(bearer('eyJ.jwt'), res, next);

            expect(res.set).toHaveBeenCalledWith(
                'WWW-Authenticate',
                'Bearer error="invalid_token"',
            );
            expect(res.status).toHaveBeenCalledWith(401);
            expect(next).not.toHaveBeenCalled();
        });

        test('should pass verification errors to the error handler', async () => {
            const error = new Error('store unavailable');
            withAuthentications({
                oidc: accessTokenAuth(jest.fn().mockRejectedValue(error)),
            });
            const next = jest.fn();

            await auth.requireAuthentication(
                bearer('eyJ.jwt'),
                response(),
                next,
            );

            expect(next).toHaveBeenCalledWith(error);
        });
    });

    test('getAllIds should return registered strategy ids', () => {
        const ids = auth.getAllIds();
        expect(ids).toContain('mockAuth');
    });

    describe('session secret', () => {
        test('should use the configured session secret', () => {
            wudEnvVars.WUD_AUTH_SESSION_SECRET = 'a'.repeat(32);

            expect(auth.getSessionSecretKey()).toBe('a'.repeat(32));
        });

        test('should reject an empty configured session secret', () => {
            wudEnvVars.WUD_AUTH_SESSION_SECRET = '   ';

            expect(() => auth.getSessionSecretKey()).toThrow(
                'WUD_AUTH_SESSION_SECRET must be a non-empty value',
            );
        });

        test('should reject a configured session secret shorter than 32 characters', () => {
            wudEnvVars.WUD_AUTH_SESSION_SECRET = 'a'.repeat(31);

            expect(() => auth.getSessionSecretKey()).toThrow(
                'WUD_AUTH_SESSION_SECRET must be a non-empty value of at least 32 characters',
            );
        });

        test('should reject a short configured session secret padded with whitespace', () => {
            wudEnvVars.WUD_AUTH_SESSION_SECRET = `${'a'.repeat(31)} `;

            expect(() => auth.getSessionSecretKey()).toThrow(
                'WUD_AUTH_SESSION_SECRET must be a non-empty value of at least 32 characters',
            );
        });

        test('should fall back to the version and MAC-bound secret when unset', () => {
            expect(auth.getSessionSecretKey()).toBe(
                '12345678-1234-5678-1234-567812345678',
            );
            expect(configuration.getVersion).toHaveBeenCalled();
        });
    });

    describe('passport serializeUser and deserializeUser', () => {
        test('serializeUser should serialize user to JSON string', () => {
            const done = jest.fn();
            serializeUserFn({ id: 'u1', username: 'alice' }, done);
            expect(done).toHaveBeenCalledWith(
                null,
                JSON.stringify({ id: 'u1', username: 'alice' }),
            );
        });

        test('deserializeUser should return user when found in database', async () => {
            (getUserById as jest.Mock).mockResolvedValue({
                id: 'u1',
                username: 'alice',
                role: 'admin',
                provider: 'local',
                preferences: { theme: 'dark' },
            });

            const done = jest.fn();
            await deserializeUserFn(
                JSON.stringify({ id: 'u1', username: 'stale-name' }),
                done,
            );

            expect(getUserById).toHaveBeenCalledWith('u1');
            expect(done).toHaveBeenCalledWith(null, {
                id: 'u1',
                username: 'alice',
                role: 'admin',
                provider: 'local',
                preferences: { theme: 'dark' },
            });
        });

        test('deserializeUser should reject with false when user was deleted (GHSA-gwmj-qqhx-pr5c)', async () => {
            (getUserById as jest.Mock).mockResolvedValue(undefined);

            const done = jest.fn();
            await deserializeUserFn(
                JSON.stringify({
                    id: 'u-deleted',
                    username: 'deleted',
                    role: 'admin',
                }),
                done,
            );

            expect(getUserById).toHaveBeenCalledWith('u-deleted');
            expect(done).toHaveBeenCalledWith(null, false);
        });

        test('deserializeUser should reject with false when id is missing', async () => {
            const done = jest.fn();
            await deserializeUserFn(
                JSON.stringify({ username: 'missing-id', role: 'admin' }),
                done,
            );

            expect(getUserById).not.toHaveBeenCalled();
            expect(done).toHaveBeenCalledWith(null, false);
        });

        test('deserializeUser should reject with false when serialized object is empty', async () => {
            const done = jest.fn();
            await deserializeUserFn(JSON.stringify({}), done);

            expect(getUserById).not.toHaveBeenCalled();
            expect(done).toHaveBeenCalledWith(null, false);
        });

        test('deserializeUser should reject with false when serialized value is null', async () => {
            const done = jest.fn();
            await deserializeUserFn(JSON.stringify(null), done);

            expect(getUserById).not.toHaveBeenCalled();
            expect(done).toHaveBeenCalledWith(null, false);
        });

        test('deserializeUser should accept object input if not stringified', async () => {
            (getUserById as jest.Mock).mockResolvedValue({
                id: 'u2',
                username: 'bob',
                role: 'ro',
                provider: 'oidc',
                preferences: null,
            });

            const done = jest.fn();
            await deserializeUserFn({ id: 'u2' }, done);

            expect(getUserById).toHaveBeenCalledWith('u2');
            expect(done).toHaveBeenCalledWith(null, {
                id: 'u2',
                username: 'bob',
                role: 'ro',
                provider: 'oidc',
                preferences: null,
            });
        });

        test('deserializeUser should pass syntax error when JSON is invalid', async () => {
            const done = jest.fn();
            await deserializeUserFn('not-valid-json-{', done);

            expect(done).toHaveBeenCalledWith(expect.any(SyntaxError));
        });

        test('deserializeUser should pass error when getUserById throws', async () => {
            (getUserById as jest.Mock).mockRejectedValue(
                new Error('DB failure'),
            );

            const done = jest.fn();
            await deserializeUserFn(JSON.stringify({ id: 'u1' }), done);

            expect(done).toHaveBeenCalledWith(expect.any(Error));
        });
    });

    describe('rotateSession', () => {
        const sessionUser: auth.SessionUser = {
            id: 'u1',
            username: 'alice',
            role: 'admin',
            provider: 'local',
            preferences: { theme: 'dark' },
        };

        test('should return undefined when request uses API token', async () => {
            const req = {
                user: { id: 'u1', token: { id: 'tok1' } },
                session: {},
                sessionID: 'sid-1',
            } as unknown as express.Request;

            expect(await auth.rotateSession(req, sessionUser)).toBeUndefined();
        });

        test('should return undefined when request has no session', async () => {
            const req = {
                user: { id: 'u1' },
            } as unknown as express.Request;

            expect(await auth.rotateSession(req, sessionUser)).toBeUndefined();
        });

        test('should rotate session via req.login and return new sessionID', async () => {
            const req: any = {
                user: { id: 'u1' },
                session: {},
                sessionID: 'sid-old',
                login: jest.fn((_user, cb) => {
                    req.sessionID = 'sid-new';
                    cb(null);
                }),
            };

            const newSid = await auth.rotateSession(req, sessionUser);
            expect(req.login).toHaveBeenCalledWith(
                sessionUser,
                expect.any(Function),
            );
            expect(newSid).toBe('sid-new');
        });

        test('should reject when req.login fails', async () => {
            const req: any = {
                user: { id: 'u1' },
                session: {},
                sessionID: 'sid-old',
                login: jest.fn((_user, cb) => cb(new Error('login error'))),
            };

            await expect(auth.rotateSession(req, sessionUser)).rejects.toThrow(
                'login error',
            );
        });

        test('should fall back to session.regenerate and session.save when req.login is absent', async () => {
            const saveMock = jest.fn((cb) => cb(null));
            const req: any = {
                user: { id: 'u1' },
                sessionID: 'sid-old',
                session: {
                    regenerate: jest.fn((cb) => {
                        req.sessionID = 'sid-regen';
                        req.session = { save: saveMock };
                        cb(null);
                    }),
                },
            };

            const newSid = await auth.rotateSession(req, sessionUser);
            expect(newSid).toBe('sid-regen');
            expect(req.session.passport).toEqual({
                user: JSON.stringify(sessionUser),
            });
            expect(saveMock).toHaveBeenCalled();
        });

        test('should return current sessionID if neither req.login nor regenerate exists', async () => {
            const req: any = {
                user: { id: 'u1' },
                sessionID: 'sid-plain',
                session: {},
            };

            expect(await auth.rotateSession(req, sessionUser)).toBe(
                'sid-plain',
            );
        });
    });
});
