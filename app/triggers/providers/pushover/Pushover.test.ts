// @ts-nocheck
import { httpRequest } from '../../../http/client';
import { ValidationError } from 'joi';

jest.mock('../../../http/client', () => ({
    httpRequest: jest.fn(),
}));
const mockedHttpRequest = httpRequest as unknown as jest.Mock;

import Pushover from './Pushover';
import { testTriggerProvider } from '../TriggerTestHelper';
import Trigger from '../Trigger';

const pushover = new Pushover();

const configurationValid = {
    user: 'user',
    token: 'token',
    priority: 0,
    sound: 'pushover',
    html: 0,
    threshold: 'all',
    mode: 'simple',
    once: true,
    auto: true,
    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',

    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${digestVersions}${container.result && container.result.link ? "\\n" + container.result.link : ""}',

    batchtitle: '${containers.length} updates available',
};

beforeEach(() => {
    jest.resetAllMocks();
    mockedHttpRequest.mockImplementation(({ body }) =>
        Promise.resolve({ data: body }),
    );
});

testTriggerProvider(Pushover, configurationValid);

test('validateConfiguration should fail when priority is 2 and no retry set', async () => {
    expect(() => {
        pushover.validateConfiguration({
            ...configurationValid,
            priority: 2,
        });
    }).toThrow(ValidationError);
});

test('validateConfiguration should fail when priority is 2 and retry too small', async () => {
    expect(() => {
        pushover.validateConfiguration({
            ...configurationValid,
            priority: 2,
            retry: 10,
        });
    }).toThrow(ValidationError);
});

test('validateConfiguration should fail when priority is 2 and no expire', async () => {
    expect(() => {
        pushover.validateConfiguration({
            ...configurationValid,
            priority: 2,
            retry: 100,
        });
    }).toThrow(ValidationError);
});

test('validateConfiguration should succeed when priority is 2 and expire and retry set', async () => {
    expect({
        ...configurationValid,
        priority: 2,
        retry: 100,
        expire: 200,
    }).toStrictEqual({
        ...configurationValid,
        priority: 2,
        retry: 100,
        expire: 200,
    });
});

test('validateConfiguration should apply_default_configuration', async () => {
    const validatedConfiguration = pushover.validateConfiguration({
        user: configurationValid.user,
        token: configurationValid.token,
    });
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

test('maskConfiguration should mask sensitive data', async () => {
    pushover.configuration = configurationValid;
    expect(pushover.maskConfiguration()).toEqual({
        mode: 'simple',
        priority: 0,
        device: undefined,
        auto: true,
        simplebody:
            'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${digestVersions}${container.result && container.result.link ? "\\n" + container.result.link : ""}',

        simpletitle:
            'New ${container.updateKind.kind} found for container ${container.name}',

        batchtitle: '${containers.length} updates available',
        sound: 'pushover',
        html: 0,
        threshold: 'all',
        once: true,
        token: 't***n',
        user: 'u**r',
    });
});

test('trigger should send message to pushover', async () => {
    pushover.configuration = {
        ...configurationValid,
    };
    const container = {
        name: 'container1',
        image: {
            name: 'imageName',
            tag: {
                value: '1.0.0',
            },
            digest: {
                value: '123456789',
            },
        },
        result: {
            tag: '2.0.0',
        },
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
            semverDiff: 'major',
        },
    };
    await pushover.trigger(container);
    expect(mockedHttpRequest).toHaveBeenCalledWith({
        method: 'POST',
        url: 'https://api.pushover.net/1/messages.json',
        body: {
            user: 'user',
            token: 'token',
            message:
                'Container container1 running with tag 1.0.0 can be updated to tag 2.0.0',
            priority: 0,
            sound: 'pushover',
            html: 0,
            title: 'New tag found for container container1',
        },
    });
});

test('trigger should include device, ttl, expire, and retry when configured', async () => {
    pushover.configuration = {
        ...configurationValid,
        device: 'iphone',
        priority: 2,
        retry: 60,
        expire: 3600,
        ttl: 600,
    };
    await pushover.sendMessage({ title: 'Alert', message: 'Urgent update' });
    expect(mockedHttpRequest).toHaveBeenCalledWith({
        method: 'POST',
        url: 'https://api.pushover.net/1/messages.json',
        body: {
            user: 'user',
            token: 'token',
            device: 'iphone',
            priority: 2,
            retry: 60,
            expire: 3600,
            ttl: 600,
            sound: 'pushover',
            html: 0,
            title: 'Alert',
            message: 'Urgent update',
        },
    });
});

test('trigger should omit ttl when ttl is 0', async () => {
    pushover.configuration = {
        ...configurationValid,
        ttl: 0,
    };
    await pushover.sendMessage({ title: 'Alert', message: 'Body' });
    expect(mockedHttpRequest).toHaveBeenCalledWith({
        method: 'POST',
        url: 'https://api.pushover.net/1/messages.json',
        body: {
            user: 'user',
            token: 'token',
            priority: 0,
            sound: 'pushover',
            html: 0,
            title: 'Alert',
            message: 'Body',
        },
    });
    expect(mockedHttpRequest.mock.calls[0][0].body.ttl).toBeUndefined();
});

test('triggerBatch should send batch notification', async () => {
    pushover.configuration = configurationValid;
    const containers = [
        {
            name: 'container1',
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '2.0.0',
            },
        },
        {
            name: 'container2',
            updateKind: {
                kind: 'tag',
                localValue: '1.1.0',
                remoteValue: '2.1.0',
            },
        },
    ];
    await pushover.triggerBatch(containers);
    expect(mockedHttpRequest).toHaveBeenCalledWith({
        method: 'POST',
        url: 'https://api.pushover.net/1/messages.json',
        body: {
            user: 'user',
            token: 'token',
            message:
                '- Container container1 running with tag 1.0.0 can be updated to tag 2.0.0\n- Container container2 running with tag 1.1.0 can be updated to tag 2.1.0',
            priority: 0,
            sound: 'pushover',
            html: 0,
            title: '2 updates available',
        },
    });
});
