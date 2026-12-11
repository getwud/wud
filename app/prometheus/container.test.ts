// @ts-nocheck
jest.mock('../store/container');
jest.mock('../log');
jest.mock('../event', () => ({
    registerContainerAdded: jest.fn(),
    registerContainerUpdated: jest.fn(),
    registerContainerRemoved: jest.fn(),
}));

import * as store from '../store/container';
import * as event from '../event';
import * as container from './container';
import log from '../log';

const sampleContainers = [
    {
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        stack: 'my-stack',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'registry',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: 'version',
                semver: false,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: 'version',
        },
    },
];

beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    container.testable_reset();
    store.getContainers = jest.fn(() => sampleContainers);
});

afterEach(() => {
    jest.useRealTimers();
});

test('gauge must be populated on init when containers are in the store', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();

    onAdded(sampleContainers[0]);
    container.populateGauge();

    expect(spySet).toHaveBeenCalledWith(
        {
            id: 'container-123456789',
            image_architecture: 'arch',
            image_created: '2021-06-12T05:33:38.440Z',
            image_digest_repo: undefined,
            image_digest_watch: false,
            image_id: 'image-123456789',
            image_name: 'organization/image',
            image_os: 'os',
            image_registry_name: 'registry',
            image_registry_url: 'https://hub',
            image_tag_semver: false,
            image_tag_value: 'version',
            name: 'test',
            result_tag: 'version',
            stack: 'my-stack',
            watcher: 'test',
        },
        1,
    );
});

test('gauge must accept snoozed container properties without warning', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const snoozedContainer = {
        ...sampleContainers[0],
        isSnoozed: true,
        snoozedVersion: '2.0.0',
        snoozedUntil: 1700000000,
    };
    store.getContainers = jest.fn(() => [snoozedContainer]);
    const spyLog = jest.spyOn(log, 'warn');
    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();

    onAdded(snoozedContainer);
    container.populateGauge();

    expect(spyLog).not.toHaveBeenCalled();
    expect(spySet).toHaveBeenCalledWith(
        expect.objectContaining({
            is_snoozed: true,
            snoozed_version: '2.0.0',
            snoozed_until: 1700000000,
        }),
        1,
    );
});

test('gauge must accept a container carrying a remote version and build date', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    // result.created / result.version are resolved from the remote image config
    // for digest-watched containers. Both must be declared label names, or
    // prom-client rejects the whole label set and the container silently
    // disappears from the metrics.
    const withRemoteConfig = {
        ...sampleContainers[0],
        result: {
            tag: 'latest',
            digest: 'sha256:remote',
            created: '2026-09-02T05:35:35.550810335Z',
            version: '2.3.7',
        },
    };
    store.getContainers = jest.fn(() => [withRemoteConfig]);

    const spyLog = jest.spyOn(log, 'warn');
    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();
    spyLog.mockClear();

    onAdded(withRemoteConfig);
    container.populateGauge();

    expect(spyLog).not.toHaveBeenCalled();
    expect(spySet).toHaveBeenCalledWith(
        expect.objectContaining({
            result_created: '2026-09-02T05:35:35.550810335Z',
            result_version: '2.3.7',
        }),
        1,
    );
});

test('gauge must accept a container carrying a local image version and semverDiff rebuild', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const withImageVersion = {
        ...sampleContainers[0],
        image: {
            ...sampleContainers[0].image,
            version: '2.3.7',
        },
        updateKind: {
            kind: 'digest',
            localValue: 'sha256:1111',
            remoteValue: 'sha256:2222',
            semverDiff: 'rebuild',
        },
    };
    store.getContainers = jest.fn(() => [withImageVersion]);

    const spyLog = jest.spyOn(log, 'warn');
    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();
    spyLog.mockClear();

    onAdded(withImageVersion);
    container.populateGauge();

    expect(spyLog).not.toHaveBeenCalled();
    expect(spySet).toHaveBeenCalledWith(
        expect.objectContaining({
            image_version: '2.3.7',
            update_kind_semver_diff: 'rebuild',
        }),
        1,
    );
});

