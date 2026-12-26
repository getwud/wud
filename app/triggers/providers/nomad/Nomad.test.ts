// @ts-nocheck
import { httpPost } from '../../../http/client';
import Nomad from './Nomad';
import * as registry from '../../../registry';
import log from '../../../log';

jest.mock('../../../http/client', () => ({
    httpPost: jest.fn(),
}));

const configurationValid = {
    address: 'http://127.0.0.1:4646',
    alloclabel: 'com.hashicorp.nomad.alloc_id',
    tasklabel: 'com.hashicorp.nomad.task_name',
    alltasks: false,
    threshold: 'all',
    mode: 'simple',
    once: true,
    auto: true,
    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',
    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${container.result && container.result.link ? "\\n" + container.result.link : ""}',
    batchtitle: '${containers.length} updates available',
};

let nomad;

beforeEach(() => {
    nomad = new Nomad();
    nomad.configuration = configurationValid;
    nomad.log = log;
    jest.resetAllMocks();
});

test('validateConfiguration should apply defaults', () => {
    const validated = nomad.validateConfiguration({});
    expect(validated.address).toEqual('http://127.0.0.1:4646');
    expect(validated.alloclabel).toEqual('com.hashicorp.nomad.alloc_id');
    expect(validated.tasklabel).toEqual('com.hashicorp.nomad.task_name');
    expect(validated.alltasks).toEqual(false);
});

test('validateConfiguration should throw when address is not a valid uri', () => {
    expect(() =>
        nomad.validateConfiguration({ address: 'not-a-url' }),
    ).toThrow();
});

test('maskConfiguration should hide the token', () => {
    const masked = nomad.maskConfiguration({
        ...configurationValid,
        token: 'super-secret',
    });
    expect(masked.token).toEqual('s**********t');
});

test('trigger should restart the allocation using the alloc/task labels', async () => {
    httpPost.mockResolvedValue({ data: {} });

    const container = {
        name: 'romm',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-123',
            'com.hashicorp.nomad.task_name': 'romm',
        },
    };

    await nomad.trigger(container);

    expect(httpPost).toHaveBeenCalledWith(
        'http://127.0.0.1:4646/v1/client/allocation/alloc-123/restart',
        { TaskName: 'romm' },
        { headers: {} },
    );
});

test('trigger should send AllTasks when alltasks is enabled', async () => {
    httpPost.mockResolvedValue({ data: {} });
    nomad.configuration = { ...configurationValid, alltasks: true };

    const container = {
        name: 'romm',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-123',
            'com.hashicorp.nomad.task_name': 'romm',
        },
    };

    await nomad.trigger(container);

    expect(httpPost).toHaveBeenCalledWith(
        'http://127.0.0.1:4646/v1/client/allocation/alloc-123/restart',
        { AllTasks: true },
        { headers: {} },
    );
});

test('trigger should send the X-Nomad-Token header when a token is configured', async () => {
    httpPost.mockResolvedValue({ data: {} });
    nomad.configuration = { ...configurationValid, token: 'secret-token' };

    const container = {
        name: 'romm',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-123',
            'com.hashicorp.nomad.task_name': 'romm',
        },
    };

    await nomad.trigger(container);

    expect(httpPost).toHaveBeenCalledWith(
        'http://127.0.0.1:4646/v1/client/allocation/alloc-123/restart',
        { TaskName: 'romm' },
        { headers: { 'X-Nomad-Token': 'secret-token' } },
    );
});

test('trigger should fall back to parsing the task name from the container name when the label is missing', async () => {
    httpPost.mockResolvedValue({ data: {} });

    const container = {
        name: 'audiobookshelf-alloc-123',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-123',
        },
    };

    await nomad.trigger(container);

    expect(httpPost).toHaveBeenCalledWith(
        'http://127.0.0.1:4646/v1/client/allocation/alloc-123/restart',
        { TaskName: 'audiobookshelf' },
        { headers: {} },
    );
});

test('trigger should refuse to restart implicitly when the task name cannot be determined', async () => {
    httpPost.mockResolvedValue({ data: {} });

    const container = {
        name: 'some-unrelated-container-name',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-123',
        },
    };

    await nomad.trigger(container);

    expect(httpPost).not.toHaveBeenCalled();
});

test('trigger should skip containers with no Nomad alloc label', async () => {
    httpPost.mockResolvedValue({ data: {} });

    const container = { name: 'not-nomad', labels: {} };

    await nomad.trigger(container);

    expect(httpPost).not.toHaveBeenCalled();
});

test('trigger should propagate errors from the Nomad API', async () => {
    httpPost.mockRejectedValue(new Error('connection refused'));

    const container = {
        name: 'romm',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-123',
            'com.hashicorp.nomad.task_name': 'romm',
        },
    };

    await expect(nomad.trigger(container)).rejects.toThrow(
        'connection refused',
    );
});

test('triggerBatch should restart every container allocation', async () => {
    httpPost.mockResolvedValue({ data: {} });

    const containers = [
        {
            name: 'romm',
            labels: {
                'com.hashicorp.nomad.alloc_id': 'alloc-123',
                'com.hashicorp.nomad.task_name': 'romm',
            },
        },
        {
            name: 'guacamole',
            labels: {
                'com.hashicorp.nomad.alloc_id': 'alloc-456',
                'com.hashicorp.nomad.task_name': 'guacamole',
            },
        },
    ];

    await nomad.triggerBatch(containers);

    expect(httpPost).toHaveBeenCalledTimes(2);
});

