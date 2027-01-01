import { Request, Response } from 'express';
import passport from 'passport';
import * as apiAuth from '../api/auth';
import {
    hasMcpScope,
    McpRequest,
    requireMcpAuthentication,
    validateOrigin,
} from './auth';
import { McpAuthenticatedUser } from './types';

function createMockRes() {
    const headers: Record<string, string> = {};
    const res = {
        statusCode: 200,
        body: undefined as unknown,
        status: jest.fn(function (this: any, code: number) {
            this.statusCode = code;
            return this;
        }),
        set: jest.fn(function (this: any, key: string, val: string) {
            headers[key.toLowerCase()] = val;
            return this;
        }),
        send: jest.fn(function (this: any, payload: unknown) {
            this.body = payload;
            return this;
        }),
        headers,
    };
    return res as unknown as Response & {
        statusCode: number;
        body: string;
        headers: Record<string, string>;
    };
}

describe('MCP auth', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('hasMcpScope', () => {
        test('rejects undefined user or missing role', () => {
            expect(hasMcpScope(undefined, 'read')).toBe(false);
            expect(
                hasMcpScope({ username: 'u', role: '' as any }, 'read'),
            ).toBe(false);
        });

        test('allows admin, rw, and ro for read without token', () => {
            expect(hasMcpScope({ username: 'a', role: 'admin' }, 'read')).toBe(
                true,
            );
            expect(hasMcpScope({ username: 'b', role: 'rw' }, 'read')).toBe(
                true,
            );
            expect(hasMcpScope({ username: 'c', role: 'ro' }, 'read')).toBe(
                true,
            );
        });

        test('enforces write roles without token', () => {
            expect(hasMcpScope({ username: 'a', role: 'admin' }, 'write')).toBe(
                true,
            );
            expect(hasMcpScope({ username: 'b', role: 'rw' }, 'write')).toBe(
                true,
            );
            expect(hasMcpScope({ username: 'c', role: 'ro' }, 'write')).toBe(
                false,
            );
        });

        test('enforces API token scopes', () => {
            const readTokenUser: McpAuthenticatedUser = {
                username: 'a',
                role: 'admin',
                token: { id: 't1', scopes: ['read'] },
            };
            const writeTokenUser: McpAuthenticatedUser = {
                username: 'a',
                role: 'admin',
                token: { id: 't2', scopes: ['write'] },
            };
            const emptyTokenUser: McpAuthenticatedUser = {
                username: 'a',
                role: 'admin',
                token: { id: 't3', scopes: [] },
            };

            expect(hasMcpScope(readTokenUser, 'read')).toBe(true);
            expect(hasMcpScope(readTokenUser, 'write')).toBe(false);
            expect(hasMcpScope(writeTokenUser, 'read')).toBe(true);
            expect(hasMcpScope(writeTokenUser, 'write')).toBe(true);
            expect(hasMcpScope(emptyTokenUser, 'read')).toBe(false);
            expect(hasMcpScope(emptyTokenUser, 'write')).toBe(false);
        });
    });

    describe('validateOrigin', () => {
        function createOriginReq(
            origin?: string,
            protocol = 'http',
            host = 'localhost:3000',
        ): Request {
            return {
                protocol,
                get: (header: string) => {
                    const lower = header.toLowerCase();
                    if (lower === 'origin') return origin;
                    if (lower === 'host') return host;
                    return undefined;
                },
            } as unknown as Request;
        }

        test('allows requests without Origin header', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin([])(createOriginReq(undefined), res, next);
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('allows same-origin requests', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin([])(
                createOriginReq('http://localhost:3000/'),
                res,
                next,
            );
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('allows wildcard allowlist', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin(['*'])(
                createOriginReq('https://evil.example.com'),
                res,
                next,
            );
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('allows exact allowlisted origin', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin(['https://app.example.com'])(
                createOriginReq('https://app.example.com/'),
                res,
                next,
            );
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('allows mixed-case Origin header matching lowercase allowlist entry', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin(['https://app.example.com'])(
                createOriginReq('HTTPS://App.Example.COM/'),
                res,
                next,
            );
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('allows lowercase Origin header matching mixed-case allowlist entry', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin(['HTTPS://App.Example.COM/'])(
                createOriginReq('https://app.example.com'),
                res,
                next,
            );
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('rejects disallowed cross-origin request with 403', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin(['https://app.example.com'])(
                createOriginReq('https://other.example.com'),
                res,
                next,
            );
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(403);
            expect(JSON.parse(res.body)).toEqual({
                error: 'Forbidden',
                message: 'Origin not allowed',
            });
        });

        test('rejects non-matching mixed-case origin with 403', () => {
            const next = jest.fn();
            const res = createMockRes();
            validateOrigin(['HTTPS://App.Example.COM'])(
                createOriginReq('HTTPS://Other.Example.COM'),
                res,
                next,
            );
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(403);
            expect(JSON.parse(res.body)).toEqual({
                error: 'Forbidden',
                message: 'Origin not allowed',
            });
        });
    });

    describe('requireMcpAuthentication', () => {
        test('unconditionally clears req.user and rejects cookie-only session', () => {
            const req = {
                headers: { cookie: 'connect.sid=s%3Aabc' },
                user: { id: 'u1', username: 'admin', role: 'admin' },
            } as unknown as McpRequest;
            const res = createMockRes();
            const next = jest.fn();

            requireMcpAuthentication(req, res, next);

            expect(req.user).toBeUndefined();
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
        });

        test('rejects empty Bearer token and unsupported scheme', () => {
            const next = jest.fn();
            const res1 = createMockRes();
            requireMcpAuthentication(
                {
                    headers: { authorization: 'Bearer   ' },
                } as unknown as Request,
                res1,
                next,
            );
            expect(res1.statusCode).toBe(401);

            const res2 = createMockRes();
            requireMcpAuthentication(
                {
                    headers: { authorization: 'Digest foo' },
                } as unknown as Request,
                res2,
                next,
            );
            expect(res2.statusCode).toBe(401);
        });

        test('authenticates Bearer wud_* via bearer strategy with session: false', () => {
            const user: McpAuthenticatedUser = {
                id: 'u1',
                username: 'reader',
                role: 'ro',
                token: { id: 'tok1', scopes: ['read'] },
            };
            const authSpy = jest
                .spyOn(passport, 'authenticate')
                .mockImplementation((_strategy, _options, callback: any) => {
                    return (_req: any, _res: any, _next: any) => {
                        callback(null, user);
                    };
                });

            const req = {
                headers: { authorization: 'Bearer wud_secret123' },
            } as unknown as McpRequest;
            const res = createMockRes();
            const next = jest.fn();

            requireMcpAuthentication(req, res, next);

            expect(authSpy).toHaveBeenCalledWith(
                'bearer',
                { session: false },
                expect.any(Function),
            );
            expect(req.user).toEqual(user);
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('rejects OIDC Bearer tokens even when OIDC strategies are registered', () => {
            jest.spyOn(apiAuth, 'getAllIds').mockReturnValue([
                'basic.local',
                'oidc.authelia',
            ]);
            const authSpy = jest.spyOn(passport, 'authenticate');

            const req = {
                headers: { authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.jwt' },
            } as unknown as McpRequest;
            const res = createMockRes();
            const next = jest.fn();

            requireMcpAuthentication(req, res, next);

            expect(authSpy).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
            expect(next).not.toHaveBeenCalled();
        });

        test('rejects malformed Authorization headers such as X Bearer <token>', () => {
            jest.spyOn(apiAuth, 'getAllIds').mockReturnValue([
                'basic.local',
                'oidc.authelia',
            ]);
            const authSpy = jest.spyOn(passport, 'authenticate');

            const res = createMockRes();
            const next = jest.fn();

            requireMcpAuthentication(
                {
                    headers: {
                        authorization: 'X Bearer eyJhbGciOiJSUzI1NiJ9.jwt',
                    },
                } as unknown as Request,
                res,
                next,
            );
            expect(authSpy).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
            expect(next).not.toHaveBeenCalled();
        });

        test('authenticates Basic credentials when basic strategy is registered', () => {
            jest.spyOn(apiAuth, 'getAllIds').mockReturnValue(['basic.local']);
            const user: McpAuthenticatedUser = {
                id: 'u3',
                username: 'admin',
                role: 'admin',
            };
            const authSpy = jest
                .spyOn(passport, 'authenticate')
                .mockImplementation((_strategy, _options, callback: any) => {
                    return () => callback(null, user);
                });

            const req = {
                headers: { authorization: 'Basic YWRtaW46cGFzcw==' },
            } as unknown as McpRequest;
            const res = createMockRes();
            const next = jest.fn();

            requireMcpAuthentication(req, res, next);

            expect(authSpy).toHaveBeenCalledWith(
                ['basic.local'],
                { session: false },
                expect.any(Function),
            );
            expect(next).toHaveBeenCalledTimes(1);
        });

        test('rejects Basic credentials when no basic strategy is registered', () => {
            jest.spyOn(apiAuth, 'getAllIds').mockReturnValue(['oidc.keycloak']);
            const res = createMockRes();
            const next = jest.fn();

            requireMcpAuthentication(
                {
                    headers: { authorization: 'Basic YWRtaW46cGFzcw==' },
                } as unknown as Request,
                res,
                next,
            );
            expect(res.statusCode).toBe(401);
        });

        test('returns 401 on passport error or false user and 403 on insufficient scope', () => {
            jest.spyOn(passport, 'authenticate').mockImplementationOnce(
                (_s, _o, cb: any) => () => cb(new Error('boom'), false),
            );
            const resErr = createMockRes();
            requireMcpAuthentication(
                {
                    headers: { authorization: 'Bearer wud_abc' },
                } as unknown as Request,
                resErr,
                jest.fn(),
            );
            expect(resErr.statusCode).toBe(401);

            jest.spyOn(passport, 'authenticate').mockImplementationOnce(
                (_s, _o, cb: any) => () => cb(null, false),
            );
            const resFalse = createMockRes();
            requireMcpAuthentication(
                {
                    headers: { authorization: 'Bearer wud_abc' },
                } as unknown as Request,
                resFalse,
                jest.fn(),
            );
            expect(resFalse.statusCode).toBe(401);

            jest.spyOn(passport, 'authenticate').mockImplementationOnce(
                (_s, _o, cb: any) => () =>
                    cb(null, {
                        username: 'u',
                        role: 'ro',
                        token: { id: 't', scopes: [] },
                    }),
            );
            const resForbidden = createMockRes();
            requireMcpAuthentication(
                {
                    headers: { authorization: 'Bearer wud_abc' },
                } as unknown as Request,
                resForbidden,
                jest.fn(),
            );
            expect(resForbidden.statusCode).toBe(403);
        });
    });
});
