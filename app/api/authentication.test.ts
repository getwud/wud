import express from 'express';
import request from 'supertest';
import * as authApi from './authentication';
import * as registry from '../registry';

jest.mock('../registry', () => ({
    getState: jest.fn(() => ({
        authentication: {
            'mock.test': {
                type: 'mock',
                name: 'test',
                maskConfiguration: () => ({ mockConfig: true }),
            },
        },
    })),
}));

describe('API Authentication', () => {
    let app: express.Express;

    beforeEach(() => {
        jest.clearAllMocks();
        app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            (req as any).user = { id: 'admin-1', role: 'admin' };
            next();
        });
        app.get('/', authApi.getAuthentications);
        app.get('/:type/:name', authApi.getAuthentication);
    });

    test('should get all authentications', async () => {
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

    test('should get authentication by type and name', async () => {
        const res = await request(app).get('/mock/test');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            id: 'mock.test',
            type: 'mock',
            name: 'test',
            configuration: { mockConfig: true },
        });
    });

    test('should return 404 for unknown authentication', async () => {
        const res = await request(app).get('/mock/unknown');
        expect(res.status).toBe(404);
    });

    test('init router should restrict list and detail to admin only', async () => {
        let currentUser: { id: string; role: string } | undefined;
        const rbacApp = express();
        rbacApp.use((req, _res, next) => {
            (req as any).user = currentUser;
            next();
        });
        rbacApp.use(authApi.init());

        currentUser = undefined;
        expect((await request(rbacApp).get('/')).status).toBe(401);

        for (const role of ['ro', 'rw']) {
            currentUser = { id: 'u1', role };
            expect((await request(rbacApp).get('/')).status).toBe(403);
            expect((await request(rbacApp).get('/mock/test')).status).toBe(403);
        }

        currentUser = { id: 'admin-1', role: 'admin' };
        expect((await request(rbacApp).get('/')).status).toBe(200);
        expect((await request(rbacApp).get('/mock/test')).status).toBe(200);
    });
});
