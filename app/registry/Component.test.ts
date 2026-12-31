// @ts-nocheck
import Component from './Component';

beforeEach(async () => {
    jest.resetAllMocks();
});

test('mask should mask with * when called with defaults', async () => {
    expect(Component.mask('abcdefgh')).toStrictEqual('a******h');
});

test('mask should mask with § when called with § masking char', async () => {
    expect(Component.mask('abcdefgh', 1, '§')).toStrictEqual('a§§§§§§h');
});

test('mask should mask with § and keep 3 chars when called with § masking char and a number of 3', async () => {
    expect(Component.mask('abcdefgh', 3, '§')).toStrictEqual('abc§§fgh');
});

test('mask should return undefined when value is undefined', async () => {
    expect(Component.mask(undefined)).toStrictEqual(undefined);
});

test('mask should not fail when mask is longer than original string', async () => {
    expect(Component.mask('abc', 5)).toStrictEqual('***');
});

test('maskUrlPassword should mask password in url with username and password', async () => {
    expect(
        Component.maskUrlPassword('https://user:password@example.com'),
    ).toStrictEqual('https://user:******@example.com');
});

test('maskUrlPassword should mask password in url with port and path', async () => {
    expect(
        Component.maskUrlPassword(
            'https://user:secret@example.com:8080/notify',
        ),
    ).toStrictEqual('https://user:******@example.com:8080/notify');
});

test('maskUrlPassword should keep url untouched when no password is present', async () => {
    expect(Component.maskUrlPassword('http://xxx.com')).toStrictEqual(
        'http://xxx.com',
    );
    expect(Component.maskUrlPassword('https://user@example.com')).toStrictEqual(
        'https://user@example.com',
    );
});

test('maskUrlPassword should handle malformed or invalid url safely', async () => {
    expect(Component.maskUrlPassword('invalid-url')).toStrictEqual(
        'invalid-url',
    );
    expect(Component.maskUrlPassword('://bad')).toStrictEqual('://bad');
    expect(Component.maskUrlPassword('')).toStrictEqual('');
    expect(Component.maskUrlPassword(undefined)).toBeUndefined();
});

test('maskUrl should mask embedded password and query string', () => {
    expect(
        Component.maskUrl(
            'https://user:secret@example.com:8443/api/v1?token=abc&foo=bar',
        ),
    ).toStrictEqual('https://user:******@example.com:8443/api/v1?***');
    expect(
        Component.maskUrl('mqtt://admin:s3cr3t@broker.local:1883'),
    ).toStrictEqual('mqtt://admin:******@broker.local:1883');
    expect(
        Component.maskUrl('https://:onlypass@example.com/hook'),
    ).toStrictEqual('https://:******@example.com/hook');
});

test('maskUrl should redact non-root path when maskPath is true', () => {
    expect(
        Component.maskUrl(
            'https://user:secret@example.com/hooks/secret-token?k=v',
            { maskPath: true },
        ),
    ).toStrictEqual('https://user:******@example.com/***?***');
    expect(
        Component.maskUrl('https://example.com/hooks/secret', {
            maskPath: true,
        }),
    ).toStrictEqual('https://example.com/***');
    expect(
        Component.maskUrl('https://example.com', { maskPath: true }),
    ).toStrictEqual('https://example.com');
    expect(
        Component.maskUrl('https://example.com/', { maskPath: true }),
    ).toStrictEqual('https://example.com/');
});

test('maskUrl should mask standalone username only when maskUsername is true', () => {
    expect(Component.maskUrl('https://user@example.com')).toStrictEqual(
        'https://user@example.com',
    );
    expect(
        Component.maskUrl('nats://secret-token@nats.local:4222', {
            maskUsername: true,
        }),
    ).toStrictEqual('nats://******@nats.local:4222');
});

test('maskUrl should handle schemeless host:port and invalid values safely', () => {
    expect(Component.maskUrl('broker1:9092')).toStrictEqual('broker1:9092');
    expect(Component.maskUrl('user:pass@broker1:9092')).toStrictEqual(
        'user:******@broker1:9092',
    );
    expect(Component.maskUrl('invalid-url')).toStrictEqual('invalid-url');
    expect(Component.maskUrl('://bad')).toStrictEqual('://bad');
    expect(Component.maskUrl('')).toStrictEqual('');
    expect(Component.maskUrl(undefined)).toBeUndefined();
});

test('maskUrlList should mask comma-separated strings and arrays', () => {
    expect(
        Component.maskUrlList(
            'nats://tok@nats1:4222, nats://u:p@nats2:4222?opt=1, nats3:4222',
            { maskUsername: true },
        ),
    ).toStrictEqual(
        'nats://******@nats1:4222, nats://u:******@nats2:4222?***, nats3:4222',
    );
    expect(
        Component.maskUrlList(['user:pass@broker1:9092', 'broker2:9092']),
    ).toStrictEqual(['user:******@broker1:9092', 'broker2:9092']);
    expect(Component.maskUrlList(undefined)).toBeUndefined();
});

test('getId should return the concatenation $type.$name', async () => {
    const component = new Component();
    component.register('kind', 'type', 'name', { x: 'x' });
    expect(component.getId()).toEqual('type.name');
});

test('register should call validateConfiguration and init methods of the component', async () => {
    const component = new Component();
    const spyValidateConsiguration = jest.spyOn(
        component,
        'validateConfiguration',
    );
    const spyInit = jest.spyOn(component, 'init');
    component.register('kind', 'type', 'name', { x: 'x' });
    expect(spyValidateConsiguration).toHaveBeenCalledWith({ x: 'x' });
    expect(spyInit).toHaveBeenCalledTimes(1);
});

test('register should not call init when validateConfiguration fails', async () => {
    const component = new Component();
    component.validateConfiguration = () => {
        throw new Error('validation failed');
    };
    const spyInit = jest.spyOn(component, 'init');
    await expect(
        component.register('type', 'name', { x: 'x' }),
    ).rejects.toThrow('validation failed');
    expect(spyInit).toHaveBeenCalledTimes(0);
});

test('register should throw when init fails', async () => {
    const component = new Component();
    component.init = () => {
        throw new Error('init failed');
    };
    await expect(
        component.register('type', 'name', { x: 'x' }),
    ).rejects.toThrow('init failed');
});
