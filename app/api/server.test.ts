// @ts-nocheck
// Mock the configuration module
jest.mock('../configuration', () => ({
    getServerConfiguration: jest.fn(() => ({
        port: 3000,
        cors: {},
        enabled: true,
        feature: { delete: true },
        ui: { itemsPerPage: 25 },
        tls: {
            enabled: true,
            key: '/secret/key.pem',
            cert: '/secret/cert.pem',
        },
    })),
}));

// Mock express modules
jest.mock('express', () => ({
    Router: jest.fn(() => ({
        use: jest.fn(),
        get: jest.fn(),
    })),
}));

jest.mock('./nocache', () => jest.fn());

import * as serverRouter from './server';

describe('Server Router', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
    });

    test('should return full server configuration for admin', async () => {
        const { getServerConfiguration } = await import('../configuration');

        const mockRes = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn(),
        };

        serverRouter.getServer({ user: { id: '1', role: 'admin' } }, mockRes);

        expect(getServerConfiguration).toHaveBeenCalled();
        expect(mockRes.status).toHaveBeenCalledWith(200);
        expect(mockRes.json).toHaveBeenCalledWith({
            configuration: {
                port: 3000,
                cors: {},
                enabled: true,
                feature: { delete: true },
                ui: { itemsPerPage: 25 },
                tls: {
                    enabled: true,
                    key: '/secret/key.pem',
                    cert: '/secret/cert.pem',
                },
            },
        });
    });

    test('should return only UI-safe feature/ui subset for non-admin users', async () => {
        const mockRes = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn(),
        };

        serverRouter.getServer({ user: { id: '2', role: 'ro' } }, mockRes);

        expect(mockRes.status).toHaveBeenCalledWith(200);
        expect(mockRes.json).toHaveBeenCalledWith({
            configuration: {
                feature: { delete: true },
                ui: { itemsPerPage: 25 },
            },
        });
    });
});
