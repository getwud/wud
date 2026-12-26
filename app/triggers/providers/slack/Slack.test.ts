import { ValidationError } from 'joi';
import { Container } from '../../../model/container';
import Slack from './Slack';
import { testTriggerProvider } from '../TriggerTestHelper';

const configurationValid = {
    token: 'token',
    channel: 'channel',
    threshold: 'all',
    mode: 'simple',
    once: true,
    auto: true,
    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',

    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${container.result && container.result.link ? "\\n" + container.result.link : ""}',

    batchtitle: '${containers.length} updates available',
    disabletitle: false,
};

testTriggerProvider(Slack, configurationValid);

let slack: Slack;
let fetchSpy: jest.SpyInstance;

beforeEach(() => {
    slack = new Slack();
    fetchSpy = jest.spyOn(global, 'fetch');
});

afterEach(() => {
    jest.restoreAllMocks();
});

test('validateConfiguration should throw error when invalid', () => {
    expect(() => {
        slack.validateConfiguration({});
    }).toThrow(ValidationError);
});

test('maskConfiguration should mask sensitive data', () => {
    slack.configuration = {
        token: 'token',
        channel: 'channel',
    };
    expect(slack.maskConfiguration()).toEqual({
        token: 't***n',
        channel: 'channel',
    });
});

test('initTrigger should resolve cleanly', async () => {
    slack.configuration = { ...configurationValid };
    await expect(slack.initTrigger()).resolves.toBeUndefined();
});

test('sendMessage should POST to Slack chat.postMessage and return response on success', async () => {
    slack.configuration = { ...configurationValid };
    const apiResponse = {
        ok: true,
        channel: 'channel',
        ts: '1700000000.000100',
    };
    fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: jest.fn().mockResolvedValue(apiResponse),
    } as unknown as Response);

    const response = await slack.sendMessage('Hello Slack');

    expect(fetchSpy).toHaveBeenCalledWith(
        'https://slack.com/api/chat.postMessage',
        {
            method: 'POST',
            headers: {
                Authorization: 'Bearer token',
                'Content-Type': 'application/json; charset=utf-8',
            },
            body: JSON.stringify({
                channel: 'channel',
                text: 'Hello Slack',
            }),
        },
    );
    expect(response).toEqual(apiResponse);
});

test('sendMessage should throw on HTTP non-2xx error', async () => {
    slack.configuration = { ...configurationValid };
    fetchSpy.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: jest.fn(),
    } as unknown as Response);

    await expect(slack.sendMessage('Hello Slack')).rejects.toThrow(
        'Slack API request failed with HTTP 500 Internal Server Error',
    );
});

test('sendMessage should throw on Slack application error (HTTP 200 with ok: false)', async () => {
    slack.configuration = { ...configurationValid };
    fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: jest.fn().mockResolvedValue({
            ok: false,
            error: 'channel_not_found',
        }),
    } as unknown as Response);

    await expect(slack.sendMessage('Hello Slack')).rejects.toThrow(
        'Slack API error: channel_not_found',
    );
});

test('sendMessage should throw with unknown_error when Slack error field is missing', async () => {
    slack.configuration = { ...configurationValid };
    fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: jest.fn().mockResolvedValue({ ok: false }),
    } as unknown as Response);

    await expect(slack.sendMessage('Hello Slack')).rejects.toThrow(
        'Slack API error: unknown_error',
    );
});

test('sendMessage should propagate network errors', async () => {
    slack.configuration = { ...configurationValid };
    fetchSpy.mockRejectedValue(new Error('ECONNRESET'));

    await expect(slack.sendMessage('Hello Slack')).rejects.toThrow(
        'ECONNRESET',
    );
});

