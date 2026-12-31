import express from 'express';
import request from 'supertest';
import * as watcherApi from './watcher';
import * as registry from '../registry';

jest.mock('../registry', () => ({
    getState: jest.fn(() => ({
        watcher: {
            'mock.test': {
                type: 'mock',
                name: 'test',
                maskConfiguration: () => ({ mockConfig: true }),
            },
        },
    })),
}));

describe('API Watcher', () => {
    let app: express.Express;

    beforeEach(() => {
        jest.clearAllMocks();
        app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            (req as any).user = { id: 'admin-1', role: 'admin' };
            next();
        });
        app.get('/', watcherApi.getWatchers);
        app.get('/:type/:name', watcherApi.getWatcher);
    });

    test('should get all watchers', async () => {
        const res = await request(app).get('/');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([
            {
                id: 'mock.test',
                type: 'mock',
                name: 'test',
                configuration: { mockConfig: true },
            },
        ]);
    });

    test('should get watcher by type and name', async () => {
        const res = await request(app).get('/mock/test');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            id: 'mock.test',
            type: 'mock',
            name: 'test',
            configuration: { mockConfig: true },
        });
    });

    test('should return 404 for unknown watcher', async () => {
        const res = await request(app).get('/mock/unknown');
        expect(res.status).toBe(404);
    });

    test('init router should enforce RBAC for admin, rw, ro, and unauthenticated', async () => {
        let currentUser: { id: string; role: string } | undefined;
        const rbacApp = express();
        rbacApp.use((req, _res, next) => {
            (req as any).user = currentUser;
            next();
        });
        rbacApp.use(watcherApi.init());

        currentUser = undefined;
        expect((await request(rbacApp).get('/')).status).toBe(401);
        expect((await request(rbacApp).get('/mock/test')).status).toBe(401);

        for (const role of ['ro', 'rw']) {
            currentUser = { id: 'u1', role };
            const listRes = await request(rbacApp).get('/');
            expect(listRes.status).toBe(200);
            expect(listRes.body).toEqual([
                {
                    id: 'mock.test',
                    type: 'mock',
                    name: 'test',
                    configuration: {},
                },
            ]);
            expect((await request(rbacApp).get('/mock/test')).status).toBe(403);
        }

        currentUser = { id: 'admin-1', role: 'admin' };
        const adminListRes = await request(rbacApp).get('/');
        expect(adminListRes.status).toBe(200);
        expect(adminListRes.body[0].configuration).toEqual({
            mockConfig: true,
        });
        expect((await request(rbacApp).get('/mock/test')).status).toBe(200);
    });
});
