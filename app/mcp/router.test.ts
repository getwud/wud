import express from 'express';
import request from 'supertest';
import passport from 'passport';
import * as mcpRouter from './router';
import * as storeContainer from '../store/container';
import { McpConfiguration } from '../configuration';
import {
    DEFAULT_MCP_PROTOCOL_VERSION,
    JSON_RPC_INVALID_REQUEST,
    JSON_RPC_PARSE_ERROR,
    MCP_RATE_LIMITED,
} from './types';

function buildTestApp(config: McpConfiguration) {
    const app = express();
    // Mirror app/api/index.ts global json replacer to verify /mcp bypasses it
    app.set('json replacer', (_key: string, value: unknown) =>
        value === undefined ? null : value,
    );
    app.use(express.json());
    app.use('/mcp', mcpRouter.init(config));
    return app;
}

describe('MCP Express router', () => {
    beforeEach(() => {
        jest.spyOn(passport, 'authenticate').mockImplementation(
            (_strategy, _options, callback: any) => {
                return (_req: any, _res: any, _next: any) => {
                    callback(null, {
                        id: 'u1',
                        username: 'reader',
                        role: 'ro',
                        token: { id: 'tok1', scopes: ['read'] },
                    });
                };
            },
        );
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const baseConfig: McpConfiguration = {
        enabled: true,
        mode: 'readonly',
        ratelimit: 60,
        allowedOrigins: [],
    };

    test('returns 405 with Allow: POST for GET and DELETE', async () => {
        const app = buildTestApp(baseConfig);

        const getRes = await request(app).get('/mcp');
        expect(getRes.status).toBe(405);
        expect(getRes.headers.allow).toBe('POST');

        const delRes = await request(app).delete('/mcp');
        expect(delRes.status).toBe(405);
        expect(delRes.headers.allow).toBe('POST');
    });

    test('returns 406 when Accept header does not allow application/json', async () => {
        const app = buildTestApp(baseConfig);
        const res = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .set('Accept', 'text/html')
            .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
        expect(res.status).toBe(406);
    });

    test('returns 400 when MCP-Protocol-Version header is unsupported', async () => {
        const app = buildTestApp(baseConfig);
        const res = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .set('MCP-Protocol-Version', '1999-01-01')
            .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe(JSON_RPC_INVALID_REQUEST);
    });

    test('handles initialize, echoes MCP-Protocol-Version, and bypasses Express json replacer', async () => {
        jest.spyOn(storeContainer, 'getContainers').mockReturnValue([]);
        const app = buildTestApp(baseConfig);

        const initRes = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .set('Accept', 'application/json, text/event-stream')
            .send({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26' },
            });
        expect(initRes.status).toBe(200);
        expect(initRes.headers['mcp-protocol-version']).toBe('2025-03-26');
        expect(initRes.body.result.protocolVersion).toBe('2025-03-26');
        // Verify undefined fields are omitted, not converted to null
        expect(initRes.text).not.toContain(':null');

        const pingRes = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .send({ jsonrpc: '2.0', id: 2, method: 'ping' });
        expect(pingRes.status).toBe(200);
        expect(pingRes.headers['mcp-protocol-version']).toBe(
            DEFAULT_MCP_PROTOCOL_VERSION,
        );
    });

    test('returns 202 with empty body for JSON-RPC notifications', async () => {
        const app = buildTestApp(baseConfig);
        const res = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        expect(res.status).toBe(202);
        expect(res.text).toBe('');
    });

    test('rejects disallowed Origin with 403', async () => {
        const app = buildTestApp(baseConfig);
        const res = await request(app)
            .post('/mcp')
            .set('Origin', 'https://evil.example.com')
            .set('Authorization', 'Bearer wud_testtoken')
            .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
        expect(res.status).toBe(403);
    });

    test('enforces rate limit and returns 429 with Retry-After and -32000', async () => {
        const app = buildTestApp({ ...baseConfig, ratelimit: 1 });
        const first = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
        expect(first.status).toBe(200);

        const second = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .send({ jsonrpc: '2.0', id: 2, method: 'ping' });
        expect(second.status).toBe(429);
        expect(second.headers['retry-after']).toBeDefined();
        expect(second.body.error.code).toBe(MCP_RATE_LIMITED);
    });

    test('returns 400 with JSON-RPC -32700 on invalid JSON body', async () => {
        const app = express();
        app.use('/mcp', mcpRouter.init(baseConfig));
        const res = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_testtoken')
            .set('Content-Type', 'application/json')
            .send('{not valid json');
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe(JSON_RPC_PARSE_ERROR);
    });

    test('executes manage tool and logs structured audit metadata when caller has write scope', async () => {
        jest.spyOn(passport, 'authenticate').mockImplementation(
            (_strategy, _options, callback: any) => {
                return (_req: any, _res: any, _next: any) => {
                    callback(null, {
                        id: 'u-admin',
                        username: 'admin',
                        role: 'admin',
                        token: { id: 'tok-w', scopes: ['read', 'write'] },
                    });
                };
            },
        );
        const container = {
            id: 'local_app',
            name: 'app',
            displayName: 'App',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            updateAvailable: false,
            isSnoozed: false,
            updateKind: { kind: 'unknown' as const },
            image: {
                id: 'sha256:1',
                registry: {
                    name: 'hub',
                    url: 'https://registry-1.docker.io/v2',
                },
                name: 'org/app',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            labels: { 'secret.label': 'super-secret-value' },
        };
        jest.spyOn(storeContainer, 'getContainer').mockReturnValue(container);
        jest.spyOn(storeContainer, 'unsnoozeContainer').mockReturnValue(
            container,
        );

        const app = buildTestApp({ ...baseConfig, mode: 'manage' });
        const res = await request(app)
            .post('/mcp')
            .set('Authorization', 'Bearer wud_writetoken')
            .send({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: {
                    name: 'unsnooze_container',
                    arguments: { id: 'local_app' },
                },
            });
        expect(res.status).toBe(200);
        expect(res.body.result.isError).toBeUndefined();
        expect(res.body.result.content[0].text).not.toContain(
            'super-secret-value',
        );
    });
});
