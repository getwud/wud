// @ts-nocheck
import { ValidationError } from 'joi';
import { httpRequest } from '../../../http/client';

jest.mock('../../../http/client', () => ({
    httpRequest: jest.fn(),
}));
import Apprise from './Apprise';
import Trigger from '../Trigger';

const apprise = new Apprise();

const configurationValid = {
    url: 'http://xxx.com',
    urls: 'maito://user:pass@gmail.com',
    threshold: 'all',
    auto: true,
    once: true,
    mode: 'simple',

    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',

    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${container.result && container.result.link ? "\\n" + container.result.link : ""}',

    batchtitle: '${containers.length} updates available',
};

beforeEach(async () => {
    jest.resetAllMocks();
});

test('validateConfiguration should return validated configuration when valid', async () => {
    const validatedConfiguration =
        apprise.validateConfiguration(configurationValid);
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
        preload: false,
        rollbacktitle: Trigger.DEFAULT_ROLLBACK_TITLE,
        events: ['available'],
        successtitle: 'Update SUCCESS for ${container.name}',
        successbody:
            'Container ${container.name} has been successfully updated.',
        failuretitle: 'Update FAILED for ${container.name}',
        failurebody: 'Container ${container.name} update failed: ${error}',
        rollbackbody: Trigger.DEFAULT_ROLLBACK_BODY,
        checkfailuretitle: Trigger.DEFAULT_CHECK_FAILURE_TITLE,
        checkfailurebody: Trigger.DEFAULT_CHECK_FAILURE_BODY,
        checkfailurebatchtitle: Trigger.DEFAULT_CHECK_FAILURE_BATCH_TITLE,
    });
});

test('validateConfiguration should throw error when invalid', async () => {
    const configuration = {
        url: 'git://xxx.com',
    };
    expect(() => {
        apprise.validateConfiguration(configuration);
    }).toThrow(ValidationError);
});

test('validateConfiguration should throw error when urls and config are set at the same time', async () => {
    const configuration = {
        ...configurationValid,
        config: 'config',
    };
    expect(() => {
        apprise.validateConfiguration(configuration);
    }).toThrow(ValidationError);
});

test('trigger should send POST http request to notify endpoint', async () => {
    apprise.configuration = configurationValid;
    const container = {
        name: 'container1',
        image: {
            tag: {
                value: '1.0.0',
            },
        },
        result: {
            tag: '2.0.0',
        },
        updateAvailable: true,
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
            semverDiff: 'major',
        },
    };
    httpRequest.mockResolvedValue({ data: {} });
    await apprise.trigger(container);
    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            urls: 'maito://user:pass@gmail.com',
            title: 'New tag found for container container1',
            body: 'Container container1 running with tag 1.0.0 can be updated to tag 2.0.0',
            format: 'text',
            type: 'info',
        },

        method: 'POST',
        url: 'http://xxx.com/notify',
    });
});

test('trigger should use config and tag when configured', async () => {
    apprise.configuration = {
        url: 'http://xxx.com',
        config: 'myconfig',
        tag: 'mytag',
    };

    const container = {
        name: 'test',
        updateKind: { kind: 'tag', localValue: '1.0', remoteValue: '2.0' },
    };
    httpRequest.mockResolvedValue({ data: {} });
    await apprise.trigger(container);

    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            title: expect.any(String),
            body: expect.any(String),
            format: 'text',
            type: 'info',
            tag: 'mytag',
        },

        method: 'POST',
        url: 'http://xxx.com/notify/myconfig',
    });
});

test('trigger should use config without tag', async () => {
    apprise.configuration = {
        url: 'http://xxx.com',
        config: 'myconfig',
    };

    const container = {
        name: 'test',
        updateKind: { kind: 'tag', localValue: '1.0', remoteValue: '2.0' },
    };
    httpRequest.mockResolvedValue({ data: {} });
    await apprise.trigger(container);

    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            title: expect.any(String),
            body: expect.any(String),
            format: 'text',
            type: 'info',
        },

        method: 'POST',
        url: 'http://xxx.com/notify/myconfig',
    });
});

