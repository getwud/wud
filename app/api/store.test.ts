import express from 'express';
import request from 'supertest';
import * as storeApi from './store';
import * as store from '../store';

jest.mock('../store', () => ({
    store: {
        getConfiguration: jest.fn(() => ({
            someConfig: 'value',
        })),
    },
}));

describe('API Store', () => {
    let app: express.Express;
    let currentUser: { id: string; role: string } | undefined;

    beforeEach(() => {
        jest.clearAllMocks();
        currentUser = { id: 'admin-1', role: 'admin' };
        app = express();
        app.use((req, _res, next) => {
            (req as any).user = currentUser;
            next();
        });
        app.use(storeApi.init());
    });

    test('should return store configuration for admin', async () => {
        const res = await request(app).get('/');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ configuration: { someConfig: 'value' } });
        expect(res.header['cache-control']).toContain('no-cache');
    });

    test.each(['ro', 'rw'])('should reject %s user with 403', async (role) => {
        currentUser = { id: 'u1', role };
        const res = await request(app).get('/');
        expect(res.status).toBe(403);
    });

    test('should reject unauthenticated request with 401', async () => {
        currentUser = undefined;
        const res = await request(app).get('/');
        expect(res.status).toBe(401);
    });
});
