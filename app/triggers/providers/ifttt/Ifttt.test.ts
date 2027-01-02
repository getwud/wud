// @ts-nocheck
import { ValidationError } from 'joi';
import { httpRequest } from '../../../http/client';

jest.mock('../../../http/client', () => ({
    httpRequest: jest.fn(),
}));

import Ifttt from './Ifttt';
import Trigger from '../Trigger';

const ifttt = new Ifttt();

const configurationValid = {
    key: 'secret',
    event: 'wud-image',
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

beforeEach(async () => {
    jest.resetAllMocks();
});

test('validateConfiguration should return validated configuration when valid', async () => {
    const validatedConfiguration =
        ifttt.validateConfiguration(configurationValid);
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

test('validateConfiguration should apply_default_configuration', async () => {
    const validatedConfiguration = ifttt.validateConfiguration({
        key: configurationValid.key,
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

test('validateConfiguration should throw error when invalid', async () => {
    const configuration = {};
    expect(() => {
        ifttt.validateConfiguration(configuration);
    }).toThrow(ValidationError);
});

test('maskConfiguration should mask sensitive data', async () => {
    ifttt.configuration = {
        key: 'key',
        event: 'event',
    };
    expect(ifttt.maskConfiguration()).toEqual({
        key: 'k*y',
        event: 'event',
    });
});

test('trigger should send http request to IFTTT', async () => {
    ifttt.configuration = {
        key: 'key',
        event: 'event',
    };
    const container = {
        name: 'container1',
        result: {
            tag: '2.0.0',
        },
    };
    httpRequest.mockResolvedValue({ data: {} });
    await ifttt.trigger(container);
    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            value1: 'container1',
            value2: '2.0.0',
            value3: '{"name":"container1","result":{"tag":"2.0.0"}}',
        },
        headers: {
            'Content-Type': 'application/json',
        },
        method: 'POST',

        url: 'https://maker.ifttt.com/trigger/event/with/key/key',
        responseType: 'text',
    });
});

test('trigger should default value2 to empty string when container.result is missing', async () => {
    ifttt.configuration = {
        key: 'key',
        event: 'event',
    };
    const container = {
        name: 'container1',
    };
    httpRequest.mockResolvedValue({ data: {} });
    await ifttt.trigger(container);
    expect(httpRequest).toHaveBeenCalledWith({
        body: {
            value1: 'container1',
            value2: '',
            value3: '{"name":"container1"}',
        },
        headers: {
            'Content-Type': 'application/json',
        },
        method: 'POST',
        url: 'https://maker.ifttt.com/trigger/event/with/key/key',
        responseType: 'text',
    });
});

test('supportsSimulation should return true', () => {
    expect(ifttt.supportsSimulation()).toBe(true);
});