test('triggerBatch should send batch notification', async () => {
    apprise.configuration = {
        url: 'http://xxx.com',
        urls: 'mailto://test@example.com',
    };

    const containers = [
        {
            name: 'test1',
            updateKind: { kind: 'tag', localValue: '1.0', remoteValue: '2.0' },
        },
        {
            name: 'test2',
            updateKind: { kind: 'tag', localValue: '1.1', remoteValue: '2.1' },
        },
    ];

    httpRequest.mockResolvedValue({ data: {} });
    await apprise.triggerBatch(containers);

    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            urls: 'mailto://test@example.com',
            title: expect.any(String),
            body: expect.any(String),
            format: 'text',
            type: 'info',
        },

        method: 'POST',
        url: 'http://xxx.com/notify',
    });
});

test('triggerBatch should use config and tag when configured', async () => {
    apprise.configuration = {
        url: 'http://xxx.com',
        config: 'myconfig',
        tag: 'mytag',
    };

    const containers = [
        {
            name: 'test1',
            updateKind: { kind: 'tag', localValue: '1.0', remoteValue: '2.0' },
        },
        {
            name: 'test2',
            updateKind: { kind: 'tag', localValue: '1.1', remoteValue: '2.1' },
        },
    ];

    httpRequest.mockResolvedValue({ data: {} });
    await apprise.triggerBatch(containers);

    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            tag: 'mytag',
            title: expect.any(String),
            body: expect.any(String),
            format: 'text',
            type: 'info',
        },

        method: 'POST',
        url: 'http://xxx.com/notify/myconfig',
    });
});

test('triggerBatch should use config without tag', async () => {
    apprise.configuration = {
        url: 'http://xxx.com',
        config: 'myconfig',
    };

    const containers = [
        {
            name: 'test1',
            updateKind: { kind: 'tag', localValue: '1.0', remoteValue: '2.0' },
        },
        {
            name: 'test2',
            updateKind: { kind: 'tag', localValue: '1.1', remoteValue: '2.1' },
        },
    ];

    httpRequest.mockResolvedValue({ data: {} });
    await apprise.triggerBatch(containers);

    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            title: expect.any(String),
            body: expect.any(String),
            format: 'text',
            type: 'info',
        },

        method: 'POST',
        url: 'http://xxx.com/notify/myconfig',
    });
});

test('maskConfiguration should mask urls', async () => {
    apprise.configuration = {
        url: 'http://xxx.com',
        urls: 'mailto://secret@example.com',
    };

    const masked = apprise.maskConfiguration();

    expect(masked.url).toBe('http://xxx.com');
    expect(masked.urls).toBe('m*************************m');
});

test('maskConfiguration should mask password in url when username and password are provided', async () => {
    apprise.configuration = {
        url: 'https://user:password@example.com',
        urls: 'mailto://secret@example.com',
    };

    const masked = apprise.maskConfiguration();

    expect(masked.url).toBe('https://user:******@example.com');
    expect(masked.urls).toBe('m*************************m');
});

test('maskConfiguration should mask url path and query when present', async () => {
    apprise.configuration = {
        url: 'https://example.com/notify/secret?token=abc',
        urls: 'mailto://secret@example.com',
    };

    const masked = apprise.maskConfiguration();

    expect(masked.url).toBe('https://example.com/***?***');
});

test('maskConfiguration should leave url untouched when only username is present', async () => {
    apprise.configuration = {
        url: 'https://user@example.com',
        urls: 'mailto://secret@example.com',
    };

    const masked = apprise.maskConfiguration();

    expect(masked.url).toBe('https://user@example.com');
});

test('maskConfiguration should handle malformed or invalid url format safely', async () => {
    apprise.configuration = {
        url: 'invalid-url',
        urls: 'mailto://secret@example.com',
    };

    const masked = apprise.maskConfiguration();

    expect(masked.url).toBe('invalid-url');
});

test('maskConfiguration should handle undefined url safely', async () => {
    apprise.configuration = {
        urls: 'mailto://secret@example.com',
    };

    const masked = apprise.maskConfiguration();

    expect(masked.url).toBeUndefined();
});

test('triggerRollback should post the rollback report to Apprise', async () => {
    apprise.configuration = configurationValid;
    httpRequest.mockResolvedValue({ data: 'ok' });

    const report = {
        scope: 'container',
        container: { name: 'web' },
        oldImageRef: 'test/web:1.0.0',
        newImageRef: 'test/web:2.0.0',
        reason: 'unhealthy',
        status: 'succeeded',
    };

    await apprise.triggerRollback(report);

    expect(httpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
            method: 'POST',
            url: 'http://xxx.com/notify',
            body: expect.objectContaining({ type: 'warning' }),
        }),
    );
});