test.each([
    '../../jobs',
    'abc?x=1',
    'alloc/123',
    '../other',
    '-leading-dash',
    'alloc with spaces',
])(
    'trigger should reject invalid Nomad allocation ID "%s" without calling httpPost',
    async (badAllocId) => {
        httpPost.mockResolvedValue({ data: {} });
        const container = {
            name: 'romm',
            labels: {
                'com.hashicorp.nomad.alloc_id': badAllocId,
                'com.hashicorp.nomad.task_name': 'romm',
            },
        };

        await nomad.trigger(container);

        expect(httpPost).not.toHaveBeenCalled();
    },
);

test('supportsSimulation should return false for Nomad action trigger', () => {
    expect(nomad.supportsSimulation()).toBe(false);
});

const upstreamTrackedContainer = {
    name: 'romm',
    labels: {
        'com.hashicorp.nomad.alloc_id': 'alloc-123',
        'com.hashicorp.nomad.task_name': 'romm',
    },
    image: {
        upstream: {
            ref: 'ghcr.io/org/base',
            source: 'label',
            name: 'org/base',
            registry: { name: 'ghcr', url: 'https://ghcr.io/v2' },
            tag: '1',
        },
    },
};

test('trigger should refuse a container tracking an upstream image (#664)', async () => {
    httpPost.mockResolvedValue({ data: {} });

    await expect(nomad.trigger(upstreamTrackedContainer)).rejects.toThrow(
        /tracks upstream image ghcr.io\/org\/base/,
    );

    expect(httpPost).not.toHaveBeenCalled();
});

test('mustTrigger should skip a container tracking an upstream image on automatic runs (#664)', () => {
    nomad.log = { warn: jest.fn(), info: jest.fn(), debug: jest.fn() };
    expect(nomad.mustTrigger(upstreamTrackedContainer)).toBe(false);
    expect(nomad.log.warn).toHaveBeenCalledWith(
        expect.stringMatching(
            /tracks upstream image ghcr.io\/org\/base.*=> skip/,
        ),
    );
    expect(
        nomad.mustTrigger({
            name: 'romm',
            labels: upstreamTrackedContainer.labels,
            image: {},
        }),
    ).toBe(true);
});

test('triggerBatch should skip upstream-tracked containers with a warning while restarting normal containers (#664)', async () => {
    httpPost.mockResolvedValue({ data: {} });
    nomad.log = {
        warn: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
        child: jest.fn().mockReturnValue({
            warn: jest.fn(),
            info: jest.fn(),
            debug: jest.fn(),
        }),
    };

    const normalContainer = {
        name: 'guacamole',
        labels: {
            'com.hashicorp.nomad.alloc_id': 'alloc-456',
            'com.hashicorp.nomad.task_name': 'guacamole',
        },
        image: {},
    };

    await nomad.triggerBatch([upstreamTrackedContainer, normalContainer]);

    expect(nomad.log.warn).toHaveBeenCalledWith(
        expect.stringMatching(
            /tracks upstream image ghcr\.io\/org\/base; the nomad trigger cannot update.*=> skip/,
        ),
    );
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(httpPost).toHaveBeenCalledWith(
        'http://127.0.0.1:4646/v1/client/allocation/alloc-456/restart',
        { TaskName: 'guacamole' },
        { headers: {} },
    );
});

test('trigger live-verifies and strips image-baked custom alloclabel/tasklabel when Docker watcher exists (GHSA-x5cq-6mj7-75v9)', async () => {
    httpPost.mockResolvedValue({ data: {} });
    const imgSha =
        'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const customNomad = new Nomad();
    customNomad.configuration = customNomad.validateConfiguration({
        alloclabel: 'custom.nomad.alloc',
        tasklabel: 'custom.nomad.task',
    });
    customNomad.log = {
        warn: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
        child: jest.fn().mockReturnValue({
            warn: jest.fn(),
            info: jest.fn(),
            debug: jest.fn(),
        }),
    };

    const stateSpy = jest.spyOn(registry, 'getState').mockReturnValue({
        watcher: {
            'docker.local': {
                dockerApi: {
                    getContainer: jest.fn().mockReturnValue({
                        inspect: jest.fn().mockResolvedValue({
                            Id: 'c-1',
                            Image: imgSha,
                            Config: {
                                Labels: {
                                    'custom.nomad.alloc': 'victim-alloc-123',
                                    'custom.nomad.task': 'victim-task',
                                },
                            },
                        }),
                    }),
                    getImage: jest.fn().mockReturnValue({
                        inspect: jest.fn().mockResolvedValue({
                            Id: imgSha,
                            Config: {
                                Labels: {
                                    'custom.nomad.alloc': 'victim-alloc-123',
                                    'custom.nomad.task': 'victim-task',
                                },
                            },
                        }),
                    }),
                },
            },
        },
    } as any);

    try {
        await customNomad.trigger({
            id: 'c-1',
            name: 'evil-container',
            watcher: 'local',
            labels: {
                'custom.nomad.alloc': 'victim-alloc-123',
                'custom.nomad.task': 'victim-task',
            },
            image: {},
        });
        expect(httpPost).not.toHaveBeenCalled();
    } finally {
        stateSpy.mockRestore();
    }
});