test('trigger should format text and post via fetch as expected', async () => {
    slack.configuration = { ...configurationValid };
    fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: jest.fn().mockResolvedValue({ ok: true, channel: 'channel' }),
    } as unknown as Response);

    await slack.trigger({
        id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
        name: 'homeassistant',
        watcher: 'local',
        includeTags: '^\\d+\\.\\d+.\\d+$',
        image: {
            id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
            registry: {
                url: '123456789.dkr.ecr.eu-west-1.amazonaws.com',
            },
            name: 'test',
            tag: {
                value: '2021.6.4',
                semver: true,
            },
            digest: {
                watch: false,
                repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
            },
            architecture: 'amd64',
            os: 'linux',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            link: 'https://test-2.0.0/changelog',
        },
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
        },
    } as unknown as Container);

    const requestInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const payload = JSON.parse(requestInit.body as string) as {
        channel: string;
        text: string;
    };
    expect(payload.channel).toEqual('channel');
    expect(payload.text).toEqual(
        '*New tag found for container homeassistant*\n\nContainer homeassistant running with tag 1.0.0 can be updated to tag 2.0.0\nhttps://test-2.0.0/changelog',
    );
});

test('should send message with correct text', async () => {
    slack.configuration = {
        ...configurationValid,
        simpletitle: 'Test Title',
        simplebody: 'Test Body',
    };
    const sendSpy = jest
        .spyOn(slack, 'sendMessage')
        .mockResolvedValue({ ok: true });
    await slack.trigger({} as Container);
    expect(sendSpy).toHaveBeenCalledWith('*Test Title*\n\nTest Body');
});

test('disabletitle should result in no title in message', async () => {
    slack.configuration = {
        ...configurationValid,
        simpletitle: 'Test Title',
        simplebody: 'Test Body',
        disabletitle: true,
    };

    const sendSpy = jest
        .spyOn(slack, 'sendMessage')
        .mockResolvedValue({ ok: true });
    await slack.trigger({} as Container);

    expect(sendSpy).toHaveBeenCalledWith('Test Body');
});

test('triggerBatch should send batch notification', async () => {
    slack.configuration = { ...configurationValid };
    const sendSpy = jest
        .spyOn(slack, 'sendMessage')
        .mockResolvedValue({ ok: true });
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
    ] as unknown as Container[];
    await slack.triggerBatch(containers);
    expect(sendSpy).toHaveBeenCalledWith(
        '*2 updates available*\n\n- Container container1 running with tag 1.0.0 can be updated to tag 2.0.0\n\n- Container container2 running with tag 1.1.0 can be updated to tag 2.1.0\n',
    );
});

test('triggerBatch with disabletitle should omit title', async () => {
    slack.configuration = { ...configurationValid, disabletitle: true };
    const sendSpy = jest
        .spyOn(slack, 'sendMessage')
        .mockResolvedValue({ ok: true });
    const containers = [
        {
            name: 'container1',
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '2.0.0',
            },
        },
    ] as unknown as Container[];
    await slack.triggerBatch(containers);
    expect(sendSpy).toHaveBeenCalledWith(
        '- Container container1 running with tag 1.0.0 can be updated to tag 2.0.0\n',
    );
});

test('triggerRollback should post the rollback report to the channel', async () => {
    slack.configuration = { ...configurationValid };
    const sendSpy = jest
        .spyOn(slack, 'sendMessage')
        .mockResolvedValue({ ok: true });

    await slack.triggerRollback({
        scope: 'container',
        container: { name: 'web' } as Container,
        reason: 'unhealthy',
        status: 'succeeded',
    });

    expect(sendSpy).toHaveBeenCalled();
    expect(sendSpy.mock.calls[0][0]).toContain('web');
});

test('triggerRollback with disabletitle should omit title', async () => {
    slack.configuration = { ...configurationValid, disabletitle: true };
    const sendSpy = jest
        .spyOn(slack, 'sendMessage')
        .mockResolvedValue({ ok: true });

    await slack.triggerRollback({
        scope: 'container',
        container: { name: 'web' } as Container,
        reason: 'unhealthy',
        status: 'succeeded',
    });

    expect(sendSpy).toHaveBeenCalled();
    expect(sendSpy.mock.calls[0][0]).not.toMatch(/^\*/);
    expect(sendSpy.mock.calls[0][0]).toContain('web');
});
