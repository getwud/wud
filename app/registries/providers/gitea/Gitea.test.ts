// @ts-nocheck
import { httpRequest } from '../../../http/client';
import Gitea from './Gitea';

jest.mock('../../../http/client', () => {
    const actual = jest.requireActual('../../../http/client');
    return { ...actual, httpRequest: jest.fn() };
});

const gitea = new Gitea();
gitea.configuration = {
    login: 'login',
    password: 'password',
    url: 'https://gitea.acme.com',
};

test('validatedConfiguration should initialize when configuration is valid', async () => {
    expect(
        gitea.validateConfiguration({
            url: 'https://gitea.acme.com',
            login: 'login',
            password: 'password',
        }),
    ).toStrictEqual({
        url: 'https://gitea.acme.com',
        login: 'login',
        password: 'password',
        concurrency: 2,
    });
});

test('validatedConfiguration should throw error when auth is not base64', async () => {
    expect(() => {
        gitea.validateConfiguration({
            url: 'https://gitea.acme.com',
            auth: '°°°',
        });
    }).toThrow('"auth" must be a valid base64 string');
});

test('match should return true when registry url is from gitea', async () => {
    expect(gitea.match('gitea.acme.com')).toBeTruthy();
});

test('match should return false when registry url is not from custom', async () => {
    expect(gitea.match('gitea.notme.io')).toBeFalsy();
});

test('normalizeImage should return the proper registry v2 endpoint', async () => {
    expect(
        gitea.normalizeImage({
            name: 'test/image',
            registry: {
                url: 'gitea.acme.com/test/image',
            },
        }),
    ).toStrictEqual({
        name: 'test/image',
        registry: {
            url: 'https://gitea.acme.com/v2',
        },
    });
});

test('should initialize and prepend https to URL without protocol', async () => {
    const giteaInstance = new Gitea();
    giteaInstance.configuration = {
        url: 'gitea.example.com',
        login: 'user',
        password: 'pass',
    };

    giteaInstance.init();
    expect(giteaInstance.configuration.url).toBe('https://gitea.example.com');
});

test('should not modify URL that already has protocol', async () => {
    const giteaInstance = new Gitea();
    giteaInstance.configuration = {
        url: 'http://gitea.example.com',
        login: 'user',
        password: 'pass',
    };

    giteaInstance.init();
    expect(giteaInstance.configuration.url).toBe('http://gitea.example.com');
});

test('should validate configuration with auth instead of login/password', async () => {
    const config = {
        url: 'https://gitea.example.com',
        auth: Buffer.from('user:pass').toString('base64'),
    };

    expect(() => gitea.validateConfiguration(config)).not.toThrow();
});

test('should validate configuration with empty auth', async () => {
    const config = {
        url: 'https://gitea.example.com',
        auth: '',
    };

    expect(() => gitea.validateConfiguration(config)).not.toThrow();
});

test('match should handle URLs with different protocols', async () => {
    const giteaWithHttp = new Gitea();
    giteaWithHttp.configuration = { url: 'http://gitea.acme.com' };

    expect(giteaWithHttp.match('https://gitea.acme.com')).toBeTruthy();
});

test('match should be case insensitive', async () => {
    const giteaUpper = new Gitea();
    giteaUpper.configuration = { url: 'https://GITEA.ACME.COM' };

    expect(giteaUpper.match('gitea.acme.com')).toBeTruthy();
});

test('should authenticate with credentials', async () => {
    httpRequest.mockResolvedValue({ data: { token: 'auth-token' } });

    gitea.getAuthCredentials = jest.fn().mockReturnValue('base64credentials');

    const image = { name: 'test/image' };
    const requestOptions = { headers: {} };

    const result = await gitea.authenticate(image, requestOptions);

    expect(httpRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://gitea.acme.com/v2/token?service=container_registry&scope=repository:test/image:pull',
        headers: {
            Accept: 'application/json',
            'User-Agent': expect.stringMatching(/^wud\/.+/),
            Authorization: 'Basic base64credentials',
        },
    });
    expect(result.headers.Authorization).toBe('Bearer auth-token');
});

test('should authenticate without credentials', async () => {
    httpRequest.mockResolvedValue({ data: { token: 'public-token' } });

    gitea.getAuthCredentials = jest.fn().mockReturnValue(null);

    const image = { name: 'test/image' };
    const requestOptions = { headers: {} };

    const result = await gitea.authenticate(image, requestOptions);

    expect(httpRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://gitea.acme.com/v2/token?service=container_registry&scope=repository:test/image:pull',
        headers: {
            Accept: 'application/json',
            'User-Agent': expect.stringMatching(/^wud\/.+/),
        },
    });
    expect(result.headers.Authorization).toBe('Bearer public-token');
});

test('validateConfiguration should default url to https://docker.gitea.com when omitted', () => {
    const defaultGitea = new Gitea();
    expect(defaultGitea.validateConfiguration({})).toStrictEqual({
        url: 'https://docker.gitea.com',
        concurrency: 2,
    });
});

test('validateConfiguration should default url to https://docker.gitea.com when only credentials are provided', () => {
    const defaultGitea = new Gitea();
    expect(
        defaultGitea.validateConfiguration({
            login: 'user',
            password: 'token',
        }),
    ).toStrictEqual({
        url: 'https://docker.gitea.com',
        login: 'user',
        password: 'token',
        concurrency: 2,
    });
});

test('should support zero-config anonymous initialization for docker.gitea.com', async () => {
    const publicGitea = new Gitea();
    publicGitea.configuration = publicGitea.validateConfiguration('');
    await publicGitea.init();

    expect(publicGitea.configuration.url).toBe('https://docker.gitea.com');
    expect(publicGitea.match('docker.gitea.com')).toBeTruthy();
    expect(publicGitea.match('gitea.notme.io')).toBeFalsy();
    expect(
        publicGitea.normalizeImage({
            name: 'gitea/gitea',
            registry: {
                url: 'docker.gitea.com/gitea/gitea',
            },
        }),
    ).toStrictEqual({
        name: 'gitea/gitea',
        registry: {
            url: 'https://docker.gitea.com/v2',
        },
    });

    httpRequest.mockResolvedValue({ data: { token: 'gitea-public-token' } });
    const result = await publicGitea.authenticate(
        { name: 'gitea/gitea' },
        { headers: {} },
    );
    expect(httpRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://docker.gitea.com/v2/token?service=container_registry&scope=repository:gitea/gitea:pull',
        headers: {
            Accept: 'application/json',
            'User-Agent': expect.stringMatching(/^wud\/.+/),
        },
    });
    expect(result.headers.Authorization).toBe('Bearer gitea-public-token');
});
