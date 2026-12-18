// @ts-nocheck
import fs from 'fs';
import os from 'os';
import path from 'path';

// Mock all dependencies
const mockDockerodeInstance = { mockDockerApi: true };
const mockDockerode = jest.fn(() => mockDockerodeInstance);
jest.mock('dockerode', () => mockDockerode);

const mockReadSelfUpdatePayload = jest.fn(() => undefined);
const mockRunSelfUpdate = jest.fn().mockResolvedValue(undefined);
jest.mock('./triggers/providers/docker/self', () => {
    const actual = jest.requireActual('./triggers/providers/docker/self');
    return {
        ...actual,
        readSelfUpdatePayload: mockReadSelfUpdatePayload,
        runSelfUpdate: mockRunSelfUpdate,
    };
});

jest.mock('./configuration', () => ({
    getVersion: jest.fn(() => '1.0.0'),
}));

jest.mock('./log', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

jest.mock('./runtime/bootstrap', () => ({
    bootstrap: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('./runtime/mode', () => ({
    getRunMode: jest.fn(() => 'server'),
    isOneshot: jest.fn(() => false),
}));

jest.mock('./runtime/oneshot', () => ({
    runOneShot: jest.fn().mockResolvedValue(0),
    exitOneshot: jest.fn(),
}));

describe('Main Application', () => {
    let originalExitCode;

    beforeEach(async () => {
        originalExitCode = process.exitCode;
        process.exitCode = undefined;
        jest.clearAllMocks();
        mockReadSelfUpdatePayload.mockReturnValue(undefined);
        mockRunSelfUpdate.mockResolvedValue(undefined);
        // Clear the module cache to ensure fresh imports
        jest.resetModules();
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
    });

    test('should start the server through the bootstrap orchestrator', async () => {
        const { default: log } = await import('./log');
        const { getVersion } = await import('./configuration');
        const { bootstrap } = await import('./runtime/bootstrap');
        const { isOneshot } = await import('./runtime/mode');

        // Import and run the main module
        await import('./index');

        // Wait for async operations to complete
        await new Promise((resolve) => setImmediate(resolve));

        // Server mode: bootstrap is called with mode server
        expect(isOneshot).toHaveBeenCalled();
        expect(bootstrap).toHaveBeenCalledWith({ mode: 'server' });
        expect(log.info).toHaveBeenCalledWith(
            'WUD is starting (version = 1.0.0)',
        );
        expect(getVersion).toHaveBeenCalled();
    });

    test('should run the one-shot mode and exit with its result', async () => {
        const { isOneshot } = await import('./runtime/mode');
        const { runOneShot, exitOneshot } = await import('./runtime/oneshot');
        const { bootstrap } = await import('./runtime/bootstrap');

        isOneshot.mockReturnValue(true);
        runOneShot.mockResolvedValue(1);

        // The one-shot entry receives the raw process argv (program tokens
        // included) so the CLI can adapt to node/binary invocation layouts.
        const rawArgv = process.argv;

        // Import and run the main module
        await import('./index');

        // Wait for async operations to complete
        await new Promise((resolve) => setImmediate(resolve));

        expect(runOneShot).toHaveBeenCalledWith(rawArgv);
        expect(exitOneshot).toHaveBeenCalledWith(1);
        expect(bootstrap).not.toHaveBeenCalled();
    });

    test('should exit 0 for a successful one-shot run', async () => {
        const { isOneshot } = await import('./runtime/mode');
        const { runOneShot, exitOneshot } = await import('./runtime/oneshot');

        isOneshot.mockReturnValue(true);
        runOneShot.mockResolvedValue(0);

        await import('./index');
        await new Promise((resolve) => setImmediate(resolve));

        expect(exitOneshot).toHaveBeenCalledWith(0);
    });

    test('should run self-update helper with socketPath payload', async () => {
        const { default: log } = await import('./log');
        const { bootstrap } = await import('./runtime/bootstrap');

        const payload = {
            containerId: 'wud-123',
            createOptions: { Image: 'getwud/wud:latest' },
            socketPath: '/var/run/docker.sock',
            healthTimeoutMs: 5000,
        };
        mockReadSelfUpdatePayload.mockReturnValueOnce(payload);

        await import('./index');
        await new Promise((resolve) => setImmediate(resolve));

        expect(mockDockerode).toHaveBeenCalledWith({
            socketPath: '/var/run/docker.sock',
        });
        expect(mockRunSelfUpdate).toHaveBeenCalledWith(
            payload,
            mockDockerodeInstance,
            log,
        );
        expect(bootstrap).not.toHaveBeenCalled();
        expect(process.exitCode).toBeUndefined();
    });

    test('should run self-update helper with host, port, and mTLS certs from payload', async () => {
        const { default: log } = await import('./log');
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wud-idx-'));
        const cafile = path.join(tempDir, 'ca.pem');
        const certfile = path.join(tempDir, 'cert.pem');
        const keyfile = path.join(tempDir, 'key.pem');
        fs.writeFileSync(cafile, 'ca-pem');
        fs.writeFileSync(certfile, 'cert-pem');
        fs.writeFileSync(keyfile, 'key-pem');

        try {
            const payload = {
                containerId: 'wud-123',
                createOptions: { Image: 'getwud/wud:latest' },
                host: 'socket-proxy',
                port: 2376,
                cafile,
                certfile,
                keyfile,
                healthTimeoutMs: 5000,
            };
            mockReadSelfUpdatePayload.mockReturnValueOnce(payload);

            await import('./index');
            await new Promise((resolve) => setImmediate(resolve));

            expect(mockDockerode).toHaveBeenCalledWith({
                host: 'socket-proxy',
                port: 2376,
                ca: Buffer.from('ca-pem'),
                cert: Buffer.from('cert-pem'),
                key: Buffer.from('key-pem'),
            });
            expect(mockRunSelfUpdate).toHaveBeenCalledWith(
                payload,
                mockDockerodeInstance,
                log,
            );
            expect(process.exitCode).toBeUndefined();
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('should catch invalid self-update payload errors inside helper try block and set exitCode 1', async () => {
        const { default: log } = await import('./log');

        mockReadSelfUpdatePayload.mockReturnValueOnce({
            containerId: 'wud-123',
            createOptions: { Image: 'getwud/wud:latest' },
            healthTimeoutMs: 5000,
        });

        await import('./index');
        await new Promise((resolve) => setImmediate(resolve));

        expect(mockDockerode).not.toHaveBeenCalled();
        expect(mockRunSelfUpdate).not.toHaveBeenCalled();
        expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('Invalid self-update payload'),
        );
        expect(process.exitCode).toBe(1);
    });

    test('should log error and set exitCode 1 when runSelfUpdate fails', async () => {
        const { default: log } = await import('./log');

        mockReadSelfUpdatePayload.mockReturnValueOnce({
            containerId: 'wud-123',
            createOptions: { Image: 'getwud/wud:latest' },
            host: 'socket-proxy',
            healthTimeoutMs: 5000,
        });
        mockRunSelfUpdate.mockRejectedValueOnce(new Error('swap failed'));

        await import('./index');
        await new Promise((resolve) => setImmediate(resolve));

        expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('swap failed'),
        );
        expect(process.exitCode).toBe(1);
    });
});
