// @ts-nocheck
import Forgejo from './Forgejo';

const forgejo = new Forgejo();
forgejo.configuration = {
    login: 'login',
    password: 'password',
    url: 'https://forgejo.acme.com',
};

test('normalizeImage should return the proper registry v2 endpoint', async () => {
    expect(
        forgejo.normalizeImage({
            name: 'test/image',
            registry: {
                url: 'forgejo.acme.com/test/image',
            },
        }),
    ).toStrictEqual({
        name: 'test/image',
        registry: {
            url: 'https://forgejo.acme.com/v2',
        },
    });
});

test('validateConfiguration should default url to https://code.forgejo.org', () => {
    const defaultForgejo = new Forgejo();
    expect(defaultForgejo.validateConfiguration({})).toStrictEqual({
        url: 'https://code.forgejo.org',
        concurrency: 2,
    });
});

test('init should default url to https://code.forgejo.org when missing', async () => {
    const defaultForgejo = new Forgejo();
    defaultForgejo.configuration = {};
    await defaultForgejo.init();
    expect(defaultForgejo.configuration.url).toBe('https://code.forgejo.org');
});
