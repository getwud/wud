// @ts-nocheck
import Hub from './Hub';
import { testRegistryProvider } from '../RegistryTestHelper';

// Mock axios
jest.mock('axios', () => jest.fn());

describe('Docker Hub Registry tests', () => {
    let hub;

    beforeEach(async () => {
        hub = new Hub();
        await hub.register('registry', 'hub', 'test', {});
        jest.clearAllMocks();
    });

    // testRegistryProvider boilerplate handles create instance
    test('should have correct registry url after init', async () => {
        expect(hub.configuration.url).toBe('https://registry-1.docker.io');
    });

    test('should match registry', async () => {
        expect(hub.match('registry-1.docker.io')).toBe(true);
        expect(hub.match('docker.io')).toBe(true);
        expect(hub.match(undefined)).toBe(true);
        expect(hub.match('other.registry.com')).toBe(false);
        expect(hub.match('evildocker.io')).toBe(false);
        expect(hub.match('evil-docker.io')).toBe(false);
        expect(hub.match('dockerXio')).toBe(false);
        expect(hub.match('.docker.io')).toBe(false);
    });

    test('should normalize image name for official images', async () => {
        const image = { name: 'nginx', registry: {} };
        const normalized = hub.normalizeImage(image);
        expect(normalized.name).toBe('library/nginx');
        expect(normalized.registry.url).toBe('https://registry-1.docker.io/v2');
    });

    test('should not normalize image name for user images', async () => {
        const image = { name: 'user/nginx', registry: {} };
        const normalized = hub.normalizeImage(image);
        expect(normalized.name).toBe('user/nginx');
        expect(normalized.registry.url).toBe('https://registry-1.docker.io/v2');
    });

    test('should mask configuration with token', async () => {
        hub.configuration = { login: 'testuser', token: 'secret_token' };
        const masked = hub.maskConfiguration();
        expect(masked.login).toBe('testuser');
        expect(masked.token).toBe('s**********n');
    });

    test('should mask proxy password in configuration', async () => {
        hub.configuration = {
            login: 'testuser',
            password: 'testpass',
            proxy: 'http://user:supersecret@proxy:8080',
        };
        const masked = hub.maskConfiguration();
        expect(masked.proxy).toBe('http://user:***@proxy:8080/');
    });

    test('should get image full name without registry prefix', async () => {
        const image = {
            name: 'library/nginx',
            registry: { url: 'https://registry-1.docker.io/v2' },
        };
        const fullName = hub.getImageFullName(image, '1.0.0');
        expect(fullName).toBe('nginx:1.0.0');
    });

    test('should get image full name for user images', async () => {
        const image = {
            name: 'user/nginx',
            registry: { url: 'https://registry-1.docker.io/v2' },
        };
        const fullName = hub.getImageFullName(image, '1.0.0');
        expect(fullName).toBe('user/nginx:1.0.0');
    });

    test('should initialize with token as password', async () => {
        const hubWithToken = new Hub();
        await hubWithToken.register('registry', 'hub', 'test', {
            token: 'mytoken',
        });
        expect(hubWithToken.configuration.password).toBe('mytoken');
    });

    test('should authenticate with credentials', async () => {
        const { default: axios } = await import('axios');
        axios.mockResolvedValue({ data: { token: 'auth-token' } });

        hub.getAuthCredentials = jest.fn().mockReturnValue('base64credentials');

        const image = { name: 'library/nginx' };
        const requestOptions = { headers: {} };

        const result = await hub.authenticate(image, requestOptions);

        expect(axios).toHaveBeenCalledWith({
            method: 'GET',
            url: 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/nginx:pull&grant_type=password',
            headers: {
                Accept: 'application/json',
                'User-Agent': expect.stringMatching(/^wud\/.+/),
                Authorization: 'Basic base64credentials',
            },
        });
        expect(result.headers.Authorization).toBe('Bearer auth-token');
    });

    test('should authenticate without credentials', async () => {
        const { default: axios } = await import('axios');
        axios.mockResolvedValue({ data: { token: 'public-token' } });

        hub.getAuthCredentials = jest.fn().mockReturnValue(null);

        const image = { name: 'library/nginx' };
        const requestOptions = { headers: {} };

        const result = await hub.authenticate(image, requestOptions);

        expect(axios).toHaveBeenCalledWith({
            method: 'GET',
            url: 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/nginx:pull&grant_type=password',
            headers: {
                Accept: 'application/json',
                'User-Agent': expect.stringMatching(/^wud\/.+/),
            },
        });
        expect(result.headers.Authorization).toBe('Bearer public-token');
    });

    test('should authenticate with proxy configured', async () => {
        const { default: axios } = await import('axios');
        const { HttpsProxyAgent } = await import('https-proxy-agent');
        axios.mockResolvedValue({ data: { token: 'proxy-token' } });

        hub.configuration.proxy = 'http://hub-proxy:3128';
        hub.getAuthCredentials = jest.fn().mockReturnValue(null);

        const image = { name: 'library/nginx' };
        const requestOptions = { headers: {} };

        const result = await hub.authenticate(image, requestOptions);

        expect(axios).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'GET',
                url: 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/nginx:pull&grant_type=password',
                httpsAgent: expect.any(HttpsProxyAgent),
                proxy: false,
            }),
        );
        expect(result.headers.Authorization).toBe('Bearer proxy-token');
    });

    // testRegistryProvider boilerplate handles validate string configuration
    test('should validate object configuration with auth', async () => {
        const config = {
            login: 'user',
            password: 'pass',
            auth: Buffer.from('user:pass').toString('base64'),
        };
        expect(() => hub.validateConfiguration(config)).not.toThrow();
    });

    test('should mask all configuration fields', async () => {
        hub.configuration = {
            url: 'https://registry-1.docker.io',
            login: 'testuser',
            password: 'testpass',
            token: 'testtoken',
            auth: 'dGVzdDp0ZXN0',
        };
        const masked = hub.maskConfiguration();
        expect(masked).toEqual({
            url: 'https://registry-1.docker.io',
            login: 'testuser',
            password: 't******s',
            token: 't*******n',
            auth: 'd**********0',
        });
    });

    describe('shouldWatchDigest', () => {
        test('should return false without label or config', () => {
            const result = hub.shouldWatchDigest(undefined, 'library/nginx');
            expect(result).toBe(false);
        });

        test('should return true when label is true (semver flag handled upstream)', () => {
            const result = hub.shouldWatchDigest('true', 'library/nginx');
            expect(result).toBe(true);
        });

        test('should return false for non-semver without label (throttling protection)', () => {
            const result = hub.shouldWatchDigest(undefined, 'library/nginx');
            expect(result).toBe(false);
        });

        test('should return true when label is true (non-semver)', () => {
            const result = hub.shouldWatchDigest('true', 'library/nginx');
            expect(result).toBe(true);
        });

        test('should return true when watchdigest config is true', async () => {
            const hubWithWatchDigest = new Hub();
            await hubWithWatchDigest.register('registry', 'hub', 'test', {
                watchdigest: true,
            });
            const result = hubWithWatchDigest.shouldWatchDigest(
                undefined,
                'library/nginx',
            );
            expect(result).toBe(true);
        });

        test('should return false when label is false despite watchdigest config', async () => {
            const hubWithWatchDigest = new Hub();
            await hubWithWatchDigest.register('registry', 'hub', 'test', {
                watchdigest: true,
            });
            const result = hubWithWatchDigest.shouldWatchDigest(
                'false',
                'library/nginx',
            );
            expect(result).toBe(false);
        });

        test('should return watchDigestDefault if no label and no watchdigest config', () => {
            expect(
                hub.shouldWatchDigest(undefined, 'library/nginx', false),
            ).toBe(false);
            expect(
                hub.shouldWatchDigest(undefined, 'library/nginx', true),
            ).toBe(true);
        });

        test('should prefer watchdigest config over watchDigestDefault', async () => {
            const hubWithWatchDigest = new Hub();
            await hubWithWatchDigest.register('registry', 'hub', 'test', {
                watchdigest: false,
            });
            expect(
                hubWithWatchDigest.shouldWatchDigest(
                    undefined,
                    'library/nginx',
                    true,
                ),
            ).toBe(false);
        });

        test('should log warning when watching digest without suppressdigestwatchwarning', async () => {
            const hubWithWatchDigest = new Hub();
            await hubWithWatchDigest.register('registry', 'hub', 'test', {
                watchdigest: true,
            });
            const mockWarn = jest.fn();
            hubWithWatchDigest.log = { warn: mockWarn };

            hubWithWatchDigest.shouldWatchDigest(undefined, 'library/nginx');

            expect(mockWarn).toHaveBeenCalledWith(
                expect.stringContaining('throttled requests'),
            );
        });

        test('should not log warning when suppressdigestwatchwarning is true', async () => {
            const hubWithWatchDigest = new Hub();
            await hubWithWatchDigest.register('registry', 'hub', 'test', {
                watchdigest: true,
                suppressdigestwatchwarning: true,
            });
            const mockWarn = jest.fn();
            hubWithWatchDigest.log = { warn: mockWarn };

            hubWithWatchDigest.shouldWatchDigest(undefined, 'library/nginx');

            expect(mockWarn).not.toHaveBeenCalled();
        });
    });
});

testRegistryProvider(Hub, { login: 'testuser', token: 'testtoken' });
