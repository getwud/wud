// @ts-nocheck
import Http from './Http';
import { httpRequest } from '../../../http/client';

jest.mock('../../../http/client', () => {
    const actual = jest.requireActual('../../../http/client');
    return {
        ...actual,
        httpRequest: jest.fn(),
    };
});

describe('HTTP Trigger', () => {
    let http;

    beforeEach(async () => {
        http = new Http();
        jest.clearAllMocks();
    });

    test('should create instance', async () => {
        expect(http).toBeDefined();
        expect(http).toBeInstanceOf(Http);
    });

    test('should have correct configuration schema', async () => {
        const schema = http.getConfigurationSchema();
        expect(schema).toBeDefined();
    });

    test('should validate configuration with URL', async () => {
        const config = {
            url: 'https://example.com/webhook',
        };

        expect(() => http.validateConfiguration(config)).not.toThrow();
    });

    test('should throw error when URL is missing', async () => {
        const config = {};

        expect(() => http.validateConfiguration(config)).toThrow();
    });

    test('should mask url path, query, credentials, auth password and bearer token', async () => {
        http.configuration = {
            url: 'https://user:secret@example.com/webhook/secret-id?token=abc',
            method: 'POST',
            auth: {
                type: 'BASIC',
                user: 'user',
                password: 'pass',
                bearer: 'token',
            },
        };

        expect(http.maskConfiguration()).toEqual({
            ...http.configuration,
            url: 'https://user:******@example.com/***?***',
            auth: {
                ...http.configuration.auth,
                password: 'p**s',
                bearer: 't***n',
            },
        });
    });

    test('should mask proxy password in configuration', async () => {
        http.configuration = {
            url: 'https://example.com/webhook',
            proxy: 'http://user:supersecret@proxy:8080',
        };

        const masked = http.maskConfiguration();
        expect(masked.proxy).toBe('http://user:***@proxy:8080/');
    });

    test('should trigger with container', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        await http.register('trigger', 'http', 'test', {
            url: 'https://example.com/webhook',
        });
        const container = { name: 'test' };

        await http.trigger(container);
        expect(httpRequest).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://example.com/webhook',
            body: container,
        });
    });

    test('should trigger batch with containers', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        await http.register('trigger', 'http', 'test', {
            url: 'https://example.com/webhook',
        });
        const containers = [{ name: 'test1' }, { name: 'test2' }];

        await http.triggerBatch(containers);
        expect(httpRequest).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://example.com/webhook',
            body: containers,
        });
    });

    test('should use GET method with query string', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        await http.register('trigger', 'http', 'test', {
            url: 'https://example.com/webhook',
            method: 'GET',
        });
        const container = { name: 'test' };

        await http.trigger(container);
        expect(httpRequest).toHaveBeenCalledWith({
            method: 'GET',
            url: 'https://example.com/webhook',
            params: container,
        });
    });

    test('should use BASIC auth', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        await http.register('trigger', 'http', 'test', {
            url: 'https://example.com/webhook',
            auth: { type: 'BASIC', user: 'user', password: 'pass' },
        });
        const container = { name: 'test' };

        await http.trigger(container);
        expect(httpRequest).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://example.com/webhook',
            body: container,
            auth: { username: 'user', password: 'pass' },
        });
    });

    test('should use BEARER auth', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        await http.register('trigger', 'http', 'test', {
            url: 'https://example.com/webhook',
            auth: { type: 'BEARER', bearer: 'token' },
        });
        const container = { name: 'test' };

        await http.trigger(container);
        expect(httpRequest).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://example.com/webhook',
            body: container,
            headers: { Authorization: 'Bearer token' },
        });
    });

    test('should use proxy', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        await http.register('trigger', 'http', 'test', {
            url: 'https://example.com/webhook',
            proxy: 'http://proxy:8080',
        });
        const container = { name: 'test' };

        await http.trigger(container);
        expect(httpRequest).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://example.com/webhook',
            body: container,
            proxy: 'http://proxy:8080',
        });
    });
});

describe('triggerRollback', () => {
    test('should send the rollback report as the request body', async () => {
        httpRequest.mockResolvedValue({ data: {} });
        const http = new Http();
        http.configuration = {
            url: 'https://example.com/webhook',
            method: 'POST',
        };
        const report = {
            scope: 'container',
            container: { name: 'web' },
            status: 'succeeded',
        };

        await http.triggerRollback(report);

        expect(httpRequest).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'POST',
                url: 'https://example.com/webhook',
                body: report,
            }),
        );
    });
});
