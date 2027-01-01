// @ts-nocheck
import { ValidationError } from 'joi';

const mockSend = jest.fn();
const mockClose = jest.fn().mockResolvedValue(undefined);
const mockStringSerializers = { key: jest.fn(), value: jest.fn() };

jest.mock('@platformatic/kafka', () => ({
    Producer: jest.fn().mockImplementation(() => ({
        send: mockSend,
        close: mockClose,
    })),
    stringSerializers: mockStringSerializers,
}));

import { Producer } from '@platformatic/kafka';
import Kafka from './Kafka';
import Trigger from '../Trigger';

const kafka = new Kafka();

const configurationValid = {
    brokers: 'broker1:9000, broker2:9000',
    topic: 'wud-container',
    clientId: 'wud',
    ssl: false,
    threshold: 'all',
    mode: 'simple',
    once: true,
    auto: true,
    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',

    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${digestVersions}${container.result && container.result.link ? "\\n" + container.result.link : ""}',

    batchtitle: '${containers.length} updates available',
    preload: false,
    rollbacktitle: Trigger.DEFAULT_ROLLBACK_TITLE,
    events: ['available'],
    successtitle: 'Update SUCCESS for ${container.name}',
    successbody: 'Container ${container.name} has been successfully updated.',
    failuretitle: 'Update FAILED for ${container.name}',
    failurebody: 'Container ${container.name} update failed: ${error}',
    rollbackbody: Trigger.DEFAULT_ROLLBACK_BODY,
    checkfailuretitle: Trigger.DEFAULT_CHECK_FAILURE_TITLE,
    checkfailurebody: Trigger.DEFAULT_CHECK_FAILURE_BODY,
    checkfailurebatchtitle: Trigger.DEFAULT_CHECK_FAILURE_BATCH_TITLE,
};

beforeEach(async () => {
    jest.clearAllMocks();
    mockSend.mockImplementation((params) => Promise.resolve(params));
    mockClose.mockResolvedValue(undefined);
});

test('validateConfiguration should return validated configuration when valid', async () => {
    const validatedConfiguration =
        kafka.validateConfiguration(configurationValid);
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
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

test('validateConfiguration should apply_default_configuration', async () => {
    const validatedConfiguration = kafka.validateConfiguration({
        brokers: 'broker1:9000, broker2:9000',
    });
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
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

test('validateConfiguration should validate_optional_authentication', async () => {
    const validatedConfiguration = kafka.validateConfiguration({
        ...configurationValid,
        authentication: {
            user: 'user',
            password: 'password',
        },
    });
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
        authentication: {
            user: 'user',
            password: 'password',
            type: 'PLAIN',
        },
    });
});

test('validateConfiguration should throw error when invalid', async () => {
    const configuration = {
        ssl: 'whynot',
    };
    expect(() => {
        kafka.validateConfiguration(configuration);
    }).toThrow(ValidationError);
});

test('maskConfiguration should mask sensitive data', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000, broker2:9000',
        topic: 'wud-image',
        clientId: 'wud',
        ssl: false,
        authentication: {
            type: 'PLAIN',
            user: 'user',
            password: 'password',
        },
    };
    expect(kafka.maskConfiguration()).toEqual({
        brokers: 'broker1:9000, broker2:9000',
        topic: 'wud-image',
        clientId: 'wud',
        ssl: false,
        authentication: {
            type: 'PLAIN',
            user: 'user',
            password: 'p******d',
        },
    });
});

test('maskConfiguration should not fail if no auth provided', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000, broker2:9000',
        topic: 'wud-image',
        clientId: 'wud',
        ssl: false,
    };
    expect(kafka.maskConfiguration()).toEqual({
        brokers: 'broker1:9000, broker2:9000',
        topic: 'wud-image',
        clientId: 'wud',
        ssl: false,
    });
});

test('initTrigger should init kafka producer options without ssl', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000, broker2:9000',
        topic: 'wud-image',
        clientId: 'wud',
        ssl: false,
    };
    await kafka.initTrigger();
    expect(kafka.producerOptions).toEqual({
        bootstrapBrokers: ['broker1:9000', 'broker2:9000'],
        clientId: 'wud',
    });
});

test('initTrigger should init kafka producer options with ssl and auth when configured', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000, broker2:9000',
        topic: 'wud-image',
        clientId: 'wud',
        ssl: true,
        authentication: {
            type: 'SCRAM-SHA-256',
            user: 'user',
            password: 'password',
        },
    };
    await kafka.initTrigger();
    expect(kafka.producerOptions).toEqual({
        bootstrapBrokers: ['broker1:9000', 'broker2:9000'],
        clientId: 'wud',
        tls: {},
        sasl: {
            mechanism: 'SCRAM-SHA-256',
            password: 'password',
            username: 'user',
        },
    });
});

test('trigger should post message to kafka and close producer', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000',
        topic: 'topic',
        clientId: 'wud',
        ssl: false,
    };
    await kafka.initTrigger();
    const container = {
        name: 'container1',
    };
    await kafka.trigger(container);
    expect(Producer).toHaveBeenCalledWith({
        ...kafka.producerOptions,
        serializers: mockStringSerializers,
    });
    expect(mockSend).toHaveBeenCalledWith({
        messages: [{ topic: 'topic', value: '{"name":"container1"}' }],
    });
    expect(mockClose).toHaveBeenCalledTimes(1);
});

test('triggerBatch should post all container messages and close producer', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000',
        topic: 'topic',
        clientId: 'wud',
        ssl: false,
    };
    kafka.initTrigger();
    const containers = [{ name: 'c1' }, { name: 'c2' }];
    await kafka.triggerBatch(containers);
    expect(mockSend).toHaveBeenCalledWith({
        messages: [
            { topic: 'topic', value: '{"name":"c1"}' },
            { topic: 'topic', value: '{"name":"c2"}' },
        ],
    });
    expect(mockClose).toHaveBeenCalledTimes(1);
});

test('trigger should close producer even when send rejects', async () => {
    kafka.configuration = {
        brokers: 'broker1:9000',
        topic: 'topic',
        clientId: 'wud',
        ssl: false,
    };
    kafka.initTrigger();
    mockSend.mockRejectedValueOnce(new Error('broker down'));
    await expect(kafka.trigger({ name: 'c1' })).rejects.toThrow('broker down');
    expect(mockClose).toHaveBeenCalledTimes(1);
});
