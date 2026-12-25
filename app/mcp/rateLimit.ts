import { NextFunction, Request, RequestHandler, Response } from 'express';
import { McpRequest } from './auth';
import { JsonRpcId, MCP_RATE_LIMITED } from './types';

export const DEFAULT_WINDOW_MS = 60_000;
export const MAX_ENTRIES = 10_000;

interface RateLimitEntry {
    count: number;
    resetAt: number;
}

export interface RateLimitCheckResult {
    allowed: boolean;
    remaining: number;
    retryAfterSeconds: number;
}

/**
 * Bounded in-memory fixed-window rate limiter for MCP requests.
 */
export class McpRateLimiter {
    private readonly limit: number;
    private readonly windowMs: number;
    private readonly maxEntries: number;
    private readonly entries = new Map<string, RateLimitEntry>();

    constructor(
        limit: number,
        windowMs: number = DEFAULT_WINDOW_MS,
        maxEntries: number = MAX_ENTRIES,
    ) {
        this.limit = limit;
        this.windowMs = windowMs;
        this.maxEntries = maxEntries;
    }

    public check(key: string, now: number = Date.now()): RateLimitCheckResult {
        if (this.limit <= 0) {
            return {
                allowed: true,
                remaining: Number.MAX_SAFE_INTEGER,
                retryAfterSeconds: 0,
            };
        }

        const existing = this.entries.get(key);
        if (!existing || now >= existing.resetAt) {
            this.pruneIfNeeded(now);
            this.entries.set(key, {
                count: 1,
                resetAt: now + this.windowMs,
            });
            return {
                allowed: true,
                remaining: Math.max(0, this.limit - 1),
                retryAfterSeconds: 0,
            };
        }

        if (existing.count >= this.limit) {
            const retryAfterMs = Math.max(0, existing.resetAt - now);
            return {
                allowed: false,
                remaining: 0,
                retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
            };
        }

        existing.count += 1;
        return {
            allowed: true,
            remaining: Math.max(0, this.limit - existing.count),
            retryAfterSeconds: 0,
        };
    }

    public size(): number {
        return this.entries.size;
    }

    public clear(): void {
        this.entries.clear();
    }

    private pruneIfNeeded(now: number): void {
        if (this.entries.size < this.maxEntries) {
            return;
        }
        for (const [entryKey, entry] of this.entries.entries()) {
            if (now >= entry.resetAt) {
                this.entries.delete(entryKey);
            }
        }
        while (this.entries.size >= this.maxEntries) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            this.entries.delete(oldestKey);
        }
    }
}

export function resolveRateLimitKey(req: Request): string {
    const user = (req as McpRequest).user;
    if (user?.token?.id) {
        return `token:${user.token.id}`;
    }
    if (user?.id) {
        return `user:${user.id}`;
    }
    return `ip:${req.ip || 'unknown'}`;
}

function extractRequestId(body: unknown): JsonRpcId {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
        const candidate = (body as { id?: unknown }).id;
        if (typeof candidate === 'string' || typeof candidate === 'number') {
            return candidate;
        }
    }
    return null;
}

/**
 * Create an Express middleware enforcing the MCP rate limit post-authentication.
 */
export function createMcpRateLimitMiddleware(
    limit: number,
    windowMs: number = DEFAULT_WINDOW_MS,
): { middleware: RequestHandler; limiter: McpRateLimiter } {
    const limiter = new McpRateLimiter(limit, windowMs);

    const middleware: RequestHandler = (
        req: Request,
        res: Response,
        next: NextFunction,
    ): void => {
        if (limit <= 0) {
            next();
            return;
        }

        const key = resolveRateLimitKey(req);
        const result = limiter.check(key);
        if (!result.allowed) {
            res.status(429)
                .set('Content-Type', 'application/json')
                .set('Retry-After', String(result.retryAfterSeconds))
                .send(
                    JSON.stringify({
                        jsonrpc: '2.0',
                        id: extractRequestId(req.body),
                        error: {
                            code: MCP_RATE_LIMITED,
                            message: `Rate limit exceeded. Retry after ${result.retryAfterSeconds}s.`,
                        },
                    }),
                );
            return;
        }

        next();
    };

    return { middleware, limiter };
}
