// @ts-nocheck
import { httpRequest } from '../../../http/client';
import Gitlab from './Gitlab';
import { testRegistryProvider } from '../RegistryTestHelper';

const gitlab = new Gitlab();
gitlab.configuration = {
    url: 'https://registry.gitlab.com',
    authurl: 'https://gitlab.com',
    username: '',
    token: 'abcdef',
};

jest.mock('../../../http/client', () => {
    const actual = jest.requireActual('../../../http/client');
    return { ...actual, httpRequest: jest.fn() };
});

test('validatedConfiguration should initialize when configuration is valid', async () => {
    expect(
        gitlab.validateConfiguration({
            token: 'abcdef',
        }),
    ).toStrictEqual({
        url: 'https://registry.gitlab.com',
        authurl: 'https://gitlab.com',
        username: '',
        token: 'abcdef',
        concurrency: 2,
    });
    expect(
        gitlab.validateConfiguration({
            url: 'https://registry.custom.com',
            authurl: 'https://custom.com',
            token: 'abcdef',
        }),
    ).toStrictEqual({
        url: 'https://registry.custom.com',
        authurl: 'https://custom.com',
        username: '',
        token: 'abcdef',
        concurrency: 2,
    });
    expect(
        gitlab.validateConfiguration({
            username: 'custom-user',
            token: 'abcdef',
        }),
    ).toStrictEqual({
        url: 'https://registry.gitlab.com',
        authurl: 'https://gitlab.com',
        username: 'custom-user',
        token: 'abcdef',
        concurrency: 2,
    });
});

test('validatedConfiguration should allow anonymous configuration for public projects', async () => {
    expect(gitlab.validateConfiguration({})).toStrictEqual({
        url: 'https://registry.gitlab.com',
        authurl: 'https://gitlab.com',
        username: '',
        token: '',
        concurrency: 2,
    });
});

test('init should initialize defaults even if configuration is an empty string', async () => {
    const gitlabEmpty = new Gitlab();
    gitlabEmpty.configuration = '';
    await gitlabEmpty.init();
    expect(gitlabEmpty.configuration.url).toBe('https://registry.gitlab.com');
    expect(gitlabEmpty.configuration.authurl).toBe('https://gitlab.com');
    expect(gitlabEmpty.configuration.username).toBe('');
    expect(gitlabEmpty.configuration.token).toBe('');
});

test('maskConfiguration should mask configuration secrets', async () => {
    expect(gitlab.maskConfiguration()).toEqual({
        url: 'https://registry.gitlab.com',
        authurl: 'https://gitlab.com',
        username: '',
        token: 'a****f',
    });
});

test('match should return true when registry url is from gitlab.com', async () => {
    expect(gitlab.match('gitlab.com')).toBeTruthy();
});

test('match should return true when registry url is from custom gitlab', async () => {
    const gitlabCustom = new Gitlab();
    gitlabCustom.configuration = {
        url: 'https://registry.custom.com',
        authurl: 'https://custom.com',
        token: 'abcdef',
    };
    expect(gitlabCustom.match('custom.com')).toBeTruthy();
});

test('authenticate should perform authenticate request', async () => {
    httpRequest.mockImplementation(() => ({
        data: {
            token: 'token',
        },
    }));
    expect(
        gitlab.authenticate(
            {},
            {
                headers: {},
            },
        ),
    ).resolves.toEqual({ headers: { Authorization: 'Bearer token' } });
});

test('authenticate should not send basic credentials when none are configured', async () => {
    const gitlabAnonymous = new Gitlab();
    gitlabAnonymous.configuration = {
        url: 'https://registry.gitlab.com',
        authurl: 'https://gitlab.com',
        username: '',
        token: '',
    };
    httpRequest.mockClear();
    httpRequest.mockImplementation(() => ({
        data: {
            token: 'anonymous-token',
        },
    }));

    await expect(
        gitlabAnonymous.authenticate(
            { name: 'test/image' },
            {
                headers: {},
            },
        ),
    ).resolves.toEqual({
        headers: { Authorization: 'Bearer anonymous-token' },
    });
    expect(httpRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://gitlab.com/jwt/auth?service=container_registry&scope=repository:test/image:pull',
        headers: {
            Accept: 'application/json',
            'User-Agent': expect.stringMatching(/^wud\/.+/),
        },
    });
});

test('authenticate should use custom username when configured', async () => {
    const gitlabCustom = new Gitlab();
    gitlabCustom.configuration = {
        url: 'https://registry.gitlab.com',
        authurl: 'https://gitlab.com',
        username: 'custom-user',
        token: 'abcdef',
    };
    httpRequest.mockClear();
    httpRequest.mockImplementation(() => ({
        data: {
            token: 'token',
        },
    }));

    await expect(
        gitlabCustom.authenticate(
            { name: 'test/image' },
            {
                headers: {},
            },
        ),
    ).resolves.toEqual({ headers: { Authorization: 'Bearer token' } });
    expect(httpRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://gitlab.com/jwt/auth?service=container_registry&scope=repository:test/image:pull',
        headers: {
            Accept: 'application/json',
            'User-Agent': expect.stringMatching(/^wud\/.+/),
            Authorization: `Basic ${Gitlab.base64Encode('custom-user', 'abcdef')}`,
        },
    });
});

test('normalizeImage should return the proper registry v2 endpoint', async () => {
    expect(
        gitlab.normalizeImage({
            name: 'test/image',
            registry: {
                url: 'registry.gitlab.com',
            },
        }),
    ).toStrictEqual({
        name: 'test/image',
        registry: {
            url: 'https://registry.gitlab.com/v2',
        },
    });
});

test('getAuthPull should return pam', async () => {
    await expect(gitlab.getAuthPull()).resolves.toEqual({
        username: '',
        password: gitlab.configuration.token,
    });
});

test('getAuthPull should return custom username', async () => {
    const gitlabCustom = new Gitlab();
    gitlabCustom.configuration = {
        username: 'custom-user',
        token: 'abcdef',
    };

    await expect(gitlabCustom.getAuthPull()).resolves.toEqual({
        username: 'custom-user',
        password: 'abcdef',
    });
});

testRegistryProvider(Gitlab, {
    token: 'abcdef',
});
