import { Request, Response } from 'express';
import {
    createMcpRateLimitMiddleware,
    McpRateLimiter,
    resolveRateLimitKey,
} from './rateLimit';
import { MCP_RATE_LIMITED } from './types';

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

describe('MCP rateLimit', () => {
    test('allows requests up to limit and blocks subsequent ones until window resets', () => {
        const limiter = new McpRateLimiter(2, 60_000, 100);
        const t0 = 1_000_000;

        expect(limiter.check('token:1', t0)).toEqual({
            allowed: true,
            remaining: 1,
            retryAfterSeconds: 0,
        });
        expect(limiter.check('token:1', t0 + 1000)).toEqual({
            allowed: true,
            remaining: 0,
            retryAfterSeconds: 0,
        });

        const blocked = limiter.check('token:1', t0 + 2000);
        expect(blocked.allowed).toBe(false);
        expect(blocked.remaining).toBe(0);
        expect(blocked.retryAfterSeconds).toBe(58);

        // After window expires
        const afterReset = limiter.check('token:1', t0 + 60_000);
        expect(afterReset.allowed).toBe(true);
        expect(afterReset.remaining).toBe(1);
    });

    test('disables limiting when limit is 0', () => {
        const limiter = new McpRateLimiter(0);
        for (let i = 0; i < 10; i++) {
            expect(limiter.check('token:1').allowed).toBe(true);
        }
        expect(limiter.size()).toBe(0);
    });

    test('bounds entries at maxEntries by pruning expired and oldest entries', () => {
        const limiter = new McpRateLimiter(5, 1000, 3);
        const t0 = 10_000;
        limiter.check('k1', t0);
        limiter.check('k2', t0);
        limiter.check('k3', t0);
        expect(limiter.size()).toBe(3);

        // Adding k4 before expiry evicts oldest (k1)
        limiter.check('k4', t0 + 100);
        expect(limiter.size()).toBe(3);

        // Adding k5 after expiry prunes all expired entries
        limiter.check('k5', t0 + 2000);
        expect(limiter.size()).toBe(1);

        limiter.clear();
        expect(limiter.size()).toBe(0);
    });

    test('resolveRateLimitKey prefers token, then user, then ip', () => {
        expect(
            resolveRateLimitKey({
                user: { id: 'u1', token: { id: 't1' } },
                ip: '127.0.0.1',
            } as unknown as Request),
        ).toBe('token:t1');

        expect(
            resolveRateLimitKey({
                user: { id: 'u1' },
                ip: '127.0.0.1',
            } as unknown as Request),
        ).toBe('user:u1');

        expect(
            resolveRateLimitKey({
                ip: '10.0.0.1',
            } as unknown as Request),
        ).toBe('ip:10.0.0.1');

        expect(resolveRateLimitKey({} as unknown as Request)).toBe(
            'ip:unknown',
        );
    });

    test('middleware returns 429 with Retry-After and JSON-RPC -32000 when exceeded', () => {
        const { middleware } = createMcpRateLimitMiddleware(1, 60_000);
        const req = {
            user: { id: 'u1', token: { id: 't1' } },
            body: { jsonrpc: '2.0', id: 42, method: 'ping' },
        } as unknown as Request;

        const next1 = jest.fn();
        middleware(req, createMockRes(), next1);
        expect(next1).toHaveBeenCalledTimes(1);

        const next2 = jest.fn();
        const res2 = createMockRes();
        middleware(req, res2, next2);
        expect(next2).not.toHaveBeenCalled();
        expect(res2.statusCode).toBe(429);
        expect(Number(res2.headers['retry-after'])).toBeGreaterThanOrEqual(1);
        expect(JSON.parse(res2.body)).toEqual({
            jsonrpc: '2.0',
            id: 42,
            error: {
                code: MCP_RATE_LIMITED,
                message: expect.stringContaining('Rate limit exceeded'),
            },
        });
    });

    test('middleware passes through when limit is 0', () => {
        const { middleware } = createMcpRateLimitMiddleware(0);
        const next = jest.fn();
        middleware({} as Request, createMockRes(), next);
        expect(next).toHaveBeenCalledTimes(1);
    });
});
