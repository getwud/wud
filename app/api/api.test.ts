// @ts-nocheck
// Mock all the router modules
jest.mock('express', () => ({
    Router: jest.fn(() => ({
        use: jest.fn(),
        get: jest.fn(),
    })),
}));

jest.mock('swagger-ui-express', () => ({
    serve: jest.fn(),
    setup: jest.fn(),
}));

jest.mock('fs', () => ({
    readFileSync: jest.fn(() => 'openapi: 3.0.0'),
}));

jest.mock('yaml', () => ({
    parse: jest.fn(() => ({ mockSpec: true })),
}));

jest.mock('./app', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./container', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./watcher', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./trigger', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./registry', () => ({
    initEvents: jest.fn(() => ({})),
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./authentication', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./auth', () => ({
    requireAuthentication: jest.fn(),
    requireCsrfProtection: jest.fn(),
}));
const mockRequireTokenScopeMiddleware = jest.fn();
jest.mock('./rbac', () => ({
    requireTokenScope: jest.fn(() => mockRequireTokenScopeMiddleware),
}));
jest.mock('./log', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
    close: jest.fn(),
}));
jest.mock('./store', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./server', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./user', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./profile', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
}));
jest.mock('./event', () => ({
    init: jest.fn(() => ({ use: jest.fn(), get: jest.fn() })),
    close: jest.fn(),
}));

import * as api from './api';
import swaggerUi from 'swagger-ui-express';
import yaml from 'yaml';

describe('API Router', () => {
    let router;
    let auth;

    beforeEach(async () => {
        jest.clearAllMocks();
        auth = await import('./auth');
    });

    test('should initialize and return a router', async () => {
        router = api.init();
        expect(router).toBeDefined();
    });

    test('should mount all sub-routers', async () => {
        router = api.init();
        const appRouter = await import('./app');
        const containerRouter = await import('./container');
        const watcherRouter = await import('./watcher');
        const triggerRouter = await import('./trigger');
        const registryRouter = await import('./registry');
        const authenticationRouter = await import('./authentication');
        const logRouter = await import('./log');
        const storeRouter = await import('./store');
        const serverRouter = await import('./server');
        const userRouter = await import('./user');
        const profileRouter = await import('./profile');
        const eventRouter = await import('./event');

        expect(appRouter.init).toHaveBeenCalled();
        expect(containerRouter.init).toHaveBeenCalled();
        expect(watcherRouter.init).toHaveBeenCalled();
        expect(triggerRouter.init).toHaveBeenCalled();
        expect(registryRouter.init).toHaveBeenCalled();
        expect(authenticationRouter.init).toHaveBeenCalled();
        expect(logRouter.init).toHaveBeenCalled();
        expect(storeRouter.init).toHaveBeenCalled();
        expect(serverRouter.init).toHaveBeenCalled();
        expect(userRouter.init).toHaveBeenCalled();
        expect(profileRouter.init).toHaveBeenCalled();
        expect(eventRouter.init).toHaveBeenCalled();
    });

    test('should use requireAuthentication and requireCsrfProtection middlewares', async () => {
        router = api.init();
        expect(router.use).toHaveBeenCalledWith(auth.requireAuthentication);
        expect(router.use).toHaveBeenCalledWith(auth.requireCsrfProtection);
    });

    test('should mount requireCsrfProtection, requireTokenScope, and /events router after requireAuthentication', async () => {
        router = api.init();
        const calls = router.use.mock.calls;
        const authIndex = calls.findIndex(
            (call) => call[0] === auth.requireAuthentication,
        );
        const csrfIndex = calls.findIndex(
            (call) => call[0] === auth.requireCsrfProtection,
        );
        const scopeIndex = calls.findIndex(
            (call) => call[0] === mockRequireTokenScopeMiddleware,
        );
        const eventIndex = calls.findIndex((call) => call[0] === '/events');

        expect(authIndex).toBeGreaterThanOrEqual(0);
        expect(csrfIndex).toBeGreaterThan(authIndex);
        expect(scopeIndex).toBeGreaterThan(csrfIndex);
        expect(eventIndex).toBeGreaterThan(scopeIndex);
    });

    test('should serve OpenAPI spec (YAML and JSON) and Swagger UI', async () => {
        router = api.init();
        expect(yaml.parse).toHaveBeenCalled();
        expect(swaggerUi.setup).toHaveBeenCalledWith({ mockSpec: true });
        expect(router.get).toHaveBeenCalledWith(
            '/openapi.yaml',
            expect.any(Function),
        );
        expect(router.get).toHaveBeenCalledWith(
            '/openapi.json',
            expect.any(Function),
        );

        const yamlCall = router.get.mock.calls.find(
            (call) => call[0] === '/openapi.yaml',
        );
        const yamlRes = { sendFile: jest.fn() };
        yamlCall[1]({}, yamlRes);
        expect(yamlRes.sendFile).toHaveBeenCalledWith(
            expect.stringMatching(/openapi\.yaml$/),
        );

        const jsonCall = router.get.mock.calls.find(
            (call) => call[0] === '/openapi.json',
        );
        const jsonRes = { json: jest.fn() };
        jsonCall[1]({}, jsonRes);
        expect(jsonRes.json).toHaveBeenCalledWith({ mockSpec: true });
    });

    test('should close event and log streaming routers on close()', async () => {
        const eventRouter = await import('./event');
        const logRouter = await import('./log');

        api.close();

        expect(eventRouter.close).toHaveBeenCalledTimes(1);
        expect(logRouter.close).toHaveBeenCalledTimes(1);
    });
});
