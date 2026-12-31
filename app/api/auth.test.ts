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

    test('GET /auth/user should enforce API token read scope', async () => {
        const passport = require('passport');

        (passport.initialize as jest.Mock).mockImplementationOnce(
            () => (req: any, _res: any, next: any) => {
                req.isAuthenticated = () => true;
                req.user = {
                    username: 'testuser',
                    role: 'ro',
                    token: { scopes: [] },
                };
                next();
            },
        );
        const unscopedApp = express();
        unscopedApp.use(express.json());
        auth.init(unscopedApp);

        const forbiddenRes = await request(unscopedApp).get('/auth/user');
        expect(forbiddenRes.status).toBe(403);
        expect(forbiddenRes.body.error).toMatch(/missing read scope/);

        (passport.initialize as jest.Mock).mockImplementationOnce(
            () => (req: any, _res: any, next: any) => {
                req.isAuthenticated = () => true;
                req.user = {
                    username: 'testuser',
                    role: 'ro',
                    token: { scopes: ['read'] },
                };
                next();
            },
        );
        const readApp = express();
        readApp.use(express.json());
        auth.init(readApp);

        const allowedRes = await request(readApp).get('/auth/user');
        expect(allowedRes.status).toBe(200);
        expect(allowedRes.body).toEqual(
            expect.objectContaining({ username: 'testuser', role: 'ro' }),
        );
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
            const os = require('os');
            const spy = jest.spyOn(os, 'networkInterfaces').mockReturnValue({
                eth0: [
                    {
                        address: '192.168.1.10',
                        netmask: '255.255.255.0',
                        family: 'IPv4',
                        mac: '00:00:00:00:00:00',
                        internal: false,
                        cidr: '192.168.1.10/24',
                    },
                ],
            });
            try {
                expect(auth.getSessionSecretKey()).toBe(
                    'b4a45188-eae4-5cf4-84f4-964a0c1edfda',
                );
                expect(configuration.getVersion).toHaveBeenCalled();
            } finally {
                spy.mockRestore();
            }
        });

        test('uuidv5 matches RFC 4122 standard test vector byte-for-byte', () => {
            expect(
                auth.uuidv5(
                    'python.org',
                    '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
                ),
            ).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d');
            expect(
                auth.uuidv5(
                    'wud.1.0.0.00:00:00:00:00:00',
                    'dee41e92-5fc4-460e-beec-528c9ea7d760',
                ),
            ).toBe('b4a45188-eae4-5cf4-84f4-964a0c1edfda');
        });

        test('getMacAddress selects first non-internal non-zero MAC deterministically', () => {
            const os = require('os');
            const spy = jest.spyOn(os, 'networkInterfaces').mockReturnValue({
                lo: [
                    {
                        address: '127.0.0.1',
                        netmask: '255.0.0.0',
                        family: 'IPv4',
                        mac: '00:00:00:00:00:00',
                        internal: true,
                        cidr: '127.0.0.1/8',
                    },
                ],
                eth1: [
                    {
                        address: '10.0.0.2',
                        netmask: '255.255.255.0',
                        family: 'IPv4',
                        mac: 'aa:bb:cc:dd:ee:ff',
                        internal: false,
                        cidr: '10.0.0.2/24',
                    },
                ],
                eth0: [
                    {
                        address: '10.0.0.1',
                        netmask: '255.255.255.0',
                        family: 'IPv4',
                        mac: '11:22:33:44:55:66',
                        internal: false,
                        cidr: '10.0.0.1/24',
                    },
                ],
            });
            try {
                expect(auth.getMacAddress()).toBe('11:22:33:44:55:66');
            } finally {
                spy.mockRestore();
            }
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

    describe('BearerStrategy', () => {
        const makeStrategy = (verify: any) => {
            const strategy = new auth.BearerStrategy(verify);
            strategy.success = jest.fn();
            strategy.fail = jest.fn();
            strategy.error = jest.fn();
            return strategy;
        };

        test('should fail with 401 when authorization header is missing', () => {
            const verify = jest.fn();
            const strategy = makeStrategy(verify);
            strategy.authenticate({ headers: {} } as any);
            expect(strategy.fail).toHaveBeenCalledWith(401);
            expect(verify).not.toHaveBeenCalled();
        });

        test('should fail with 400 when authorization header is malformed', () => {
            const verify = jest.fn();
            const strategy = makeStrategy(verify);
            strategy.authenticate({
                headers: { authorization: 'Bearer' },
            } as any);
            expect(strategy.fail).toHaveBeenCalledWith(400);
            expect(verify).not.toHaveBeenCalled();
        });

        test('should fail with 401 when scheme is not Bearer or token is empty', () => {
            const verify = jest.fn();
            const strategy = makeStrategy(verify);
            strategy.authenticate({
                headers: { authorization: 'Basic dXNlcjpwYXNz' },
            } as any);
            expect(strategy.fail).toHaveBeenCalledWith(401);

            strategy.authenticate({
                headers: { authorization: 'Bearer ' },
            } as any);
            expect(strategy.fail).toHaveBeenCalledTimes(2);
            expect(verify).not.toHaveBeenCalled();
        });

        test('should succeed when verify returns a user', () => {
            const user = { id: 'u1', username: 'alice' };
            const strategy = makeStrategy((token: string, done: any) => {
                expect(token).toBe('my-secret-token');
                done(null, user);
            });
            strategy.authenticate({
                headers: { authorization: 'Bearer my-secret-token' },
            } as any);
            expect(strategy.success).toHaveBeenCalledWith(user);
        });

        test('should fail with 401 when verify returns false', () => {
            const strategy = makeStrategy((_token: string, done: any) => {
                done(null, false);
            });
            strategy.authenticate({
                headers: { authorization: 'bearer invalid-token' },
            } as any);
            expect(strategy.fail).toHaveBeenCalledWith(401);
        });

        test('should call error when verify passes an error', () => {
            const err = new Error('db failure');
            const strategy = makeStrategy((_token: string, done: any) => {
                done(err);
            });
            strategy.authenticate({
                headers: { authorization: 'Bearer some-token' },
            } as any);
            expect(strategy.error).toHaveBeenCalledWith(err);
        });

        test('should fail with 400 on malformed header with extra prefix like X Bearer <token>', () => {
            const verify = jest.fn();
            const strategy = makeStrategy(verify);
            strategy.authenticate({
                headers: {
                    authorization: 'X Bearer eyJhbGciOiJSUzI1NiJ9.jwt',
                },
            } as any);
            expect(strategy.fail).toHaveBeenCalledWith(400);
            expect(verify).not.toHaveBeenCalled();
        });
    });

    describe('requireAuthentication with OIDC and Bearer tokens', () => {
        test('should route Bearer Authorization headers strictly to bearer strategy', () => {
            const passport = require('passport');
            const authSpy = jest
                .spyOn(passport, 'authenticate')
                .mockReturnValue(jest.fn());

            const req = {
                isAuthenticated: () => false,
                headers: { authorization: 'Bearer wud_testtoken' },
            };
            const res = {};
            const next = jest.fn();

            auth.requireAuthentication(req, res, next);

            expect(authSpy).toHaveBeenCalledWith('bearer', { session: false });
        });

        test('should reject OIDC Bearer tokens and malformed X Bearer headers on protected routes', async () => {
            const passport = require('passport');
            const OidcStrategy =
                require('../authentications/providers/oidc/OidcStrategy').default;
            const log = require('../log').default;

            jest.restoreAllMocks();

            const testPassport = new passport.Passport();
            testPassport.use(
                'bearer',
                new auth.BearerStrategy(async (token, done) => {
                    if (token === 'wud_valid_token') {
                        return done(null, {
                            id: 'u1',
                            username: 'api-user',
                            role: 'ro',
                        });
                    }
                    return done(null, false);
                }),
            );
            testPassport.use('oidc.idp', new OidcStrategy(log));

            const testApp = express();
            testApp.use(testPassport.initialize());

            const protect: express.RequestHandler = (req, res, next) => {
                if (req.isAuthenticated()) {
                    return next();
                }
                const authHeader = req.headers?.authorization;
                if (
                    typeof authHeader === 'string' &&
                    /^Bearer\s+/i.test(authHeader)
                ) {
                    return testPassport.authenticate('bearer', {
                        session: false,
                    })(req, res, next);
                }
                return testPassport.authenticate(['oidc.idp'], {
                    session: false,
                })(req, res, next);
            };

            testApp.get('/api/protected', protect, (req, res) => {
                res.status(200).json({ user: req.user });
            });
            testApp.get('/auth/user', protect, (req, res) => {
                res.status(200).json({ user: req.user });
            });

            // Valid WUD API token succeeds
            const okRes = await request(testApp)
                .get('/api/protected')
                .set('Authorization', 'Bearer wud_valid_token');
            expect(okRes.status).toBe(200);

            // OIDC Bearer token is rejected on /api/* and /auth/*
            const oidcApiRes = await request(testApp)
                .get('/api/protected')
                .set('Authorization', 'Bearer eyJhbGciOiJSUzI1NiJ9.oidc');
            expect(oidcApiRes.status).toBe(401);

            const oidcAuthRes = await request(testApp)
                .get('/auth/user')
                .set('Authorization', 'Bearer eyJhbGciOiJSUzI1NiJ9.oidc');
            expect(oidcAuthRes.status).toBe(401);

            // Malformed X Bearer header is rejected on /api/* and /auth/*
            const malformedApiRes = await request(testApp)
                .get('/api/protected')
                .set('Authorization', 'X Bearer eyJhbGciOiJSUzI1NiJ9.oidc');
            expect(malformedApiRes.status).toBe(401);

            const malformedAuthRes = await request(testApp)
                .get('/auth/user')
                .set('Authorization', 'X Bearer eyJhbGciOiJSUzI1NiJ9.oidc');
            expect(malformedAuthRes.status).toBe(401);
        });
    });

    describe('session cookie attributes', () => {
        test('should set HttpOnly and SameSite=Lax on session cookie', async () => {
            const sessionApp = express();
            auth.init(sessionApp);
            sessionApp.get('/set-session', (req: any, res) => {
                req.session.initialized = true;
                res.sendStatus(200);
            });

            const res = await request(sessionApp).get('/set-session');
            expect(res.status).toBe(200);
            const setCookie = res.headers['set-cookie'];
            expect(setCookie).toBeDefined();
            const cookieHeader = Array.isArray(setCookie)
                ? setCookie.join('; ')
                : String(setCookie);
            expect(cookieHeader).toMatch(/HttpOnly/i);
            expect(cookieHeader).toMatch(/SameSite=Lax/i);
        });
    });

    describe('CSRF protection middleware', () => {
        function createCsrfApp(trustProxy = true) {
            const csrfApp = express();
            csrfApp.set('trust proxy', trustProxy);
            csrfApp.use(express.json());
            csrfApp.use(auth.requireCsrfProtection);
            csrfApp.get('/resource', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.head('/resource', (_req, res) => res.sendStatus(200));
            csrfApp.options('/resource', (_req, res) => res.sendStatus(204));
            csrfApp.post('/resource', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.put('/resource', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.delete('/resource', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.patch('/resource', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.post('/api/containers/watch', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.post('/api/containers/:id/snooze', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            csrfApp.post('/api/triggers/:type/:name', (_req, res) =>
                res.status(200).json({ ok: true }),
            );
            return csrfApp;
        }

        test.each(['get', 'head', 'options'] as const)(
            'should allow safe %s requests even with cross-site headers',
            async (method) => {
                const csrfApp = createCsrfApp();
                const res = await request(csrfApp)
                    [method]('/resource')
                    .set('Host', 'wud.example.com')
                    .set('Sec-Fetch-Site', 'cross-site')
                    .set('Origin', 'https://evil.example');
                expect(res.status).toBeLessThan(400);
            },
        );

        test.each(['post', 'put', 'delete', 'patch'] as const)(
            'should reject state-changing %s requests with Sec-Fetch-Site: cross-site',
            async (method) => {
                const csrfApp = createCsrfApp();
                const res = await request(csrfApp)
                    [method]('/resource')
                    .set('Host', 'wud.example.com')
                    .set('Sec-Fetch-Site', 'cross-site');
                expect(res.status).toBe(403);
                expect(res.body).toEqual({
                    error: 'Cross-site request forbidden',
                });
            },
        );

        test('should reject POST requests with Sec-Fetch-Site: same-site', async () => {
            const csrfApp = createCsrfApp();
            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Sec-Fetch-Site', 'same-site')
                .set('Origin', 'https://other.example.com');
            expect(res.status).toBe(403);
        });

        test('should allow POST requests with Sec-Fetch-Site: same-origin and matching Origin', async () => {
            const csrfApp = createCsrfApp();
            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Sec-Fetch-Site', 'same-origin')
                .set('Origin', 'https://wud.example.com');
            expect(res.status).toBe(200);
        });

        test('should allow POST requests with Sec-Fetch-Site: none', async () => {
            const csrfApp = createCsrfApp();
            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Sec-Fetch-Site', 'none');
            expect(res.status).toBe(200);
        });

        test('should reject POST requests with mismatched Origin header', async () => {
            const csrfApp = createCsrfApp();
            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Origin', 'https://attacker.example');
            expect(res.status).toBe(403);
        });

        test('should reject POST requests with null or malformed Origin header', async () => {
            const csrfApp = createCsrfApp();

            const nullOriginRes = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Origin', 'null');
            expect(nullOriginRes.status).toBe(403);

            const emptyOriginRes = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Origin', '');
            expect(emptyOriginRes.status).toBe(403);

            const nonHttpOriginRes = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Origin', 'ftp://wud.example.com');
            expect(nonHttpOriginRes.status).toBe(403);
        });

        test('should reject POST requests with mismatched Referer when Origin is absent', async () => {
            const csrfApp = createCsrfApp();
            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Referer', 'https://attacker.example/exploit.html');
            expect(res.status).toBe(403);
        });

        test('should allow POST requests with matching Referer when Origin is absent', async () => {
            const csrfApp = createCsrfApp();
            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Referer', 'https://wud.example.com/containers');
            expect(res.status).toBe(200);
        });

        test('should respect X-Forwarded-Host when trust proxy is enabled', async () => {
            const csrfApp = createCsrfApp(true);

            const matchingRes = await request(csrfApp)
                .post('/resource')
                .set('Host', '127.0.0.1:3000')
                .set('X-Forwarded-Host', 'wud.example.com:443, internal.proxy')
                .set('Origin', 'https://wud.example.com');
            expect(matchingRes.status).toBe(200);

            const mismatchRes = await request(csrfApp)
                .post('/resource')
                .set('Host', '127.0.0.1:3000')
                .set('X-Forwarded-Host', 'wud.example.com')
                .set('Origin', 'https://evil.example');
            expect(mismatchRes.status).toBe(403);
        });

        test('should ignore X-Forwarded-Host when trust proxy is disabled', async () => {
            const csrfApp = createCsrfApp(false);

            const res = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.internal:3000')
                .set('X-Forwarded-Host', 'evil.example')
                .set('Origin', 'https://evil.example');
            expect(res.status).toBe(403);
        });

        test('should allow non-cookie Authorization Bearer and Basic requests', async () => {
            const csrfApp = createCsrfApp();

            const bearerRes = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Authorization', 'Bearer wud_api_token_123')
                .set('Sec-Fetch-Site', 'cross-site')
                .set('Origin', 'https://cli-or-tool.example');
            expect(bearerRes.status).toBe(200);

            const basicRes = await request(csrfApp)
                .post('/resource')
                .set('Host', 'wud.example.com')
                .set('Authorization', 'Basic dXNlcjpwYXNz')
                .set('Sec-Fetch-Site', 'cross-site')
                .set('Origin', 'https://cli-or-tool.example');
            expect(basicRes.status).toBe(200);
        });

        test('should block cross-site body-less POST routes including logout, watch, snooze, and trigger', async () => {
            const csrfApp = createCsrfApp();

            for (const path of [
                '/api/containers/watch',
                '/api/containers/abc/snooze',
                '/api/triggers/docker/local',
            ]) {
                const blocked = await request(csrfApp)
                    .post(path)
                    .set('Host', 'wud.example.com')
                    .set('Sec-Fetch-Site', 'cross-site')
                    .set('Origin', 'https://attacker.example');
                expect(blocked.status).toBe(403);

                const allowed = await request(csrfApp)
                    .post(path)
                    .set('Host', 'wud.example.com')
                    .set('Sec-Fetch-Site', 'same-origin')
                    .set('Origin', 'https://wud.example.com');
                expect(allowed.status).toBe(200);
            }

            const blockedLogout = await request(app)
                .post('/auth/logout')
                .set('Host', 'wud.example.com')
                .set('Sec-Fetch-Site', 'cross-site')
                .set('Origin', 'https://attacker.example');
            expect(blockedLogout.status).toBe(403);

            const allowedLogout = await request(app)
                .post('/auth/logout')
                .set('Host', 'wud.example.com')
                .set('Sec-Fetch-Site', 'same-origin')
                .set('Origin', 'https://wud.example.com');
            expect(allowedLogout.status).toBe(200);
        });

        test('should reject when target host is missing or unparseable', () => {
            const res = {
                status: jest.fn().mockReturnThis(),
                json: jest.fn(),
            } as unknown as express.Response;
            const next = jest.fn();

            auth.requireCsrfProtection(
                {
                    method: 'POST',
                    headers: {
                        origin: 'https://wud.example.com',
                    },
                } as unknown as express.Request,
                res,
                next,
            );
            expect(res.status).toHaveBeenCalledWith(403);
            expect(next).not.toHaveBeenCalled();

            auth.requireCsrfProtection(
                {
                    method: 'POST',
                    headers: {
                        host: 'invalid host :::',
                        origin: 'https://wud.example.com',
                    },
                } as unknown as express.Request,
                res,
                next,
            );
            expect(res.status).toHaveBeenCalledTimes(2);
            expect(next).not.toHaveBeenCalled();
        });
    });
});
