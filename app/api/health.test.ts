// @ts-nocheck
// Mock express modules
jest.mock('express', () => ({
    Router: jest.fn(() => ({
        use: jest.fn(),
        get: jest.fn(),
    })),
}));

jest.mock('./nocache', () => jest.fn(() => 'nocache-middleware'));

import * as healthRouter from './health';

describe('Health Router', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
    });

    test('should initialize router with nocache and healthcheck handler', async () => {
        const router = healthRouter.init();

        expect(router).toBeDefined();
        expect(router.use).toHaveBeenCalledWith('nocache-middleware');
        expect(router.get).toHaveBeenCalledWith('/', expect.any(Function));
    });

    test('should respond with process uptime JSON', async () => {
        const router = healthRouter.init();
        const handler = router.get.mock.calls[0][1];
        const res = { json: jest.fn() };

        handler({}, res);

        expect(res.json).toHaveBeenCalledWith({
            uptime: expect.any(Number),
        });
    });
});