test('gauge must filter out undeclared labels without crashing or dropping container', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());
    const containerWithExtra = {
        ...sampleContainers[0],
        extra: 'extra',
    };
    store.getContainers = jest.fn(() => [containerWithExtra]);
    const spyLog = jest.spyOn(log, 'warn');
    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();
    onAdded(containerWithExtra);
    container.populateGauge();
    expect(spyLog).not.toHaveBeenCalled();
    expect(spySet).toHaveBeenCalledTimes(1);
    expect(spySet.mock.calls[0][0]).not.toHaveProperty('extra');
});

test('gauge must catch and warn when gauge.set throws an error', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());
    store.getContainers = jest.fn(() => [sampleContainers[0]]);
    const gauge = container.init();
    jest.spyOn(gauge, 'set').mockImplementation(() => {
        throw new Error('gauge error');
    });
    const spyLog = jest.spyOn(log, 'warn');
    onAdded(sampleContainers[0]);
    container.populateGauge();
    expect(spyLog).toHaveBeenCalledWith(
        expect.stringContaining(
            'Error when adding container to the metrics (gauge error)',
        ),
    );
});

test('collect should skip full rebuild when metrics are clean', async () => {
    event.registerContainerAdded.mockImplementation(() => jest.fn());
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const gauge = container.init();
    const spyReset = jest.spyOn(gauge, 'reset');
    const spySet = jest.spyOn(gauge, 'set');

    spyReset.mockClear();
    spySet.mockClear();
    container.populateGauge();

    expect(spyReset).not.toHaveBeenCalled();
    expect(spySet).not.toHaveBeenCalled();
});

test('container event should mark metrics dirty and rebuild on next collect', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();

    onAdded(sampleContainers[0]);
    container.populateGauge();

    expect(spySet).toHaveBeenCalledTimes(1);
});

test('gauge should register container with delay and cool-down labels without warning', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const coolContainer = {
        id: 'c1',
        name: 'app',
        watcher: 'test',
        delay: '24h',
        delayFrom: 'detected',
        isCoolingDown: true,
        coolingDownUntil: 1700000000000,
        image: {
            id: 'img1',
            registry: { name: 'reg', url: 'https://hub' },
            name: 'img',
            tag: { value: '1.0', semver: false },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
    };
    store.getContainers = jest.fn(() => [coolContainer]);

    const spyWarn = jest.spyOn(log, 'warn');
    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();

    onAdded(coolContainer);
    container.populateGauge();

    expect(spyWarn).not.toHaveBeenCalled();
    expect(spySet).toHaveBeenCalledWith(
        expect.objectContaining({
            delay: '24h',
            delay_from: 'detected',
            is_cooling_down: true,
            cooling_down_until: 1700000000000,
        }),
        1,
    );
});

test('gauge should register container with rich metadata labels without warning', async () => {
    let onAdded;
    event.registerContainerAdded.mockImplementation((handler) => {
        onAdded = handler;
        return jest.fn();
    });
    event.registerContainerUpdated.mockImplementation(() => jest.fn());
    event.registerContainerRemoved.mockImplementation(() => jest.fn());

    const richContainer = {
        id: 'c-rich',
        name: 'app',
        watcher: 'test',
        isOfficial: true,
        documentationUrl: 'https://docs.example.com',
        changelogUrl: 'https://github.com/example/app/releases',
        upstreamUrl: 'https://github.com/example/app',
        image: {
            id: 'img1',
            registry: { name: 'reg', url: 'https://hub' },
            name: 'img',
            tag: { value: '1.0', semver: false },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        result: {
            tag: '2.0.0',
            changelogUrl: 'https://github.com/example/app/releases/tag/2.0.0',
        },
    };
    store.getContainers = jest.fn(() => [richContainer]);

    const spyWarn = jest.spyOn(log, 'warn');
    const gauge = container.init();
    const spySet = jest.spyOn(gauge, 'set');
    spySet.mockClear();

    onAdded(richContainer);
    container.populateGauge();

    expect(spyWarn).not.toHaveBeenCalled();
    expect(spySet).toHaveBeenCalledWith(
        expect.objectContaining({
            is_official: true,
            documentation_url: 'https://docs.example.com',
            changelog_url: 'https://github.com/example/app/releases',
            upstream_url: 'https://github.com/example/app',
            result_changelog_url:
                'https://github.com/example/app/releases/tag/2.0.0',
        }),
        1,
    );
});
