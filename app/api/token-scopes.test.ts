import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';

type MockUser = {
    id: string;
    username: string;
    role: 'admin' | 'rw' | 'ro';
    token?: { scopes: unknown };
};

let currentUser: MockUser | undefined;

jest.mock('./auth', () => ({
    requireAuthentication: jest.fn(
        (
            req: Request & { user?: MockUser },
            _res: Response,
            next: NextFunction,
        ) => {
            req.user = currentUser;
            next();
        },
    ),
    requireCsrfProtection: jest.fn(
        (_req: Request, _res: Response, next: NextFunction) => {
            next();
        },
    ),
    rotateSession: jest.fn(),
    rotateAndRevokeOtherSessions: jest.fn(),
}));

jest.mock('../registry', () => ({
    getState: jest.fn(() => ({
        watcher: {},
        trigger: {},
        registry: {},
        authentication: {},
    })),
}));

jest.mock('../store', () => ({
    store: {
        getConfiguration: jest.fn(() => ({
            path: '/tmp',
            file: 'wud.sqlite',
        })),
    },
}));

jest.mock('../configuration', () => ({
    getVersion: jest.fn(() => '1.0.0'),
    getLogLevel: jest.fn(() => 'info'),
    getServerConfiguration: jest.fn(() => ({
        enabled: true,
        port: 3000,
    })),
    getStoreConfiguration: jest.fn(() => ({
        path: '/tmp',
        file: 'wud.sqlite',
    })),
    getAuthenticationConfigurations: jest.fn(() => ({})),
}));

import * as apiRouter from './api';

describe('API Token Scope Enforcement across /api read endpoints', () => {
    let app: express.Express;

    beforeAll(() => {
        app = express();
        app.use(express.json());
        app.use('/api', apiRouter.init());
    });

    afterEach(() => {
        apiRouter.close();
        currentUser = undefined;
    });

    const jsonReadEndpoints = [
        '/api/log',
        '/api/store',
        '/api/server',
        '/api/triggers',
        '/api/watchers',
        '/api/registries',
        '/api/authentications',
    ];

    test.each(jsonReadEndpoints)(
        'GET %s should reject API tokens with empty or invalid scopes with 403',
        async (endpoint) => {
            for (const scopes of [[], ['invalid']]) {
                currentUser = {
                    id: 'u1',
                    username: 'alice',
                    role: 'admin',
                    token: { scopes },
                };

                const res = await request(app).get(endpoint);
                expect(res.status).toBe(403);
                expect(res.body.error).toMatch(/missing read scope/);
            }
        },
    );

    test.each(jsonReadEndpoints)(
        'GET %s should allow API tokens with read or write scopes and session users',
        async (endpoint) => {
            for (const user of [
                {
                    id: 'u1',
                    username: 'alice',
                    role: 'admin' as const,
                    token: { scopes: ['read'] },
                },
                {
                    id: 'u1',
                    username: 'alice',
                    role: 'admin' as const,
                    token: { scopes: ['write'] },
                },
                {
                    id: 'u1',
                    username: 'alice',
                    role: 'admin' as const,
                },
            ]) {
                currentUser = user;
                const res = await request(app).get(endpoint);
                expect(res.status).toBe(200);
            }
        },
    );

    test('GET /api/events should reject API tokens with empty or invalid scopes with 403', async () => {
        for (const scopes of [[], ['invalid']]) {
            currentUser = {
                id: 'u1',
                username: 'alice',
                role: 'admin',
                token: { scopes },
            };

            const res = await request(app).get('/api/events');
            expect(res.status).toBe(403);
            expect(res.body.error).toMatch(/missing read scope/);
        }
    });

    test('GET /api/events should allow API token with read scope', async () => {
        currentUser = {
            id: 'u1',
            username: 'alice',
            role: 'ro',
            token: { scopes: ['read'] },
        };

        const res = await request(app)
            .get('/api/events')
            .buffer(true)
            .parse((response, callback) => {
                let data = '';
                response.on('data', (chunk: Buffer) => {
                    data += chunk.toString();
                    apiRouter.close();
                });
                response.on('end', () => callback(null, data));
            });

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    });
});
