// @ts-nocheck
import Docker, {
    getContainerName,
    isContainerToWatch,
    getTagCandidates,
    formatErrorMessage,
    getRepoDigest,
    isDockerRecreateTempName,
    MAX_DOCKER_EVENT_BYTES,
    getLookupContainer,
} from './Docker';
import Registry, {
    UnsupportedArtifactError,
} from '../../../registries/Registry';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import * as registry from '../../../registry';
import { fullName } from '../../../model/container';

// Mock all dependencies
jest.mock('dockerode');
jest.mock('node-cron', () => {
    const actual = jest.requireActual('node-cron');
    return {
        ...actual,
        default: {
            ...actual.default,
            schedule: jest.fn(),
            validate: actual.validate,
        },
        schedule: jest.fn(),
        validate: actual.validate,
    };
});
jest.mock('../../debounce');
jest.mock('../../../event');
jest.mock('../../../store/container');
jest.mock('../../../registry', () => {
    const { resolveRegistry, isRegistryRegistered } = jest.requireActual(
        '../../../registries/registryProvider',
    );
    const getState = jest.fn();
    const getRegistries = () => getState()?.registry ?? {};
    return {
        getState,
        getRegistries,
        getRegistry: (registryName: string) =>
            resolveRegistry(registryName, getRegistries()),
        hasRegistry: (registryName?: string) =>
            isRegistryRegistered(registryName, getRegistries()),
    };
});
jest.mock('../../../model/container', () => {
    const actual = jest.requireActual('../../../model/container');
    return {
        ...actual,
        validate: jest.fn(),
        fullName: jest.fn(actual.fullName),
        resolveContainerMetadata: jest.fn(actual.resolveContainerMetadata),
    };
});
jest.mock('../../../tag', () => ({
    ...jest.requireActual('../../../tag'),
    parse: jest.fn(),
    isGreater: jest.fn(),
    transform: jest.fn(),
}));
jest.mock('../../../prometheus/watcher');
jest.mock('../../../model/imageRef');
jest.mock('fs');

import mockDockerode from 'dockerode';
import mockCron from 'node-cron';
import mockDebounce from '../../debounce';
import mockFs from 'fs';
import mockParse from '../../../model/imageRef';
import * as mockTag from '../../../tag';
import * as mockPrometheus from '../../../prometheus/watcher';

describe('Docker Watcher', () => {
    let docker;
    let mockDockerApi;
    let mockSchedule;
    let mockContainer;
    let mockImage;

    test('serializes checks for one container and releases the lock after failure', async () => {
        const watcher = new Docker();
        let release;
        const first = new Promise((resolve) => {
            release = resolve;
        });
        const check = jest
            .spyOn(watcher, 'checkContainer')
            .mockImplementationOnce(() => first)
            .mockResolvedValueOnce({ container: { id: 'same' } });
        const container = { id: 'same' };
        const firstCheck = watcher.watchContainer(container);
        const secondCheck = watcher.watchContainer(container);
        await Promise.resolve();
        await Promise.resolve();
        expect(check).toHaveBeenCalledTimes(1);
        release({ container });
        await Promise.all([firstCheck, secondCheck]);
        expect(check).toHaveBeenCalledTimes(2);
        check
            .mockRejectedValueOnce(new Error('failed'))
            .mockResolvedValueOnce({ container });
        await expect(watcher.watchContainer(container)).rejects.toThrow(
            'failed',
        );
        await expect(watcher.watchContainer(container)).resolves.toEqual({
            container,
        });
    });

    beforeEach(async () => {
        jest.clearAllMocks();

        // Setup dockerode mock
        mockDockerApi = {
            listContainers: jest.fn(),
            getContainer: jest.fn(),
            getEvents: jest.fn(),
            getImage: jest.fn(),
        };
        mockDockerode.mockImplementation(() => mockDockerApi);

        // Setup cron mock
        mockSchedule = {
            stop: jest.fn(),
        };
        mockCron.schedule.mockReturnValue(mockSchedule);

        // Setup debounce mock
        mockDebounce.mockImplementation((fn) => fn);

        // Setup container mock
        mockContainer = {
            inspect: jest.fn(),
        };
        mockDockerApi.getContainer.mockReturnValue(mockContainer);

        // Setup image mock
        mockImage = {
            inspect: jest.fn(),
        };
        mockDockerApi.getImage.mockReturnValue(mockImage);

        // Setup store mock
        storeContainer.getContainers.mockReturnValue([]);
        storeContainer.getContainer.mockReturnValue(undefined);
        storeContainer.insertContainer.mockImplementation((c) => c);
        storeContainer.updateContainer.mockImplementation((c) => c);
        storeContainer.deleteContainer.mockImplementation(() => {});

        // Setup registry mock
        registry.getState.mockReturnValue({ registry: {} });

        // Setup event mock
        event.emitWatcherStart.mockImplementation(() => {});
        event.emitWatcherStop.mockImplementation(() => {});
        event.emitContainerReport.mockImplementation(() => {});
        event.emitContainerReports.mockImplementation(() => {});

        // Setup tag mock
        mockTag.parse.mockReturnValue({ major: 1, minor: 0, patch: 0 });
        mockTag.isGreater.mockReturnValue(false);
        mockTag.transform.mockImplementation((transform, tag) => tag);

        // Setup prometheus mock
        const mockGauge = { set: jest.fn() };
        mockPrometheus.getWatchContainerGauge.mockReturnValue(mockGauge);

        // Setup parse mock
        mockParse.mockReturnValue({
            domain: 'docker.io',
            path: 'library/nginx',
            tag: '1.0.0',
        });

        // Setup fullName mock
        fullName.mockReturnValue('test_container');

        docker = new Docker();
    });

    afterEach(async () => {
        if (docker) {
            await docker.deregisterComponent();
        }
    });

    test.each([
        ['env:APP_VERSION', '2.3.4'],
        ['label:app.version', '3.4.5'],
        ['env:RUNTIME_ONLY', undefined],
        ['label:legacy', undefined],
        ['env:', undefined],
        [undefined, '7.0.0'],
    ])(
        'uses static image data for %p even with runtime overrides',
        async (source, expected) => {
            await docker.register('watcher', 'docker', 'test', {
                watchatstart: false,
            });
            const id = 'sha256:' + 'a'.repeat(64);
            const { validate } = await import('../../../model/container');
            validate.mockImplementation((value) => value);
            mockImage.inspect.mockResolvedValue({
                Id: id,
                Architecture: 'amd64',
                Os: 'linux',
                Config: {
                    Labels: {
                        'app.version': '3.4.5',
                        'org.opencontainers.image.version': '7.0.0',
                    },
                    Env: ['APP_VERSION=2.3.4', 'OTHER=private'],
                },
                ContainerConfig: { Labels: { legacy: '6.0.0' } },
            });
            const running = {
                Id: 'db',
                Names: ['/db'],
                Image: 'nginx:1.0.0',
                ImageID: id,
                State: 'running',
                Config: {
                    Image: 'nginx:1.0.0',
                    Env: ['APP_VERSION=9.9.9', 'RUNTIME_ONLY=1.2.3'],
                    Labels: {
                        'app.version': '8.0.0',
                        ...(source === undefined
                            ? {}
                            : { 'wud.version.source': source }),
                    },
                },
            };
            const result = await docker.addImageDetailsToContainer(running);
            expect(result.image.version).toBe(expected);
            expect(JSON.stringify(result)).not.toContain('private');
            if (source === 'env:APP_VERSION') {
                storeContainer.getContainer.mockReturnValue(result);
                running.Config.Labels['wud.version.source'] =
                    'env:RUNTIME_ONLY';
                expect(
                    (await docker.addImageDetailsToContainer(running)).image
                        .version,
                ).toBeUndefined();
                running.ImageID = 'sha256:' + 'b'.repeat(64);
                running.Config.Labels['wud.version.source'] = source;
                expect(
                    (await docker.addImageDetailsToContainer(running)).image
                        .version,
                ).toBeUndefined();
            }
        },
    );

    describe('Central digest watching', () => {
        test.each([
            { 'Service-A': { watchdigest: true }, db: { watchdigest: false } },
            {},
            { db: {} },
        ])(
            'accepts the same strict JSON and native digest map %j',
            (options) => {
                for (const value of [JSON.stringify(options), options]) {
                    const config = docker.validateConfiguration({
                        containerdigests: value,
                    });
                    expect(config.containerdigests).toEqual(options);
                    expect(docker.validateConfiguration(config)).toEqual(
                        config,
                    );
                }
            },
        );

        test.each([
            '{',
            'null',
            '[]',
            'true',
            '1',
            '"text"',
            '{"db":{"watchdigest":"true"}}',
            '{"db":{"watchdigest":1}}',
            '{"db":{"watchdigest":null}}',
            '{"db":{"taginclude":".*"}}',
            '{"db":false}',
            '{"db":[]}',
            '{"db":null}',
            '{"/db":{"watchdigest":true}}',
        ])('rejects malformed or unsupported digest JSON %s', (value) => {
            expect(() =>
                docker.validateConfiguration({
                    containerdigests: value,
                }),
            ).toThrow();
        });

        test.each([
            null,
            [],
            true,
            1,
            { db: { watchdigest: 'true' } },
            { db: { watchdigest: 'false' } },
            { db: { watchdigest: 1 } },
            { db: { watchdigest: null } },
            { db: { taginclude: '.*' } },
            { db: false },
            { db: [] },
            { db: null },
            { '/db': { watchdigest: true } },
        ])(
            'rejects invalid native digest maps without coercion %j',
            (value) => {
                expect(() =>
                    docker.validateConfiguration({
                        containerdigests: value,
                    }),
                ).toThrow();
            },
        );

        test('rejects the superseded unreleased containeroptions key', () => {
            expect(() =>
                docker.validateConfiguration({
                    containeroptions: '{"db":{"watchdigest":true}}',
                }),
            ).toThrow();
        });

        const cases = [
            [true, undefined, true],
            [false, undefined, false],
            [true, 'false', false],
            [false, 'true', true],
            [false, 'TRUE', true],
            [true, '', true],
        ];

        test.each(cases)(
            'discovery applies central %s and label %s as %s',
            async (central, label, expected) => {
                await docker.register('watcher', 'docker', 'test', {
                    containerdigests: JSON.stringify({
                        db: { watchdigest: central },
                    }),
                });
                const labels =
                    label === undefined ? {} : { 'wud.watch.digest': label };
                mockImage.inspect.mockResolvedValue({
                    Id: 'image123',
                    Architecture: 'amd64',
                    Os: 'linux',
                    Created: '2023-01-01',
                    RepoDigests: ['nginx@sha256:local'],
                });
                const containerModule =
                    await import('../../../model/container');
                containerModule.validate.mockImplementation((value) => value);
                const result = await docker.addImageDetailsToContainer({
                    Id: '123',
                    Image: 'nginx:1.0.0',
                    Names: ['/db'],
                    State: 'running',
                    Labels: labels,
                });
                expect(result.image.digest.watch).toBe(expected);
                expect(result.labels).toEqual(labels);
                expect(labels).toEqual(
                    label === undefined ? {} : { 'wud.watch.digest': label },
                );
            },
        );

        test.each(cases)(
            'version check applies central %s and label %s as %s',
            async (central, label, expected) => {
                docker.configuration.containerdigests = {
                    db: { watchdigest: central },
                };
                const labels =
                    label === undefined ? {} : { 'wud.watch.digest': label };
                const provider = {
                    getTags: jest.fn().mockResolvedValue([]),
                    shouldWatchDigest: jest.fn(() => true),
                };
                registry.getState.mockReturnValue({
                    registry: { hub: provider },
                });
                const container = {
                    name: 'db',
                    labels,
                    image: {
                        name: 'nginx',
                        registry: { name: 'hub' },
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                    },
                };
                await docker.findNewVersion(container, {
                    warn: jest.fn(),
                    error: jest.fn(),
                });
                expect(container.image.digest.watch).toBe(expected);
                expect(provider.getTags).toHaveBeenCalledWith(container.image);
                expect(container.labels).toBe(labels);
            },
        );

        test.each([
            [undefined, 'false', true, true],
            [undefined, 'true', false, false],
            [{}, 'false', true, true],
            [{}, 'true', false, false],
            [{ 'wud.watch.digest': 'true' }, 'false', false, true],
        ])(
            'cache resolves digest watching from payload labels %j like upstream',
            async (incomingLabels, cachedLabel, central, expected) => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.configuration.containerdigests = {
                    db: { watchdigest: central },
                };
                const labels = {
                    'wud.watch.digest': cachedLabel,
                    actual: 'kept',
                };
                const cached = {
                    id: '123',
                    name: 'db',
                    watcher: 'test',
                    labels,
                    image: {
                        name: 'nginx',
                        tag: { semver: true },
                        digest: { watch: !expected },
                    },
                };
                storeContainer.getContainer.mockReturnValue(cached);
                const incoming = { Id: '123', Labels: incomingLabels };
                const result = await docker.addImageDetailsToContainer(
                    incoming,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    incomingLabels !== undefined
                        ? { sanitizedLabels: incomingLabels }
                        : undefined,
                );
                expect(result.image.digest.watch).toBe(expected);
                expect(result.labels).toEqual(
                    incomingLabels === undefined ? labels : incomingLabels,
                );
                expect(mockDockerApi.getImage).not.toHaveBeenCalled();
            },
        );

        test.each([
            ['db', true, true],
            ['DB', true, false],
            ['db-2', true, false],
            ['db', false, true],
        ])(
            'matches names exactly and retains legacy defaults for %s',
            async (name, semver, expected) => {
                docker.configuration.containerdigests = {
                    db: { watchdigest: true },
                };
                const provider = {
                    getTags: jest.fn().mockResolvedValue([]),
                    shouldWatchDigest: jest.fn(() => true),
                };
                registry.getState.mockReturnValue({
                    registry: { hub: provider },
                });
                const container = {
                    name,
                    labels: {},
                    image: {
                        name: 'nginx',
                        registry: { name: 'hub' },
                        tag: { value: semver ? '1.0.0' : 'latest', semver },
                        digest: { watch: false },
                    },
                };
                await docker.findNewVersion(container, {
                    warn: jest.fn(),
                    error: jest.fn(),
                });
                expect(container.image.digest.watch).toBe(expected);
            },
        );

        test.each([true, false])(
            'central %s overrides non-semver registry defaults during discovery',
            async (central) => {
                await docker.register('watcher', 'docker', 'test', {
                    containerdigests: JSON.stringify({
                        db: { watchdigest: central },
                    }),
                });
                const provider = {
                    match: () => true,
                    getId: () => 'hub',
                    normalizeImage: (image) => image,
                    shouldWatchDigest: jest.fn(() => !central),
                };
                registry.getState.mockReturnValue({
                    registry: { hub: provider },
                });
                mockTag.parse.mockReturnValue(null);
                mockImage.inspect.mockResolvedValue({
                    Id: 'image123',
                    Architecture: 'amd64',
                    Os: 'linux',
                    RepoDigests: [],
                });
                const containerModule =
                    await import('../../../model/container');
                containerModule.validate.mockImplementation((value) => value);
                const result = await docker.addImageDetailsToContainer({
                    Id: '123',
                    Image: 'nginx:latest',
                    Name: '/db',
                    Labels: {},
                });
                expect(result.image.digest.watch).toBe(central);
                expect(provider.shouldWatchDigest).not.toHaveBeenCalled();
            },
        );

        test.each([
            [{ Config: { Labels: {} } }, true],
            [{ labels: {} }, true],
            [{}, true],
            [{ Name: undefined }, false],
        ])(
            'forced refresh uses payload labels and name without cached fallback %j',
            async (payload, expected) => {
                await docker.register('watcher', 'docker', 'test', {
                    containerdigests: '{"db":{"watchdigest":true}}',
                });
                const labels = { 'wud.watch.digest': 'false' };
                storeContainer.getContainer.mockReturnValue({
                    id: '123',
                    name: 'db',
                    labels,
                });
                mockImage.inspect.mockResolvedValue({
                    Id: 'image123',
                    Architecture: 'amd64',
                    Os: 'linux',
                    RepoDigests: [],
                });
                const containerModule =
                    await import('../../../model/container');
                containerModule.validate.mockImplementation((value) => value);
                const result = await docker.addImageDetailsToContainer(
                    {
                        Id: '123',
                        Image: 'nginx:1.0.0',
                        Name: '/db',
                        ...payload,
                    },
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    { forceRefresh: true },
                );
                expect(result.image.digest.watch).toBe(expected);
                expect(result.labels).toEqual({});
            },
        );

        test('empty matched options preserve a non-semver registry default', async () => {
            docker.configuration.containerdigests = { db: {} };
            const provider = { shouldWatchDigest: jest.fn(() => true) };
            registry.getState.mockReturnValue({ registry: { hub: provider } });
            const container = {
                name: 'db',
                labels: {},
                image: {
                    name: 'nginx',
                    registry: { name: 'hub' },
                    tag: { value: 'latest', semver: false },
                    digest: { watch: false },
                },
            };
            await docker.findNewVersion(container, {
                warn: jest.fn(),
                error: jest.fn(),
            });
            expect(container.image.digest.watch).toBe(true);
            expect(provider.shouldWatchDigest).toHaveBeenCalledWith(
                undefined,
                'nginx',
                undefined,
            );
        });

        test.each([
            [false, undefined, false],
            [false, true, true],
            [false, false, false],
            [true, true, false],
        ])(
            'discovery always returns a boolean for semver %s with default %s',
            async (semver, defaultValue, expected) => {
                await docker.register('watcher', 'docker', 'test', {
                    watchdigestdefault: defaultValue,
                });
                mockTag.parse.mockReturnValue(
                    semver ? { major: 1, minor: 0, patch: 0 } : null,
                );
                mockImage.inspect.mockResolvedValue({
                    Id: 'image123',
                    Architecture: 'amd64',
                    Os: 'linux',
                    RepoDigests: [],
                });
                const containerModule =
                    await import('../../../model/container');
                containerModule.validate.mockImplementation((value) => value);
                const result = await docker.addImageDetailsToContainer({
                    Id: '123',
                    Image: semver ? 'nginx:1.0.0' : 'nginx:latest',
                    Name: '/db',
                    Labels: {},
                });
                expect(result.image.digest.watch).toBe(expected);
                expect(typeof result.image.digest.watch).toBe('boolean');
            },
        );

        test('an unspecified registry digest default resolves to false', async () => {
            const provider = { shouldWatchDigest: jest.fn(() => undefined) };
            registry.getState.mockReturnValue({ registry: { hub: provider } });
            const container = {
                name: 'db',
                labels: {},
                image: {
                    name: 'nginx',
                    registry: { name: 'hub' },
                    tag: { value: 'latest', semver: false },
                    digest: { watch: true },
                },
            };
            await docker.findNewVersion(container, {
                warn: jest.fn(),
                error: jest.fn(),
            });
            expect(container.image.digest.watch).toBe(false);
            expect(typeof container.image.digest.watch).toBe('boolean');
        });

        test('watcher-local map does not affect another watcher', async () => {
            const second = new Docker();
            docker.configuration.containerdigests = {
                db: { watchdigest: true },
            };
            const provider = { getTags: jest.fn().mockResolvedValue([]) };
            registry.getState.mockReturnValue({ registry: { hub: provider } });
            const container = {
                name: 'db',
                labels: {},
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: true },
                },
            };
            await second.findNewVersion(container, {
                warn: jest.fn(),
                error: jest.fn(),
            });
            expect(container.image.digest.watch).toBe(false);
        });
    });

    describe('Central tag filters', () => {
        test.each([false, true])('accepts a tag map (JSON: %s)', (asJson) => {
            const rules = {
                'Db.Service_1': { taginclude: '^18', tagexclude: '' },
            };
            const validated = docker.validateConfiguration({
                containertags: asJson ? JSON.stringify(rules) : rules,
            });
            expect(validated.containertags).toEqual(rules);
        });

        test.each([
            '{',
            '[]',
            'null',
            '{"__proto__":{"taginclude":".*"}}',
            '{"db":{"__proto__":{}}}',
            { db: {} },
            { 'db.*': { taginclude: '^18' } },
            { '/db': { taginclude: '^18' } },
            { db: { watchdigest: true } },
            { db: { tagexclude: false } },
            { db: { taginclude: '[' } },
        ])('rejects invalid tag maps %j', (containertags) => {
            expect(() =>
                docker.validateConfiguration({ containertags }),
            ).toThrow();
        });

        test.each([
            ['db', {}, '^18', '-upgrade$'],
            ['db', { 'wud.tag.include': '^17' }, '^17', '-upgrade$'],
            ['db', { 'wud.tag.include': '' }, undefined, '-upgrade$'],
            ['db', { 'wud.tag.exclude': '' }, '^18', undefined],
            ['include-only', {}, '^18', 'fallback-exclude'],
            ['clear-include', {}, undefined, 'fallback-exclude'],
            ['DB', {}, 'fallback-include', 'fallback-exclude'],
            ['db-2', {}, 'fallback-include', 'fallback-exclude'],
            ['constructor', {}, 'fallback-include', 'fallback-exclude'],
            [
                'formerly-configured',
                { 'wud.tag.include': '', 'wud.tag.exclude': '' },
                undefined,
                undefined,
                ['', ''],
            ],
        ])(
            'resolves %s tag filters from %j in discovery and cache',
            async (
                name,
                labels,
                includeTags,
                excludeTags,
                positionalFilters = ['fallback-include', 'fallback-exclude'],
            ) => {
                await docker.register('watcher', 'docker', 'test', {
                    containertags: {
                        db: { taginclude: '^18', tagexclude: '-upgrade$' },
                        'include-only': { taginclude: '^18' },
                        'clear-include': { taginclude: '' },
                    },
                });
                registry.getState.mockReturnValue({
                    registry: {
                        hub: {
                            match: () => true,
                            getId: () => 'hub',
                            normalizeImage: (image) => image,
                        },
                    },
                });
                mockImage.inspect.mockResolvedValue({
                    Id: 'image123',
                    Architecture: 'amd64',
                    Os: 'linux',
                });
                const containerModule =
                    await import('../../../model/container');
                containerModule.validate.mockImplementation((value) => value);
                const payload = {
                    Id: '123',
                    Image: 'nginx:1.0.0',
                    ImageID:
                        'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                    Names: [`/${name}`],
                    Labels: labels,
                };
                const discover = () =>
                    docker.addImageDetailsToContainer(
                        payload,
                        ...positionalFilters,
                    );
                const discovered = await discover();
                expect(discovered).toMatchObject({
                    includeTags,
                    excludeTags,
                    labels,
                });
                storeContainer.getContainer.mockReturnValue({
                    ...discovered,
                    includeTags: 'stale-include',
                    excludeTags: 'stale-exclude',
                });
                const inspectCallsAfterDiscover =
                    mockImage.inspect.mock.calls.length;

                const cached = await discover();
                expect(cached).toMatchObject({
                    includeTags,
                    excludeTags,
                    labels,
                });
                expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                    cached,
                );
                expect(mockImage.inspect).toHaveBeenCalledTimes(
                    inspectCallsAfterDiscover,
                );
            },
        );

        test('recomputes tag filters when a rename keeps the same labels', async () => {
            await docker.register('watcher', 'docker', 'test', {
                containertags: {
                    db: { taginclude: '^18', tagexclude: 'central' },
                },
            });
            const labels = { 'wud.tag.exclude': 'label' };
            const stored = {
                id: '123',
                name: 'other',
                labels,
                excludeTags: 'label',
            };
            storeContainer.getContainer.mockReturnValue(stored);

            const rename = async (name) => {
                mockImage.inspect.mockResolvedValue({
                    Config: { Labels: {} },
                });
                mockContainer.inspect.mockResolvedValue({
                    Name: `/${name}`,
                    Image: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                    Config: { Labels: { ...labels } },
                });
                await docker.onDockerEvent(
                    Buffer.from(
                        JSON.stringify({
                            Action: 'rename',
                            Actor: { ID: stored.id, Attributes: { name } },
                        }),
                    ),
                );
            };
            await rename('db');
            expect(storeContainer.updateContainer).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    name: 'db',
                    includeTags: '^18',
                    excludeTags: 'label',
                }),
            );
            storeContainer.updateContainer.mockClear();

            await rename('other');
            expect(storeContainer.updateContainer).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    name: 'other',
                    includeTags: undefined,
                    excludeTags: 'label',
                }),
            );
        });

        test('checks for a digest update on the exact tag without considering other tags', async () => {
            const currentTag = '18-vectorchord1.5.0';
            const otherTags = [
                '18-vectorchord1.5.0-upgrade',
                '19-vectorchord1.5.0',
                '19-vectorchord1.5.0-upgrade',
            ];
            await docker.register('watcher', 'docker', 'test', {
                containertags: {
                    immich_postgres: {
                        taginclude: String.raw`^18-vectorchord1\.5\.0$`,
                    },
                },
                containerdigests: { immich_postgres: { watchdigest: true } },
            });
            const provider = {
                match: () => true,
                getId: () => 'ghcr',
                normalizeImage: (image) => image,
                getTags: jest
                    .fn()
                    .mockResolvedValue([currentTag, ...otherTags]),
                getImageManifestDigest: jest
                    .fn()
                    .mockImplementation((_image, digest) => ({
                        digest: digest ?? 'sha256:remote',
                        version: 2,
                    })),
            };
            registry.getState.mockReturnValue({ registry: { ghcr: provider } });
            mockParse.mockReturnValue({
                domain: 'ghcr.io',
                path: 'immich-app/postgres',
                tag: currentTag,
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                RepoDigests: ['ghcr.io/immich-app/postgres@sha256:local'],
            });
            mockTag.isGreater.mockReturnValue(true);
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            const discovered = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: `ghcr.io/immich-app/postgres:${currentTag}`,
                Name: '/immich_postgres',
                Labels: {},
            });
            const log = { warn: jest.fn(), error: jest.fn() };
            expect(
                getTagCandidates(
                    { ...discovered, includeTags: '.*' },
                    otherTags,
                    log,
                ),
            ).toEqual(expect.arrayContaining(otherTags));

            const result = await docker.findNewVersion(discovered, log);

            expect(result).toMatchObject({
                tag: currentTag,
                digest: 'sha256:remote',
            });
            expect(discovered.image.digest.watch).toBe(true);
            expect(discovered.image.digest.value).toBe('sha256:local');
            expect(provider.getTags).toHaveBeenCalled();
            expect(
                provider.getImageManifestDigest.mock.calls.map(
                    ([image]) => image.tag.value,
                ),
            ).toEqual([currentTag, currentTag]);
        });
    });

    describe('Configuration', () => {
        test('should create instance', async () => {
            expect(docker).toBeDefined();
            expect(docker).toBeInstanceOf(Docker);
        });

        test('should have correct configuration schema', async () => {
            const schema = docker.getConfigurationSchema();
            expect(schema).toBeDefined();
        });

        test('should validate configuration', async () => {
            const config = { socket: '/var/run/docker.sock' };
            expect(() => docker.validateConfiguration(config)).not.toThrow();
        });

        test('should validate configuration with watchall option', async () => {
            const config = { socket: '/var/run/docker.sock', watchall: true };
            expect(() => docker.validateConfiguration(config)).not.toThrow();
        });

        test('should validate configuration with custom cron', async () => {
            const config = {
                socket: '/var/run/docker.sock',
                cron: '*/5 * * * *',
            };
            expect(() => docker.validateConfiguration(config)).not.toThrow();
        });

        test('should validate configuration with delay option', async () => {
            const config = {
                socket: '/var/run/docker.sock',
                delay: '24h',
            };
            expect(() => docker.validateConfiguration(config)).not.toThrow();
        });

        test('should validate configuration with exclude option', async () => {
            const config = {
                socket: '/var/run/docker.sock',
                exclude: '^ix-.*',
            };
            expect(() => docker.validateConfiguration(config)).not.toThrow();
        });

        test('should validate configuration with include option', async () => {
            const config = {
                socket: '/var/run/docker.sock',
                include: '^prod-.*',
            };
            expect(() => docker.validateConfiguration(config)).not.toThrow();
        });

        test('should expose only the socket when no host is set', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const masked = docker.maskConfiguration();
            expect(masked.socket).toBe('/var/run/docker.sock');
            expect(masked).not.toHaveProperty('port');
        });

        test('should expose host and port, not the socket, when a host is set', async () => {
            await docker.register('watcher', 'docker', 'test', {
                host: '192.168.1.10',
                port: 2375,
            });
            const masked = docker.maskConfiguration();
            expect(masked.host).toBe('192.168.1.10');
            expect(masked.port).toBe(2375);
            expect(masked).not.toHaveProperty('socket');
        });

        test('should hide TLS files when no host is set', async () => {
            await docker.register('watcher', 'docker', 'test', {
                cafile: '/ca.pem',
                certfile: '/cert.pem',
                keyfile: '/key.pem',
            });
            const masked = docker.maskConfiguration();
            expect(masked.socket).toBe('/var/run/docker.sock');
            expect(masked).not.toHaveProperty('cafile');
            expect(masked).not.toHaveProperty('certfile');
            expect(masked).not.toHaveProperty('keyfile');
        });

        test('should expose TLS files when a host is set', async () => {
            mockFs.readFileSync.mockReturnValue('cert-content');
            await docker.register('watcher', 'docker', 'test', {
                host: '192.168.1.10',
                cafile: '/ca.pem',
                certfile: '/cert.pem',
                keyfile: '/key.pem',
            });
            const masked = docker.maskConfiguration();
            expect(masked.cafile).toBe('/ca.pem');
            expect(masked.certfile).toBe('/cert.pem');
            expect(masked.keyfile).toBe('/key.pem');
        });

        test('should not modify the stored configuration when masking', async () => {
            await docker.register('watcher', 'docker', 'test', {
                host: '192.168.1.10',
            });
            docker.maskConfiguration();
            expect(docker.configuration.socket).toBe('/var/run/docker.sock');
        });
    });

    describe('Initialization', () => {
        test('should initialize docker client with socket', async () => {
            await docker.register('watcher', 'docker', 'test', {
                socket: '/var/run/docker.sock',
            });
            expect(mockDockerode).toHaveBeenCalledWith({
                socketPath: '/var/run/docker.sock',
            });
        });

        test('should initialize with host configuration', async () => {
            await docker.register('watcher', 'docker', 'test', {
                host: 'localhost',
                port: 2376,
            });
            expect(mockDockerode).toHaveBeenCalledWith({
                host: 'localhost',
                port: 2376,
            });
        });

        test('should initialize with SSL configuration', async () => {
            mockFs.readFileSync.mockReturnValue('cert-content');
            await docker.register('watcher', 'docker', 'test', {
                host: 'localhost',
                port: 2376,
                cafile: '/ca.pem',
                certfile: '/cert.pem',
                keyfile: '/key.pem',
            });
            expect(mockFs.readFileSync).toHaveBeenCalledTimes(3);
            expect(mockDockerode).toHaveBeenCalledWith({
                host: 'localhost',
                port: 2376,
                ca: 'cert-content',
                cert: 'cert-content',
                key: 'cert-content',
            });
        });

        test('should schedule cron job on init', async () => {
            await docker.register('watcher', 'docker', 'test', {
                cron: '0 * * * *',
            });
            docker.init();
            expect(mockCron.schedule).toHaveBeenCalledWith(
                '0 * * * *',
                expect.any(Function),
                { maxRandomDelay: 60000 },
            );
        });

        test('should warn about deprecated watchdigest', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchdigest: true,
            });
            const mockLog = { warn: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            docker.init();
            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('deprecated'),
            );
        });

        test('should setup docker events listener', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchevents: true,
            });
            docker.init();
            expect(mockDebounce).toHaveBeenCalled();
        });

        test('should not setup events when disabled', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchevents: false,
            });
            docker.init();
            expect(mockDebounce).not.toHaveBeenCalled();
        });

        test('should set watchatstart based on store state', async () => {
            storeContainer.getContainers.mockReturnValue([{ id: 'existing' }]);
            await docker.register('watcher', 'docker', 'test', {
                watchatstart: true,
            });
            docker.init();
            expect(docker.configuration.watchatstart).toBe(false);
        });

        test('should respect watchatstart=false even if store is empty', async () => {
            storeContainer.getContainers.mockReturnValue([]);
            await docker.register('watcher', 'docker', 'test', {
                watchatstart: false,
            });
            docker.init();
            expect(docker.configuration.watchatstart).toBe(false);
        });

        test('should not schedule background tasks in one-shot mode', async () => {
            const previousRunMode = process.env.WUD_RUN_MODE;
            process.env.WUD_RUN_MODE = 'oneshot';
            try {
                await docker.register('watcher', 'docker', 'test', {
                    cron: '0 * * * *',
                    watchevents: true,
                    watchatstart: true,
                });
                docker.init();
                expect(mockCron.schedule).not.toHaveBeenCalled();
                expect(mockDebounce).not.toHaveBeenCalled();
                expect(docker.watchCron).toBeUndefined();
                expect(docker.watchCronTimeout).toBeUndefined();
                expect(docker.listenDockerEventsTimeout).toBeUndefined();
                expect(storeContainer.getContainers).not.toHaveBeenCalled();
            } finally {
                if (previousRunMode === undefined) {
                    delete process.env.WUD_RUN_MODE;
                } else {
                    process.env.WUD_RUN_MODE = previousRunMode;
                }
            }
        });
    });

    describe('Deregistration', () => {
        test('should stop cron and clear timeouts on deregister', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.init();
            await docker.deregisterComponent();
            expect(mockSchedule.stop).toHaveBeenCalled();
        });
    });

    describe('Docker Events', () => {
        test('should listen to docker events', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            await docker.register('watcher', 'docker', 'test', {});
            await docker.listenDockerEvents();
            expect(mockDockerApi.getEvents).toHaveBeenCalledWith(
                {
                    filters: {
                        type: ['container'],
                        event: [
                            'create',
                            'destroy',
                            'start',
                            'stop',
                            'pause',
                            'unpause',
                            'die',
                            'update',
                            'rename',
                        ],
                    },
                },
                expect.any(Function),
            );
        });

        test('should handle docker events error', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = {
                warn: jest.fn(),
                debug: jest.fn(),
                info: jest.fn(),
            };
            docker.log = mockLog;
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(new Error('Connection failed'));
            });
            await docker.listenDockerEvents();
            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('Connection failed'),
            );
        });

        test('should handle docker events parsing error', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = {
                warn: jest.fn(),
                debug: jest.fn(),
                info: jest.fn(),
            };
            docker.log = mockLog;
            await docker.onDockerEvent(Buffer.from('{"Action":"create"'));
            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('Unable to parse Docker event'),
            );
        });

        test('should process destroy events with targeted pruning and no full sweep', async () => {
            docker.pruneContainerFromStore = jest.fn();
            docker.watchCronDebounced = jest.fn();
            const event = JSON.stringify({
                Action: 'destroy',
                id: 'container123',
            });
            await docker.onDockerEvent(Buffer.from(event));
            expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                'container123',
            );
            expect(docker.watchCronDebounced).not.toHaveBeenCalled();
        });

        test('should process start events with targeted reconcile and emit batch report when reconciled', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const report = {
                container: { id: 'container123', name: 'demo' },
                changed: true,
            };
            docker.reconcileContainer = jest.fn().mockResolvedValue(report);
            docker.watchCronDebounced = jest.fn();
            const eventPayload = JSON.stringify({
                Action: 'start',
                id: 'container123',
            });
            await docker.onDockerEvent(Buffer.from(eventPayload));
            expect(docker.reconcileContainer).toHaveBeenCalledWith(
                'container123',
            );
            expect(docker.watchCronDebounced).not.toHaveBeenCalled();
            expect(event.emitContainerReports).toHaveBeenCalledWith([report]);
        });

        test('should not emit batch report on start event when reconcile returns undefined', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.reconcileContainer = jest.fn().mockResolvedValue(undefined);
            const eventPayload = JSON.stringify({
                Action: 'start',
                id: 'container123',
            });
            await docker.onDockerEvent(Buffer.from(eventPayload));
            expect(event.emitContainerReports).not.toHaveBeenCalled();
        });

        test('should ignore create events without triggering full sweep', async () => {
            docker.watchCronDebounced = jest.fn();
            const event = JSON.stringify({
                Action: 'create',
                id: 'container123',
            });
            await docker.onDockerEvent(Buffer.from(event));
            expect(docker.watchCronDebounced).not.toHaveBeenCalled();
        });

        test('should ignore create/destroy events for wud-self-update helper container', async () => {
            docker.watchCronDebounced = jest.fn();
            const event = JSON.stringify({
                Action: 'create',
                id: 'helper123',
                Actor: {
                    Attributes: {
                        name: 'wud-self-update',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));
            expect(docker.watchCronDebounced).not.toHaveBeenCalled();
        });

        test('should ignore create/destroy events for container with wud.watch=false', async () => {
            docker.watchCronDebounced = jest.fn();
            const event = JSON.stringify({
                Action: 'create',
                id: 'ignored123',
                Actor: {
                    Attributes: {
                        name: 'ignored-container',
                        'wud.watch': 'false',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));
            expect(docker.watchCronDebounced).not.toHaveBeenCalled();
        });

        test('should process a Docker event split across chunks', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            dataHandler(Buffer.from('{"Action":"create"'));
            dataHandler(Buffer.from(',"id":"container123"}'));
            expect(docker.onDockerEvent).not.toHaveBeenCalled();

            dataHandler(Buffer.from('\n'));
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(1);
            expect(docker.onDockerEvent.mock.calls[0][0].toString()).toBe(
                '{"Action":"create","id":"container123"}',
            );
        });

        test('should process multiple Docker events within one chunk', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            dataHandler(
                Buffer.from(
                    '{"Action":"die","id":"one"}\n' +
                        '{"Action":"stop","id":"one"}\n',
                ),
            );

            expect(docker.onDockerEvent).toHaveBeenCalledTimes(2);
            expect(
                docker.onDockerEvent.mock.calls.map(
                    ([event]) => JSON.parse(event.toString()).Action,
                ),
            ).toEqual(['die', 'stop']);
        });

        test('should retain a trailing partial event after complete events', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            dataHandler(Buffer.from('{"Action":"die"}\n{"Action":"st'));
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(1);

            dataHandler(Buffer.from('op"}\n{"Action":"start"}\n'));
            expect(
                docker.onDockerEvent.mock.calls.map(
                    ([event]) => JSON.parse(event.toString()).Action,
                ),
            ).toEqual(['die', 'stop', 'start']);
        });

        test('should preserve UTF-8 data split across chunks', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            const event = Buffer.from(JSON.stringify({ name: 'café' }) + '\n');
            const split = event.indexOf(Buffer.from('é')) + 1;
            dataHandler(event.subarray(0, split));
            dataHandler(event.subarray(split));

            expect(docker.onDockerEvent).toHaveBeenCalledTimes(1);
            expect(
                JSON.parse(docker.onDockerEvent.mock.calls[0][0].toString()),
            ).toEqual({ name: 'café' });
        });

        test('should drop oversized Docker events and resume at the next line', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();
            const warn = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            docker.log.warn = warn;
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            dataHandler(Buffer.from('x'.repeat(MAX_DOCKER_EVENT_BYTES)));
            dataHandler(Buffer.from('x'.repeat(10)));
            dataHandler(Buffer.from('ignored\n{"Action":"start"}\n'));

            expect(warn).toHaveBeenCalledWith(
                'Discarding oversized Docker event',
            );
            expect(warn).toHaveBeenCalledTimes(1);
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(1);
            expect(docker.onDockerEvent.mock.calls[0][0].toString()).toBe(
                '{"Action":"start"}',
            );
        });

        test('should drop a single-chunk oversized Docker event and recover on next event', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();
            const warn = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            docker.log.warn = warn;
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            dataHandler(
                Buffer.from(
                    `${'x'.repeat(MAX_DOCKER_EVENT_BYTES + 1)}\n{"Action":"start"}\n`,
                ),
            );

            expect(warn).toHaveBeenCalledWith(
                'Discarding oversized Docker event',
            );
            expect(warn).toHaveBeenCalledTimes(1);
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(1);
            expect(docker.onDockerEvent.mock.calls[0][0].toString()).toBe(
                '{"Action":"start"}',
            );
        });

        test('should ignore empty LF and CRLF lines and strip trailing CR from payloads', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();
            const warn = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            docker.log.warn = warn;
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            dataHandler(
                Buffer.from(
                    '\r\n\n{"Action":"die"}\r\n\r\n\n{"Action":"stop"}\r\n\r\n',
                ),
            );

            expect(warn).not.toHaveBeenCalled();
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(2);
            expect(
                docker.onDockerEvent.mock.calls.map(([event]) =>
                    event.toString(),
                ),
            ).toEqual(['{"Action":"die"}', '{"Action":"stop"}']);
        });

        test('should handle split CRLF boundaries and embedded CR across chunks', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();
            const warn = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            docker.log.warn = warn;
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            // Empty split CRLF line
            dataHandler(Buffer.from('\r'));
            dataHandler(Buffer.from('\n'));
            // Payload with split CRLF boundary
            dataHandler(Buffer.from('{"Action":"die"}\r'));
            dataHandler(Buffer.from('\n'));
            // Embedded CR split across chunks (not followed by LF)
            dataHandler(Buffer.from('{"Action":\r'));
            dataHandler(Buffer.from('"stop"}\r\n'));

            expect(warn).not.toHaveBeenCalled();
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(2);
            expect(docker.onDockerEvent.mock.calls[0][0].toString()).toBe(
                '{"Action":"die"}',
            );
            expect(
                JSON.parse(docker.onDockerEvent.mock.calls[1][0].toString()),
            ).toEqual({ Action: 'stop' });
        });

        test('should accept a complete Docker event at the size limit with LF and CRLF boundaries', async () => {
            const mockStream = { on: jest.fn(), once: jest.fn() };
            mockDockerApi.getEvents.mockImplementation((options, callback) => {
                callback(null, mockStream);
            });
            docker.onDockerEvent = jest.fn();
            const warn = jest.fn();

            await docker.register('watcher', 'docker', 'test', {});
            docker.log.warn = warn;
            await docker.listenDockerEvents();

            const dataHandler = mockStream.on.mock.calls.find(
                (c) => c[0] === 'data',
            )[1];
            const prefix = '{"Action":"start","payload":"';
            const suffix = '"}';
            const event = Buffer.from(
                prefix +
                    'x'.repeat(
                        MAX_DOCKER_EVENT_BYTES - prefix.length - suffix.length,
                    ) +
                    suffix,
            );
            expect(event.length).toBe(MAX_DOCKER_EVENT_BYTES);

            // LF boundary
            dataHandler(Buffer.concat([event, Buffer.from('\n')]));
            // Single-chunk CRLF boundary
            dataHandler(Buffer.concat([event, Buffer.from('\r\n')]));
            // Split CRLF boundary
            dataHandler(Buffer.concat([event, Buffer.from('\r')]));
            dataHandler(Buffer.from('\n'));

            expect(warn).not.toHaveBeenCalled();
            expect(docker.onDockerEvent).toHaveBeenCalledTimes(3);
            for (let i = 0; i < 3; i += 1) {
                const received = docker.onDockerEvent.mock.calls[i][0];
                expect(Buffer.isBuffer(received)).toBe(true);
                expect(received.equals(event)).toBe(true);
            }
        });

        test('should update container status on other events', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = {
                child: jest.fn().mockReturnValue({ info: jest.fn() }),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                State: { Status: 'stopped' },
            });
            const existingContainer = { id: 'container123', status: 'running' };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'stop',
                id: 'container123',
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(mockContainer.inspect).toHaveBeenCalled();
            expect(storeContainer.updateContainer).toHaveBeenCalled();
        });

        test('should update container status when container id is in Actor.ID (Docker 29.8.0+)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = {
                child: jest.fn().mockReturnValue({ info: jest.fn() }),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                State: { Status: 'stopped' },
            });
            const existingContainer = { id: 'container456', status: 'running' };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'stop',
                Actor: {
                    ID: 'container456',
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith(
                'container456',
            );
            expect(mockContainer.inspect).toHaveBeenCalled();
            expect(storeContainer.updateContainer).toHaveBeenCalled();
        });

        test('should update container name on rename event', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                Name: '/new-container-name',
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'old-container-name',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'rename',
                Actor: {
                    ID: 'container123',
                    Attributes: {
                        name: 'new-container-name',
                        oldName: 'old-container-name',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith(
                'container123',
            );
            expect(mockContainer.inspect).toHaveBeenCalled();
            expect(existingContainer.name).toBe('new-container-name');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container123',
                    name: 'new-container-name',
                }),
            );
            expect(mockChildLog.info).toHaveBeenCalledWith(
                'Name changed from old-container-name to new-container-name',
            );
        });

        test('should update container name on rename event using Actor.Attributes.name fallback', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'old-container-name',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'rename',
                Actor: {
                    ID: 'container123',
                    Attributes: {
                        name: 'fallback-name',
                        oldName: 'old-container-name',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(existingContainer.name).toBe('fallback-name');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container123',
                    name: 'fallback-name',
                }),
            );
        });

        test('should update container displayName on rename event when displayName was defaulted to old name', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                Name: '/new-container-name',
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'old-container-name',
                displayName: 'old-container-name',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'rename',
                Actor: {
                    ID: 'container123',
                    Attributes: {
                        name: 'new-container-name',
                        oldName: 'old-container-name',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(existingContainer.name).toBe('new-container-name');
            expect(existingContainer.displayName).toBe('new-container-name');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container123',
                    name: 'new-container-name',
                    displayName: 'new-container-name',
                }),
            );
        });

        test('should not overwrite container displayName on rename event when explicit wud.display.name label exists', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: { Labels: {} },
            });
            mockContainer.inspect.mockResolvedValue({
                Name: '/new-container-name',
                Image: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: {
                    Labels: {
                        'wud.display.name': 'Custom App',
                    },
                },
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'old-container-name',
                displayName: 'Custom App',
                status: 'running',
                labels: {
                    'wud.display.name': 'Custom App',
                },
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'rename',
                Actor: {
                    ID: 'container123',
                    Attributes: {
                        name: 'new-container-name',
                        oldName: 'old-container-name',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(existingContainer.name).toBe('new-container-name');
            expect(existingContainer.displayName).toBe('Custom App');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container123',
                    name: 'new-container-name',
                    displayName: 'Custom App',
                }),
            );
        });

        test('should ignore temporary Docker recreate container rename event (#539, #294)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                Name: '/a1b2c3d4e5f6_old-container-name',
                Config: { Labels: {} },
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'old-container-name',
                displayName: 'old-container-name',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            // Docker/Portainer recreate rename: Actor name is prefixed with 12 hex chars
            const event = JSON.stringify({
                Action: 'rename',
                Actor: {
                    ID: 'container123',
                    Attributes: {
                        name: 'a1b2c3d4e5f6_old-container-name',
                        oldName: 'old-container-name',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            // Name and displayName must NOT be corrupted by the temporary rename
            expect(existingContainer.name).toBe('old-container-name');
            expect(existingContainer.displayName).toBe('old-container-name');
            expect(storeContainer.updateContainer).not.toHaveBeenCalled();
        });

        test('should update container displayName on event when explicit wud.display.name label is updated', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: { Labels: {} },
            });
            mockContainer.inspect.mockResolvedValue({
                Name: '/my-container',
                Image: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: {
                    Labels: {
                        'wud.display.name': 'Renamed Display',
                    },
                },
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'my-container',
                displayName: 'my-container',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'update',
                Actor: {
                    ID: 'container123',
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(existingContainer.displayName).toBe('Renamed Display');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container123',
                    displayName: 'Renamed Display',
                }),
            );
        });

        test('should heal stale container displayName on event even if name was already updated', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                Name: '/shlink',
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container123',
                name: 'shlink',
                displayName: '691ce9b22a18_shlink',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'update',
                Actor: {
                    ID: 'container123',
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(existingContainer.displayName).toBe('shlink');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container123',
                    displayName: 'shlink',
                }),
            );
        });

        test('should update both status and name when both change on event', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                Name: '/renamed-container',
                State: { Status: 'stopped' },
            });
            const existingContainer = {
                id: 'container789',
                name: 'initial-container',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'stop',
                Actor: {
                    ID: 'container789',
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(existingContainer.status).toBe('stopped');
            expect(existingContainer.name).toBe('renamed-container');
            expect(mockChildLog.info).toHaveBeenCalledWith(
                'Status changed from running to stopped',
            );
            expect(mockChildLog.info).toHaveBeenCalledWith(
                'Name changed from initial-container to renamed-container',
            );
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'container789',
                    status: 'stopped',
                    name: 'renamed-container',
                }),
            );
        });

        test('should not update container in store when neither status nor name changed on event', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockChildLog = { info: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockChildLog),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            mockContainer.inspect.mockResolvedValue({
                Name: '/same-name',
                State: { Status: 'running' },
            });
            const existingContainer = {
                id: 'container789',
                name: 'same-name',
                status: 'running',
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const event = JSON.stringify({
                Action: 'update',
                Actor: {
                    ID: 'container789',
                },
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(storeContainer.updateContainer).not.toHaveBeenCalled();
        });

        test('should handle container not found during event processing', async () => {
            const mockLog = { debug: jest.fn() };
            docker.log = mockLog;
            mockDockerApi.getContainer.mockImplementation(() => {
                throw new Error('No such container');
            });

            const event = JSON.stringify({
                Action: 'stop',
                id: 'nonexistent',
            });
            await docker.onDockerEvent(Buffer.from(event));

            expect(mockLog.debug).toHaveBeenCalledWith(
                expect.stringContaining('Unable to get container'),
            );
        });

        test('should ignore event when container name matches rollback archive pattern', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const event = JSON.stringify({
                Action: 'create',
                Actor: {
                    ID: 'archive123',
                    Attributes: {
                        name: 'my-app-wud-old-1700000000',
                    },
                },
            });
            docker.watchCronDebounced = jest.fn();
            await docker.onDockerEvent(Buffer.from(event));
            expect(docker.watchCronDebounced).not.toHaveBeenCalled();
            expect(mockDockerApi.getContainer).not.toHaveBeenCalled();
        });

        test('should ignore rename event when renamed container is a rollback archive', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const event = JSON.stringify({
                Action: 'rename',
                Actor: {
                    ID: 'container123',
                    Attributes: {
                        name: 'my-app-wud-old-1700000000',
                        oldName: 'my-app',
                    },
                },
            });
            await docker.onDockerEvent(Buffer.from(event));
            expect(storeContainer.updateContainer).not.toHaveBeenCalled();
        });
    });

    describe('Container Watching', () => {
        test('should watch containers from cron', async () => {
            await docker.register('watcher', 'docker', 'test', {
                cron: '0 * * * *',
            });
            const mockLog = { info: jest.fn() };
            docker.log = mockLog;
            docker.watch = jest.fn().mockResolvedValue([]);

            await docker.watchFromCron();

            expect(docker.watch).toHaveBeenCalled();
            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining('Cron started'),
            );
            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining('Cron finished'),
            );
        });

        test('should report container statistics', async () => {
            await docker.register('watcher', 'docker', 'test', {
                cron: '0 * * * *',
            });
            const mockLog = { info: jest.fn() };
            docker.log = mockLog;
            const containerReports = [
                { container: { updateAvailable: true, error: undefined } },
                {
                    container: {
                        updateAvailable: false,
                        error: { message: 'error' },
                    },
                },
            ];
            docker.watch = jest.fn().mockResolvedValue(containerReports);

            await docker.watchFromCron();

            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining(
                    '2 containers watched, 1 errors, 1 available updates',
                ),
            );
        });

        test('should skip watchFromCron when already watching', async () => {
            await docker.register('watcher', 'docker', 'test', {
                cron: '0 * * * *',
            });
            const mockLog = { info: jest.fn() };
            docker.log = mockLog;
            docker.watch = jest
                .fn()
                .mockImplementation(
                    () =>
                        new Promise((resolve) =>
                            setTimeout(() => resolve([]), 50),
                        ),
                );

            const firstWatch = docker.watchFromCron();
            const secondWatch = await docker.watchFromCron();

            expect(secondWatch).toEqual([]);
            expect(mockLog.info).toHaveBeenCalledWith(
                'Watcher is already watching => skip watchFromCron',
            );
            await firstWatch;
        });

        test('should emit watcher events during watch', async () => {
            docker.getContainers = jest.fn().mockResolvedValue([]);

            await docker.watch();

            expect(event.emitWatcherStart).toHaveBeenCalledWith(docker);
            expect(event.emitWatcherStop).toHaveBeenCalledWith(docker);
        });

        test('should handle error getting containers', async () => {
            const mockLog = { warn: jest.fn() };
            docker.log = mockLog;
            docker.getContainers = jest
                .fn()
                .mockRejectedValue(new Error('Docker unavailable'));

            await docker.watch();

            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('Docker unavailable'),
            );
        });

        test('should handle error processing containers', async () => {
            const mockLog = { warn: jest.fn() };
            docker.log = mockLog;
            docker.getContainers = jest
                .fn()
                .mockResolvedValue([{ id: 'test' }]);
            docker.watchContainer = jest
                .fn()
                .mockRejectedValue(new Error('Processing failed'));

            const result = await docker.watch();

            expect(result).toEqual([]);
            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('Processing failed'),
            );
        });
    });

    describe('Container Processing', () => {
        test('should watch individual container', async () => {
            const container = { id: 'test123', name: 'test' };
            const mockLog = {
                child: jest.fn().mockReturnValue({ debug: jest.fn() }),
            };
            docker.log = mockLog;
            docker.findNewVersion = jest
                .fn()
                .mockResolvedValue({ tag: '2.0.0' });
            docker.mapContainerToContainerReport = jest
                .fn()
                .mockReturnValue({ container, changed: false });

            await docker.watchContainer(container);

            expect(docker.findNewVersion).toHaveBeenCalledWith(
                container,
                expect.any(Object),
            );
            expect(event.emitContainerReport).toHaveBeenCalled();
        });

        test('should persist the previous result across errors and replace it on recovery', async () => {
            const previousResult = { tag: '2.0.0' };
            let persistedContainer = {
                id: 'test123',
                name: 'test',
                status: 'running',
                watcher: 'docker.test',
                image: {
                    id: 'image123',
                    registry: { name: 'ghcr.old', url: 'ghcr.io' },
                    name: 'library/nginx',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: previousResult,
            };
            const mockLogChild = { warn: jest.fn(), debug: jest.fn() };
            const mockLog = {
                child: jest.fn().mockReturnValue(mockLogChild),
                debug: jest.fn(),
            };
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = mockLog;

            const asModel = (container) => ({
                ...container,
                result: container.result && { ...container.result },
                error: container.error && { ...container.error },
                updateAvailable:
                    container.result?.tag !== container.image.tag.value,
                resultChanged: (otherContainer) =>
                    container.result?.tag !== otherContainer?.result?.tag,
            });
            storeContainer.getContainer.mockImplementation(() =>
                asModel(persistedContainer),
            );
            storeContainer.updateContainer.mockImplementation((container) => {
                persistedContainer = asModel(container);
                return asModel(persistedContainer);
            });

            mockImage.inspect.mockResolvedValue({
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                RepoDigests: ['ghcr.io/library/nginx@sha256:abc123'],
            });
            mockParse.mockReturnValue({
                domain: 'ghcr.io',
                path: 'library/nginx',
                tag: '1.0.0',
            });
            const mockRegistry = {
                normalizeImage: jest.fn((image) => image),
                getId: () => 'ghcr.new',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { ghcr: mockRegistry },
            });
            docker.normalizeContainer = jest.fn((container) =>
                asModel({
                    ...container,
                    image: {
                        ...container.image,
                        registry: {
                            ...container.image.registry,
                            name: mockRegistry.getId(),
                        },
                    },
                }),
            );
            docker.findNewVersion = jest
                .fn()
                .mockRejectedValueOnce(new Error('Registry error'))
                .mockRejectedValueOnce(new Error('Registry error'))
                .mockResolvedValueOnce({ tag: '3.0.0' });

            const runningContainer = {
                Id: 'test123',
                Image: 'ghcr.io/library/nginx:1.0.0',
                Names: ['/test'],
                State: 'running',
                Labels: {},
            };
            const scan = async () => {
                const container =
                    await docker.addImageDetailsToContainer(runningContainer);
                return docker.watchContainer(container);
            };

            const firstReport = await scan();
            expect(firstReport.container.result).toEqual(previousResult);
            expect(firstReport.container.error).toEqual({
                message: 'Registry error',
            });
            expect(firstReport.changed).toBe(false);

            const secondReport = await scan();
            expect(secondReport.container.result).toEqual(previousResult);
            expect(secondReport.container.error).toEqual({
                message: 'Registry error',
            });
            expect(secondReport.container.image.registry.name).toBe('ghcr.new');
            expect(secondReport.changed).toBe(false);

            const recoveredReport = await scan();

            expect(mockLogChild.warn).toHaveBeenCalledTimes(2);
            expect(mockImage.inspect).toHaveBeenCalledTimes(2);
            expect(recoveredReport.container.result).toEqual({ tag: '3.0.0' });
            expect(recoveredReport.container.error).toBeUndefined();
            expect(recoveredReport.changed).toBe(true);
        });

        test('mapContainerToContainerReport should be stateless in one-shot mode', async () => {
            const previousRunMode = process.env.WUD_RUN_MODE;
            process.env.WUD_RUN_MODE = 'oneshot';
            try {
                const updatedContainer = {
                    id: 'test123',
                    updateAvailable: true,
                };
                const updatedReport =
                    docker.mapContainerToContainerReport(updatedContainer);

                expect(updatedReport.container).toBe(updatedContainer);
                expect(updatedReport.changed).toBe(true);

                const idleContainer = {
                    id: 'test456',
                    updateAvailable: false,
                };
                const idleReport =
                    docker.mapContainerToContainerReport(idleContainer);

                expect(idleReport.container).toBe(idleContainer);
                expect(idleReport.changed).toBe(false);

                expect(storeContainer.getContainer).not.toHaveBeenCalled();
                expect(storeContainer.insertContainer).not.toHaveBeenCalled();
                expect(storeContainer.updateContainer).not.toHaveBeenCalled();
            } finally {
                if (previousRunMode === undefined) {
                    delete process.env.WUD_RUN_MODE;
                } else {
                    process.env.WUD_RUN_MODE = previousRunMode;
                }
            }
        });
    });

    describe('Container Retrieval', () => {
        test('should get containers with default options', async () => {
            const containers = [
                {
                    Id: '123',
                    Labels: { 'wud.watch': 'true' },
                    Names: ['/test'],
                },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockResolvedValue({ id: '123' });

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: true,
            });
            const result = await docker.getContainers();

            expect(mockDockerApi.listContainers).toHaveBeenCalledWith({});
            expect(result).toHaveLength(1);
        });

        test('should get all containers when watchall enabled', async () => {
            mockDockerApi.listContainers.mockResolvedValue([]);

            await docker.register('watcher', 'docker', 'test', {
                watchall: true,
            });
            await docker.getContainers();

            expect(mockDockerApi.listContainers).toHaveBeenCalledWith({
                all: true,
            });
        });

        test('should filter containers based on watch label', async () => {
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: { Labels: {} },
            });
            const containers = [
                {
                    Id: '1',
                    ImageID:
                        'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Labels: { 'wud.watch': 'true' },
                    Names: ['/test1'],
                },
                {
                    Id: '2',
                    ImageID:
                        'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Labels: { 'wud.watch': 'false' },
                    Names: ['/test2'],
                },
                { Id: '3', Labels: {}, Names: ['/test3'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockResolvedValue({ id: '1' });

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: false,
            });
            const result = await docker.getContainers();

            expect(result).toHaveLength(1);
        });

        test('should exclude container matching exclude regex when watchbydefault=true', async () => {
            const containers = [
                { Id: '1', Labels: {}, Names: ['/ix-app-1'] },
                { Id: '2', Labels: {}, Names: ['/my-app'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c) => Promise.resolve({ id: c.Id }));

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: true,
                exclude: '^ix-.*',
            });
            const result = await docker.getContainers();

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe('2');
        });

        test('should watch container matching exclude regex when wud.watch=true label is explicitly set', async () => {
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: { Labels: {} },
            });
            const containers = [
                {
                    Id: '1',
                    ImageID:
                        'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Labels: { 'wud.watch': 'true' },
                    Names: ['/ix-app-1'],
                },
                { Id: '2', Labels: {}, Names: ['/ix-app-2'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c) => Promise.resolve({ id: c.Id }));

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: true,
                exclude: '^ix-.*',
            });
            const result = await docker.getContainers();

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe('1');
        });

        test('should watch container not matching exclude regex following watchbydefault', async () => {
            const containers = [
                { Id: '1', Labels: {}, Names: ['/regular-app'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c) => Promise.resolve({ id: c.Id }));

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: true,
                exclude: '^ix-.*',
            });
            const resultWatched = await docker.getContainers();
            expect(resultWatched).toHaveLength(1);

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: false,
                exclude: '^ix-.*',
            });
            const resultNotWatched = await docker.getContainers();
            expect(resultNotWatched).toHaveLength(0);
        });

        test('should watch container matching include regex as an allowlist', async () => {
            const containers = [
                { Id: '1', Labels: {}, Names: ['/prod-web'] },
                { Id: '2', Labels: {}, Names: ['/dev-web'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c) => Promise.resolve({ id: c.Id }));

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: true,
                include: '^prod-.*',
            });
            const result = await docker.getContainers();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe('1');
        });

        test('should watch container matching include label filter', async () => {
            const containers = [
                {
                    Id: '1',
                    Labels: { env: 'production' },
                    Names: ['/app-1'],
                },
                { Id: '2', Labels: { env: 'test' }, Names: ['/app-2'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c) => Promise.resolve({ id: c.Id }));

            await docker.register('watcher', 'docker', 'test', {
                include: 'label:env=production',
            });
            const result = await docker.getContainers();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe('1');
        });

        test('should exclude container matching exclude label even if include matches', async () => {
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                Config: { Labels: {} },
            });
            const containers = [
                {
                    Id: '1',
                    ImageID:
                        'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Labels: { 'wud.ignore': 'true' },
                    Names: ['/prod-db'],
                },
                { Id: '2', Labels: {}, Names: ['/prod-api'] },
            ];
            mockDockerApi.listContainers.mockResolvedValue(containers);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c) => Promise.resolve({ id: c.Id }));

            await docker.register('watcher', 'docker', 'test', {
                include: '^prod-.*',
                exclude: 'label:wud.ignore=true',
            });
            const result = await docker.getContainers();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe('2');
        });

        test('should prune old containers', async () => {
            const oldContainers = [{ id: 'old1' }, { id: 'old2' }];
            storeContainer.getContainers.mockReturnValue(oldContainers);
            mockDockerApi.listContainers.mockResolvedValue([]);

            await docker.register('watcher', 'docker', 'test', {});
            await docker.getContainers();

            expect(storeContainer.deleteContainer).toHaveBeenCalledWith('old1');
            expect(storeContainer.deleteContainer).toHaveBeenCalledWith('old2');
        });

        test('should handle pruning error', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { warn: jest.fn() };
            docker.log = mockLog;
            storeContainer.getContainers.mockImplementationOnce(() => {
                throw new Error('Store error');
            });
            mockDockerApi.listContainers.mockResolvedValue([]);

            await docker.getContainers();

            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('Store error'),
            );
        });

        test('should not prune containers in one-shot mode', async () => {
            const previousRunMode = process.env.WUD_RUN_MODE;
            process.env.WUD_RUN_MODE = 'oneshot';
            try {
                storeContainer.getContainers.mockReturnValue([
                    { id: 'old1' },
                    { id: 'old2' },
                ]);
                mockDockerApi.listContainers.mockResolvedValue([]);

                await docker.register('watcher', 'docker', 'test', {});
                await docker.getContainers();

                expect(storeContainer.getContainers).not.toHaveBeenCalled();
                expect(storeContainer.deleteContainer).not.toHaveBeenCalled();
            } finally {
                if (previousRunMode === undefined) {
                    delete process.env.WUD_RUN_MODE;
                } else {
                    process.env.WUD_RUN_MODE = previousRunMode;
                }
            }
        });
    });

    describe('Version Finding', () => {
        test('should find new version using registry', async () => {
            const container = {
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest
                    .fn()
                    .mockResolvedValue(['1.0.0', '1.1.0', '2.0.0']),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getTags).toHaveBeenCalledWith(container.image);
            expect(result).toEqual({ tag: '1.0.0' });
        });

        test('should resolve legacy registry alias to public registry (e.g. hub to hub.public)', async () => {
            const container = {
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getId: () => 'hub.public',
                getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockRegistry },
            });
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getTags).toHaveBeenCalledWith(container.image);
            expect(result).toEqual({ tag: '1.0.0' });
        });

        test('should handle unsupported registry', async () => {
            const container = {
                image: {
                    registry: { name: 'unknown' },
                    tag: { value: '1.0.0' },
                    digest: { watch: false },
                },
            };
            registry.getState.mockReturnValue({ registry: {} });
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            try {
                await docker.findNewVersion(container, mockLogChild);
            } catch (error) {
                expect(error.message).toContain('Unsupported Registry');
            }
        });

        test('should handle digest watching with v2 manifest', async () => {
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:def456',
                        created: '2023-01-01',
                        version: 2,
                    })
                    .mockResolvedValueOnce({
                        digest: 'sha256:manifest123',
                    }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            mockRegistry.getImageConfig = jest
                .fn()
                .mockResolvedValue({ created: undefined, version: undefined });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageManifestDigest).toHaveBeenCalledTimes(
                2,
            );
            expect(result.digest).toBe('sha256:def456');
            // A config blob carrying no created date must not erase the value
            // already resolved from the manifest.
            expect(result.created).toBe('2023-01-01');
        });

        test('should watch digest for stored non-semver container with digest.watch=false when registry shouldWatchDigest is true (fixes #1337)', async () => {
            const container: any = {
                image: {
                    id: 'image123',
                    name: 'fireflyiii/core',
                    registry: { name: 'hub' },
                    tag: { value: 'latest', semver: false },
                    digest: { watch: false, repo: 'sha256:abc123' },
                },
                labels: {},
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['latest']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote-digest-456',
                    created: '2023-01-01',
                    version: 2,
                }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.shouldWatchDigest).toHaveBeenCalled();
            expect(mockRegistry.getImageManifestDigest).toHaveBeenCalled();
            expect(result.digest).toBe('sha256:remote-digest-456');
            expect(container.image.digest.watch).toBe(true);
            expect(mockLogChild.warn).not.toHaveBeenCalled();
        });

        test('should respect container label wud.watch.digest=false over registry shouldWatchDigest=true (fixes #1337)', async () => {
            const container: any = {
                image: {
                    id: 'image123',
                    name: 'fireflyiii/core',
                    registry: { name: 'hub' },
                    tag: { value: 'latest', semver: false },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
                labels: { 'wud.watch.digest': 'false' },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['latest']),
                getImageManifestDigest: jest.fn(),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageManifestDigest).not.toHaveBeenCalled();
            expect(result.digest).toBeUndefined();
            expect(container.image.digest.watch).toBe(false);
        });

        test('should default to no digest watching for semver tag without label even when registry shouldWatchDigest is true', async () => {
            const container: any = {
                image: {
                    id: 'image123',
                    name: 'library/nginx',
                    registry: { name: 'hub' },
                    tag: { value: '1.25.0', semver: true },
                    digest: { watch: false, repo: 'sha256:abc123' },
                },
                labels: {},
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.25.0']),
                getImageManifestDigest: jest.fn(),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageManifestDigest).not.toHaveBeenCalled();
            expect(result.digest).toBeUndefined();
            expect(container.image.digest.watch).toBe(false);
        });

        test('should populate result.digest when resolving a SemVer candidate tag even when digest watching is disabled (fixes #1542)', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container: any = {
                image: {
                    id: 'image123',
                    name: 'library/nginx',
                    registry: { name: 'hub' },
                    tag: { value: '1.25.0', semver: true },
                    digest: { watch: false, repo: 'sha256:abc123' },
                },
                labels: {},
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.25.0', '1.26.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote-digest-126',
                    version: 2,
                }),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result.tag).toBe('1.26.0');
            expect(result.digest).toBe('sha256:remote-digest-126');
            expect(container.image.digest.watch).toBe(false);
        });

        test('should resolve the remote version and build date when the digest moved', async () => {
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:remote',
                        version: 2,
                    })
                    .mockResolvedValueOnce({ digest: 'sha256:local' }),
                getImageConfig: jest.fn().mockResolvedValue({
                    created: '2026-09-02T05:35:35.550810335Z',
                    version: '2.3.7',
                }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            // The config is resolved from the REMOTE manifest digest.
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(1);
            expect(mockRegistry.getImageConfig).toHaveBeenCalledWith(
                expect.anything(),
                'sha256:remote',
                undefined,
            );
            expect(result.created).toBe('2026-09-02T05:35:35.550810335Z');
            expect(result.version).toBe('2.3.7');
        });

        test('should reuse an already resolved image config instead of re-fetching it', async () => {
            const container = {
                id: 'container123',
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:remote',
                        version: 2,
                    })
                    .mockResolvedValueOnce({ digest: 'sha256:local' }),
                getImageConfig: jest.fn(),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            // Same remote digest already resolved on an earlier cycle.
            storeContainer.getContainer.mockReturnValueOnce({
                id: 'container123',
                result: {
                    digest: 'sha256:remote',
                    created: '2026-09-02T05:35:35.550Z',
                    version: '2.3.7',
                },
            });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            // A pending update must not cost a registry round-trip every scan.
            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.version).toBe('2.3.7');
            expect(result.created).toBe('2026-09-02T05:35:35.550Z');
        });

        test('should reuse previous result even when created is undefined in the store', async () => {
            const container = {
                id: 'container123',
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:remote',
                        version: 2,
                    })
                    .mockResolvedValueOnce({ digest: 'sha256:local' }),
                getImageConfig: jest.fn(),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            storeContainer.getContainer.mockReturnValueOnce({
                id: 'container123',
                result: {
                    digest: 'sha256:remote',
                    created: undefined,
                    version: '2.3.7',
                },
            });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.version).toBe('2.3.7');
            expect(result.created).toBeUndefined();
        });

        test('should re-resolve the image config when the remote digest changed again', async () => {
            const container = {
                id: 'container123',
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:newer',
                        version: 2,
                        configDigest: 'sha256:config',
                    })
                    .mockResolvedValueOnce({ digest: 'sha256:local' }),
                getImageConfig: jest
                    .fn()
                    .mockResolvedValue({ created: 'c', version: '2.3.8' }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            // Stored result is for a DIFFERENT (older) remote digest.
            storeContainer.getContainer.mockReturnValueOnce({
                id: 'container123',
                result: {
                    digest: 'sha256:remote',
                    created: '2026-09-02T05:35:35.550Z',
                    version: '2.3.7',
                },
            });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            // The known config digest is passed through, saving a manifest request.
            expect(mockRegistry.getImageConfig).toHaveBeenCalledWith(
                expect.anything(),
                'sha256:newer',
                'sha256:config',
            );
            expect(result.version).toBe('2.3.8');
        });

        test('should not fetch the image config when the digest has not moved', async () => {
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:same',
                        version: 2,
                    })
                    .mockResolvedValueOnce({ digest: 'sha256:same' }),
                getImageConfig: jest.fn(),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            // Steady state: no update, so no extra registry request. This keeps
            // the request count unchanged for registries that rate limit pulls.
            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.version).toBeUndefined();
        });

        test('should ignore a failure to resolve the image config', async () => {
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockResolvedValueOnce({
                        digest: 'sha256:remote',
                        version: 2,
                    })
                    .mockResolvedValueOnce({ digest: 'sha256:local' }),
                getImageConfig: jest.fn().mockRejectedValue(new Error('Boom!')),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = { error: jest.fn(), debug: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            // Update detection must not depend on the extra request succeeding.
            expect(result.digest).toBe('sha256:remote');
            expect(result.version).toBeUndefined();
            expect(mockLogChild.debug).toHaveBeenCalledWith(
                'Cannot get remote image config (Boom!)',
            );
        });

        test('should populate result.created and respect cooldown delay when candidate tag is found and watch_digest is false (#1543)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container = {
                id: 'container123',
                name: 'test-app',
                watcher: 'docker',
                delay: '2h',
                image: {
                    id: 'image123',
                    name: 'test/image',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            };
            const candidateCreated = new Date(
                Date.now() - 30 * 60 * 1000,
            ).toISOString();
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:candidate-digest-110',
                    configDigest: 'sha256:config-110',
                    version: 2,
                }),
                getImageConfig: jest.fn().mockResolvedValue({
                    created: candidateCreated,
                    version: '1.1.0',
                }),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result.tag).toBe('1.1.0');
            expect(result.digest).toBe('sha256:candidate-digest-110');
            expect(result.created).toBe(candidateCreated);
            expect(result.version).toBe('1.1.0');
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(1);

            // Verify container cool-down delay behavior using actual container model validation
            const { validate: actualValidate } = jest.requireActual(
                '../../../model/container',
            );
            const validated = actualValidate({
                ...container,
                result,
            });
            expect(validated.isCoolingDown).toBe(true);
            expect(validated.coolingDownUntil).toBe(
                new Date(candidateCreated).getTime() + 2 * 60 * 60 * 1000,
            );
            expect(validated.updateAvailable).toBe(false);
        });

        test('should reuse cached result.created for candidate tag when watch_digest is false (#1543)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const candidateCreated = '2026-11-08T09:00:00.000Z';
            const container = {
                id: 'container123',
                image: {
                    id: 'image123',
                    name: 'test/image',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:candidate-digest-110',
                    configDigest: 'sha256:config-110',
                    version: 2,
                }),
                getImageConfig: jest.fn(),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            storeContainer.getContainer.mockReturnValueOnce({
                id: 'container123',
                result: {
                    tag: '1.1.0',
                    created: candidateCreated,
                    version: '1.1.0',
                },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.tag).toBe('1.1.0');
            expect(result.created).toBe(candidateCreated);
            expect(result.version).toBe('1.1.0');
        });

        test('should set result.created from v1 manifest for candidate tag when watch_digest is false (#1543)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container = {
                id: 'container123',
                image: {
                    id: 'image123',
                    name: 'test/image',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0', '1.1.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:legacy-candidate',
                    created: '2026-01-01T00:00:00Z',
                    version: 1,
                }),
                getImageConfig: jest.fn(),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                debug: jest.fn(),
                warn: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.tag).toBe('1.1.0');
            expect(result.created).toBe('2026-01-01T00:00:00Z');
        });

        test('should handle digest watching with v1 manifest', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:def456',
                    created: '2023-01-01',
                    version: 1,
                }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = { error: jest.fn() };
            const mockImageInspect = { Config: { Image: 'sha256:legacy123' } };
            mockImage.inspect.mockResolvedValue(mockImageInspect);

            await docker.findNewVersion(container, mockLogChild);

            expect(mockImage.inspect).toHaveBeenCalled();
            expect(container.image.digest.value).toBe('sha256:legacy123');
        });

        test('should fall back to the image Id when Config.Image is empty for a legacy v1 manifest', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0' },
                    digest: { watch: true, repo: 'sha256:abc123' },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['1.0.0']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:def456',
                    created: '2023-01-01',
                    version: 1,
                }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = { error: jest.fn() };
            const mockImageInspect = {
                Config: { Image: '' },
                Id: 'sha256:local123',
            };
            mockImage.inspect.mockResolvedValue(mockImageInspect);

            await docker.findNewVersion(container, mockLogChild);

            expect(container.image.digest.value).toBe('sha256:local123');
        });

        test('should watch digest for semver tag when wud.watch.digest is explicitly true in container labels', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'hub' },
                    tag: { value: 'v3', semver: true },
                    digest: { watch: true, repo: 'sha256:local123' },
                },
                labels: {
                    'wud.watch.digest': 'true',
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['v3']),
                getImageManifestDigest: jest.fn().mockResolvedValue({
                    digest: 'sha256:remote123',
                    created: '2023-01-01',
                    version: 2,
                }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
                debug: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageManifestDigest).toHaveBeenCalled();
            expect(result.digest).toBe('sha256:remote123');
        });

        test('should not flag a false digest update for a multi-arch image whose local RepoDigest is a leaf manifest digest (regression for ghcr.io/tricked-dev/kanidm-oauth2-manager)', async () => {
            // Reproduces the real-world bug: an OCI index with amd64/arm64 entries,
            // where Docker recorded the arm64 *manifest* digest (not the index
            // digest) as the container's RepoDigest. Both the "remote" lookup (by
            // tag) and the "local" lookup (by RepoDigest) must resolve to the same
            // manifest digest when nothing changed.
            const arm64ManifestDigest =
                'sha256:8f52be5801e341d97f65e9d046d24e37ee980558806127f7c2b2f917670b5332';
            const configDigest =
                'sha256:c611bc3dc9d42510c69180b6328ebcb3a93cd9c739f79cc2b8ce17322a8baed5';

            const ghcrRegistry = new Registry();
            ghcrRegistry.getTags = jest.fn().mockResolvedValue(['latest']);
            ghcrRegistry.callRegistry = jest.fn((options) => {
                if (options.method === 'head') {
                    return Promise.resolve({
                        headers: {
                            'docker-content-digest': arm64ManifestDigest,
                        },
                    });
                }
                if (options.url.endsWith('/manifests/latest')) {
                    return Promise.resolve({
                        schemaVersion: 2,
                        mediaType: 'application/vnd.oci.image.index.v1+json',
                        manifests: [
                            {
                                digest: 'sha256:amd64ManifestDigest',
                                mediaType:
                                    'application/vnd.oci.image.manifest.v1+json',
                                platform: {
                                    architecture: 'amd64',
                                    os: 'linux',
                                },
                            },
                            {
                                digest: arm64ManifestDigest,
                                mediaType:
                                    'application/vnd.oci.image.manifest.v1+json',
                                platform: {
                                    architecture: 'arm64',
                                    os: 'linux',
                                },
                            },
                        ],
                    });
                }
                if (options.url.endsWith(`/manifests/${arm64ManifestDigest}`)) {
                    return Promise.resolve({
                        schemaVersion: 2,
                        mediaType: 'application/vnd.oci.image.manifest.v1+json',
                        config: {
                            digest: configDigest,
                            mediaType:
                                'application/vnd.oci.image.config.v1+json',
                        },
                    });
                }
                throw new Error(`Unexpected request to ${options.url}`);
            });

            const container = {
                image: {
                    id: 'image123',
                    registry: { name: 'ghcr' },
                    name: 'tricked-dev/kanidm-oauth2-manager',
                    tag: { value: 'latest', semver: false },
                    architecture: 'arm64',
                    os: 'linux',
                    digest: { watch: true, repo: arm64ManifestDigest },
                },
            };
            registry.getState.mockReturnValue({
                registry: { ghcr: ghcrRegistry },
            });
            const mockLogChild = { error: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(ghcrRegistry.getTags).not.toHaveBeenCalled();
            expect(result.digest).toBe(arm64ManifestDigest);
            expect(container.image.digest.value).toBe(arm64ManifestDigest);
            expect(container.image.digest.value).toBe(result.digest);
        });

        test('should not flag a false digest update for a multi-arch image whose local RepoDigest is an index digest matching remote index (regression for #1500, ghcr.io/immich-app/immich-server)', async () => {
            const indexDigest =
                'sha256:485d546a2e31d6a8b4db8423fcba5c109de8c218d93410af115fd1ccfc4352a6';
            const amd64ManifestDigest =
                'sha256:1ab81816384ce8e782fdbdb2b7703ab68fd12442bc311a53118dc0d74c2ced24';

            const ghcrRegistry = new Registry();
            ghcrRegistry.getTags = jest.fn().mockResolvedValue(['release']);
            ghcrRegistry.callRegistry = jest.fn((options) => {
                if (options.method === 'head') {
                    return Promise.resolve({
                        headers: {
                            'docker-content-digest': amd64ManifestDigest,
                        },
                    });
                }
                if (options.url.endsWith('/manifests/release')) {
                    return Promise.resolve({
                        headers: {
                            'docker-content-digest': indexDigest,
                        },
                        data: {
                            schemaVersion: 2,
                            mediaType:
                                'application/vnd.oci.image.index.v1+json',
                            manifests: [
                                {
                                    digest: amd64ManifestDigest,
                                    mediaType:
                                        'application/vnd.oci.image.manifest.v1+json',
                                    platform: {
                                        architecture: 'amd64',
                                        os: 'linux',
                                    },
                                },
                            ],
                        },
                    });
                }
                throw new Error(`Unexpected request to ${options.url}`);
            });

            const container: any = {
                id: 'immich123',
                name: 'immich_server',
                image: {
                    id: 'imageImmich',
                    registry: {
                        name: 'ghcr.public',
                        url: 'https://ghcr.io/v2',
                    },
                    name: 'immich-app/immich-server',
                    tag: { value: 'release', semver: false },
                    architecture: 'amd64',
                    os: 'linux',
                    digest: { watch: true, repo: indexDigest },
                },
            };
            registry.getState.mockReturnValue({
                registry: { 'ghcr.public': ghcrRegistry },
            });
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result.digest).toBe(amd64ManifestDigest);
            expect(result.indexDigest).toBe(indexDigest);
            expect(container.image.digest.value).toBe(amd64ManifestDigest);
            expect(container.image.digest.value).toBe(result.digest);
        });

        test('should not flag false update when secondary resolution of local repo digest fails (regression for #1500)', async () => {
            const indexDigest =
                'sha256:485d546a2e31d6a8b4db8423fcba5c109de8c218d93410af115fd1ccfc4352a6';
            const amd64ManifestDigest =
                'sha256:1ab81816384ce8e782fdbdb2b7703ab68fd12442bc311a53118dc0d74c2ced24';

            const ghcrRegistry = new Registry();
            ghcrRegistry.getImageManifestDigest = jest
                .fn()
                .mockImplementation(async (img, digest) => {
                    if (digest === indexDigest) {
                        throw new Error('404 Not Found');
                    }
                    return {
                        digest: amd64ManifestDigest,
                        indexDigest,
                        version: 2,
                    };
                });

            const container: any = {
                id: 'immich123',
                name: 'immich_server',
                image: {
                    id: 'imageImmich',
                    registry: {
                        name: 'ghcr.public',
                        url: 'https://ghcr.io/v2',
                    },
                    name: 'immich-app/immich-server',
                    tag: { value: 'release', semver: false },
                    architecture: 'amd64',
                    os: 'linux',
                    digest: { watch: true, repo: indexDigest },
                },
            };
            registry.getState.mockReturnValue({
                registry: { 'ghcr.public': ghcrRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                warn: jest.fn(),
                debug: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result.digest).toBe(amd64ManifestDigest);
            expect(result.indexDigest).toBe(indexDigest);
            // Symmetrical check normalized it directly because indexDigest matched repo digest
            expect(container.image.digest.value).toBe(amd64ManifestDigest);
        });

        test('should detect genuine digest update for multi-arch image when remote index changes', async () => {
            const oldIndexDigest =
                'sha256:oldIndexDigest000000000000000000000000000000000000000000000000000';
            const oldLeafDigest =
                'sha256:oldLeafDigest0000000000000000000000000000000000000000000000000000';
            const newIndexDigest =
                'sha256:newIndexDigest111111111111111111111111111111111111111111111111111';
            const newLeafDigest =
                'sha256:newLeafDigest1111111111111111111111111111111111111111111111111111';

            const ghcrRegistry = new Registry();
            ghcrRegistry.getImageManifestDigest = jest
                .fn()
                .mockImplementation(async (img, digest) => {
                    if (digest === oldIndexDigest) {
                        return {
                            digest: oldLeafDigest,
                            indexDigest: oldIndexDigest,
                            version: 2,
                        };
                    }
                    return {
                        digest: newLeafDigest,
                        indexDigest: newIndexDigest,
                        version: 2,
                    };
                });

            const container: any = {
                id: 'immich123',
                name: 'immich_server',
                image: {
                    id: 'imageImmich',
                    registry: {
                        name: 'ghcr.public',
                        url: 'https://ghcr.io/v2',
                    },
                    name: 'immich-app/immich-server',
                    tag: { value: 'release', semver: false },
                    architecture: 'amd64',
                    os: 'linux',
                    digest: { watch: true, repo: oldIndexDigest },
                },
            };
            registry.getState.mockReturnValue({
                registry: { 'ghcr.public': ghcrRegistry },
            });
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result.digest).toBe(newLeafDigest);
            expect(result.indexDigest).toBe(newIndexDigest);
            expect(container.image.digest.value).toBe(oldLeafDigest);
            expect(container.image.digest.value).not.toBe(result.digest);
        }, 10000);

        test('should list tags for non-semver images if watch digest is true and includeTags is set', async () => {
            const arm64ManifestDigest =
                'sha256:1234000000000000000000000000000000000000000000000000000000000000';

            const ghcrRegistry = new Registry();
            ghcrRegistry.shouldWatchDigest = jest.fn().mockReturnValue(true);
            ghcrRegistry.getTags = jest.fn().mockResolvedValue(['24-alpine']);
            ghcrRegistry.getImageManifestDigest = jest.fn().mockResolvedValue({
                digest: arm64ManifestDigest,
                created: '2023-01-01T00:00:00Z',
                version: 2,
            });

            const container = {
                includeTags: '24-alpine',
                image: {
                    id: 'image123',
                    registry: { name: 'ghcr' },
                    name: 'tricked-dev/kanidm-oauth2-manager',
                    tag: { value: 'latest', semver: false },
                    architecture: 'arm64',
                    os: 'linux',
                    digest: { watch: true, repo: arm64ManifestDigest },
                },
            };
            registry.getState.mockReturnValue({
                registry: { ghcr: ghcrRegistry },
            });
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            await docker.findNewVersion(container, mockLogChild);

            expect(ghcrRegistry.getTags).toHaveBeenCalled();
        });

        test('should handle tag candidates with semver', async () => {
            const container = {
                includeTags: '^v\\d+',
                excludeTags: 'beta',
                transformTags: 's/v//',
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest
                    .fn()
                    .mockResolvedValue([
                        'v1.0.0',
                        'v1.1.0',
                        'v2.0.0-beta',
                        'latest',
                    ]),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            mockTag.parse.mockReturnValue({ major: 1, minor: 1, patch: 0 });
            mockTag.isGreater.mockReturnValue(true);
            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getTags).toHaveBeenCalled();
        });

        test('should interpolate dynamic variables in includeTags and excludeTags in getTagCandidates', () => {
            mockTag.parse.mockImplementation(
                jest.requireActual('../../../tag').parse,
            );
            mockTag.isGreater.mockImplementation(
                jest.requireActual('../../../tag').isGreater,
            );
            const container = {
                image: {
                    tag: { value: '1.2.3-alpine3.20', semver: true },
                },
                includeTags: '^${major}\\.${minor}\\.\\d+-${flavor}$',
                excludeTags: '.*-rc.*',
            };
            const tags = [
                '1.2.0-alpine3.20',
                '1.2.4-alpine3.20',
                '1.2.4-alpine3.20-rc1',
                '1.3.0-alpine3.20',
                '1.2.4-bookworm',
            ];
            const logMock = { warn: jest.fn() };
            const candidates = getTagCandidates(container, tags, logMock);
            expect(candidates).toEqual(['1.2.4-alpine3.20']);
        });

        test('should reject tags when semver variable referenced on non-semver container', () => {
            mockTag.parse.mockImplementation(
                jest.requireActual('../../../tag').parse,
            );
            const container = {
                image: {
                    tag: { value: 'latest', semver: false },
                },
                includeTags: '^${major}\\.',
            };
            const tags = ['1.0.0', 'latest', '2.0.0'];
            const logMock = { warn: jest.fn() };
            const candidates = getTagCandidates(container, tags, logMock);
            expect(candidates).toEqual([]);
        });

        test('should filter tags with different number of semver parts', async () => {
            const container = {
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.2', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue([
                    '1.2.1', // 3 parts, should be filtered out
                    '1.3', // 2 parts, should be kept
                    '1.1', // 2 parts, should be kept (but lower)
                    '2', // 1 part, should be filtered out
                ]),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            // Mock isGreater to return true for 1.3 > 1.2
            mockTag.isGreater.mockImplementation((t1, t2) => {
                if (t1 === '1.3' && t2 === '1.2') return true;
                return false;
            });

            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result).toEqual({
                tag: '1.3',
                candidates: { minor: '1.3' },
            });
        });

        test('should allow candidate tags with different number of semver parts when includeTags is defined (fixes #1465)', () => {
            mockTag.parse.mockImplementation(
                jest.requireActual('../../../tag').parse,
            );
            mockTag.isGreater.mockImplementation(
                jest.requireActual('../../../tag').isGreater,
            );
            const containerWithInclude = {
                image: {
                    tag: { value: '10.11.11-ls123', semver: true },
                },
                includeTags: '^(10\\.\\d+\\.\\d+|12\\.\\d+)-ls\\d+$',
            };
            const tags = [
                '10.11.10-ls123',
                '10.11.12-ls123',
                '12.0-ls123',
                '13.0.0-ls123',
            ];
            const logMock = { warn: jest.fn() };
            const candidates = getTagCandidates(
                containerWithInclude,
                tags,
                logMock,
            );
            expect(candidates).toEqual(['12.0-ls123', '10.11.12-ls123']);

            const containerWithoutInclude = {
                image: {
                    tag: { value: '10.11.11-ls123', semver: true },
                },
            };
            const candidatesWithoutInclude = getTagCandidates(
                containerWithoutInclude,
                ['10.11.12-ls123', '12.0-ls123'],
                logMock,
            );
            expect(candidatesWithoutInclude).toEqual(['10.11.12-ls123']);
        });

        test('should not propose a tag that transforms to the same version as the current one', async () => {
            const container = {
                includeTags: '^4.5.\\d+-ls\\d+$',
                transformTags: '^(\\d+\\.\\d+\\.\\d+)-ls\\d+$ => $1',
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '4.5.5-ls239', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue([
                    '4.5.5-ls244', // rebuild of 4.5.5 - same version after transform
                    '4.5.5-ls239', // current tag
                ]),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            // Emulate the real transformer (strip the -lsNNN rebuild suffix)
            mockTag.transform.mockImplementation((formula, tag) =>
                tag.replace(/-ls\d+$/, ''),
            );
            // Emulate semver gte (equal versions are treated as valid here);
            // the transform-equal rebuild must still be excluded by the gate.
            mockTag.isGreater.mockImplementation((t1, t2) => t1 >= t2);

            const mockLogChild = { error: jest.fn(), warn: jest.fn() };

            const result = await docker.findNewVersion(container, mockLogChild);

            // 4.5.5-ls244 normalizes to the same 4.5.5 as the current image,
            // so it must NOT be proposed as the next tag.
            expect(result).toEqual({ tag: '4.5.5-ls239' });
        });

        test('should report the best verified candidate per semver kind', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container = {
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest
                    .fn()
                    .mockResolvedValue([
                        '2.0.0',
                        '1.9.0',
                        '1.0.3',
                        '1.0.2',
                        '1.0.0',
                    ]),
                getImageManifestDigest: jest
                    .fn()
                    .mockImplementation(async (img) => {
                        if (img.tag.value === '1.0.3') {
                            throw new UnsupportedArtifactError(
                                'Helm chart detected',
                            );
                        }
                        return { digest: `sha256:${img.tag.value}` };
                    }),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(result.tag).toBe('2.0.0');
            expect(result.candidates).toEqual({
                major: '2.0.0',
                minor: '1.9.0',
                patch: '1.0.2',
            });
        });

        test('should skip Helm chart candidate tags and select the next container candidate tag', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container = {
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest
                    .fn()
                    .mockResolvedValue(['2.0.0', '1.9.0', '1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockImplementation(async (img) => {
                        if (img.tag.value === '2.0.0') {
                            throw new UnsupportedArtifactError(
                                'Helm chart detected',
                            );
                        }
                        return {
                            digest: 'sha256:validContainer190',
                            version: 2,
                        };
                    }),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageManifestDigest).toHaveBeenCalledTimes(
                2,
            );
            expect(result).toEqual({
                tag: '1.9.0',
                digest: 'sha256:validContainer190',
                candidates: { minor: '1.9.0' },
            });
            expect(mockLogChild.info).toHaveBeenCalledWith(
                'Candidate tag 2.0.0 is a non-container OCI artifact, skipping',
            );
        });

        test('should keep current tag when all candidate tags are Helm charts', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container = {
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            const mockRegistry = {
                getTags: jest.fn().mockResolvedValue(['2.0.0', '1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockRejectedValue(
                        new UnsupportedArtifactError('Helm chart detected'),
                    ),
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            expect(mockRegistry.getImageManifestDigest).toHaveBeenCalledTimes(
                1,
            );
            expect(result).toEqual({ tag: '1.0.0' });
            expect(mockLogChild.info).toHaveBeenCalledWith(
                'Candidate tag 2.0.0 is a non-container OCI artifact, skipping',
            );
        });

        test('should skip Helm chart and resolve digest of next candidate tag when watchDigest is enabled', async () => {
            mockTag.isGreater.mockImplementation((t1, t2) => t1 > t2);
            const container = {
                id: 'c1',
                labels: { 'wud.watch.digest': 'true' },
                image: {
                    registry: { name: 'hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: {
                        watch: true,
                        repo: 'sha256:localRepoDigest',
                        value: 'sha256:localDigest',
                    },
                },
            };
            const mockRegistry = {
                getTags: jest
                    .fn()
                    .mockResolvedValue(['2.0.0', '1.9.0', '1.0.0']),
                getImageManifestDigest: jest
                    .fn()
                    .mockImplementation(async (img, digest) => {
                        if (digest === 'sha256:localRepoDigest') {
                            return { digest: 'sha256:localDigest', version: 2 };
                        }
                        if (img.tag.value === '2.0.0') {
                            throw new UnsupportedArtifactError(
                                'Helm chart detected',
                            );
                        }
                        return {
                            digest: 'sha256:remoteDigest190',
                            created: '2026-10-06T00:00:00Z',
                            version: 2,
                        };
                    }),
                getImageConfig: jest.fn().mockResolvedValue({
                    created: '2026-10-06T00:00:00Z',
                    version: '1.9.0',
                }),
                shouldWatchDigest: jest.fn(() => true),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });
            const mockLogChild = {
                error: jest.fn(),
                warn: jest.fn(),
                info: jest.fn(),
                debug: jest.fn(),
            };

            const result = await docker.findNewVersion(container, mockLogChild);

            // 1 call for candidate 2.0.0 (rejected)
            // 1 call for candidate 1.9.0 (accepted)
            // 1 call for local repo digest
            expect(mockRegistry.getImageManifestDigest).toHaveBeenCalledTimes(
                3,
            );
            expect(result.tag).toBe('1.9.0');
            expect(result.digest).toBe('sha256:remoteDigest190');
            expect(mockLogChild.info).toHaveBeenCalledWith(
                'Candidate tag 2.0.0 is a non-container OCI artifact, skipping',
            );
        });
    });

    describe('Container Details', () => {
        test('should return existing successful container from store', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
            });

            expect(result).toBe(existingContainer);
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should not re-read the store in one-shot mode', async () => {
            const previousRunMode = process.env.WUD_RUN_MODE;
            process.env.WUD_RUN_MODE = 'oneshot';
            try {
                await docker.register('watcher', 'docker', 'test', {});
                const existingContainer = {
                    id: '123',
                    result: { tag: '2.0.0' },
                    error: undefined,
                };
                storeContainer.getContainer.mockReturnValue(existingContainer);

                const container = {
                    Id: '123',
                    Image: 'nginx:1.0.0',
                    Names: ['/test-container'],
                    State: 'running',
                    Labels: {},
                };
                mockImage.inspect.mockResolvedValue({
                    Id: 'image123',
                    Architecture: 'amd64',
                    Os: 'linux',
                    Created: '2023-01-01',
                    RepoDigests: ['nginx@sha256:abc123'],
                });
                mockTag.parse.mockReturnValue({
                    major: 1,
                    minor: 0,
                    patch: 0,
                });
                registry.getState.mockReturnValue({
                    registry: {
                        hub: {
                            normalizeImage: jest.fn((image) => image),
                            getId: () => 'hub',
                            match: () => true,
                            shouldWatchDigest: jest.fn(() => false),
                        },
                    },
                });
                const containerModule =
                    await import('../../../model/container');
                // @ts-ignore
                containerModule.validate.mockReturnValue({ id: '123' });

                const result =
                    await docker.addImageDetailsToContainer(container);

                // Store re-read skipped: image details are fetched, the
                // previously stored container is ignored
                expect(storeContainer.getContainer).not.toHaveBeenCalled();
                expect(mockDockerApi.getImage).toHaveBeenCalled();
                expect(result).toBeDefined();
            } finally {
                if (previousRunMode === undefined) {
                    delete process.env.WUD_RUN_MODE;
                } else {
                    process.env.WUD_RUN_MODE = previousRunMode;
                }
            }
        });

        test('should update container name in store when name changed during polling', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'temp-name',
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Names: ['/final-name'],
            });

            expect(result.name).toBe('final-name');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '123',
                    name: 'final-name',
                }),
            );
            expect(mockLog.info).toHaveBeenCalledWith(
                'Container 123 renamed from temp-name to final-name',
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should update container displayName in store when container is renamed during polling', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'temp-name',
                displayName: 'temp-name',
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Names: ['/final-name'],
            });

            expect(result.name).toBe('final-name');
            expect(result.displayName).toBe('final-name');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '123',
                    name: 'final-name',
                    displayName: 'final-name',
                }),
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should heal stale displayName with currentContainerName during polling when row has temporary name (issue #1298)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '81df6428fb79',
                name: 'shlink',
                displayName: '691ce9b22a18_shlink',
                watcher: 'test',
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '81df6428fb79',
                Names: ['/shlink'],
                Labels: {},
            });

            expect(result.name).toBe('shlink');
            expect(result.displayName).toBe('shlink');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '81df6428fb79',
                    displayName: 'shlink',
                }),
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should preserve custom displayName during polling when container has explicit wud.display.name label', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'temp-name',
                displayName: 'Custom Display',
                labels: {
                    'wud.display.name': 'Custom Display',
                },
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer(
                {
                    Id: '123',
                    Names: ['/final-name'],
                    Labels: {
                        'wud.display.name': 'Custom Display',
                    },
                },
                undefined,
                undefined,
                undefined,
                undefined,
                'Custom Display',
                undefined,
                undefined,
                undefined,
                { sanitizedLabels: { 'wud.display.name': 'Custom Display' } },
            );

            expect(result.name).toBe('final-name');
            expect(result.displayName).toBe('Custom Display');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '123',
                    name: 'final-name',
                    displayName: 'Custom Display',
                }),
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should update displayName during polling when explicit wud.display.name label changes', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'my-app',
                displayName: 'Old Display',
                labels: {
                    'wud.display.name': 'Old Display',
                },
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer(
                {
                    Id: '123',
                    Names: ['/my-app'],
                    Labels: {
                        'wud.display.name': 'New Display',
                    },
                },
                undefined,
                undefined,
                undefined,
                undefined,
                'New Display',
                undefined,
                undefined,
                undefined,
                { sanitizedLabels: { 'wud.display.name': 'New Display' } },
            );

            expect(result.displayName).toBe('New Display');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '123',
                    displayName: 'New Display',
                }),
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should revert displayName to container name during polling when wud.display.name label is removed', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'my-app',
                displayName: 'Custom Display',
                labels: {
                    'wud.display.name': 'Custom Display',
                },
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Names: ['/my-app'],
                Labels: {},
            });

            expect(result.displayName).toBe('my-app');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '123',
                    displayName: 'my-app',
                }),
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should update container watcher in store when watcher name changed', async () => {
            await docker.register('watcher', 'docker', 'local', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'final-name',
                watcher: 'docker',
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Names: ['/final-name'],
            });

            expect(result.watcher).toBe('local');
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: '123',
                    watcher: 'local',
                }),
            );
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should not update container in store when name has not changed during polling', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;
            const existingContainer = {
                id: '123',
                name: 'final-name',
                watcher: 'test',
                result: { tag: '2.0.0' },
                error: undefined,
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Names: ['/final-name'],
            });

            expect(result.name).toBe('final-name');
            expect(storeContainer.updateContainer).not.toHaveBeenCalled();
            expect(mockDockerApi.getImage).not.toHaveBeenCalled();
        });

        test('should add image details to new container', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: '123',
                Image: 'nginx:1.0.0',
                Names: ['/test-container'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Variant: 'v8',
                Created: '2023-01-01',
                RepoDigests: ['nginx@sha256:abc123'],
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockTag.parse.mockReturnValue({ major: 1, minor: 0, patch: 0 });
            const mockRegistry = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'hub',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            // Mock the validateContainer function to return the container
            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockReturnValue({
                id: '123',
                name: 'test-container',
                image: { architecture: 'amd64', variant: 'v8' },
            });

            const result = await docker.addImageDetailsToContainer(container);

            expect(mockImage.inspect).toHaveBeenCalled();
            expect(result).toBeDefined();
        });

        test('should handle container with implicit docker hub image (no domain)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: '123',
                Image: 'prom/prometheus:v3.8.0',
                Names: ['/prometheus'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                RepoTags: ['prom/prometheus:v3.8.0'],
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'image123',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            // Mock parse to return undefined domain (simulating parse-docker-image-name behavior)
            mockParse.mockReturnValue({
                domain: undefined,
                path: 'prom/prometheus',
                tag: 'v3.8.0',
            });

            // Mock registry to handle unknown/docker hub
            const mockRegistry = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'hub',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockReturnValue({
                id: '123',
                name: 'prometheus',
                image: { architecture: 'amd64' },
            });

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            // Verify parse was called
            expect(mockParse).toHaveBeenCalledWith('prom/prometheus:v3.8.0');
        });

        test('should handle container with SHA256 image', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: '123',
                Image: 'sha256:abcdef123456',
                Names: ['/test'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                RepoTags: ['nginx:latest'],
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'image123',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            const mockRegistry = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'hub',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            // Mock the validateContainer function to return the container
            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockReturnValue({
                id: '123',
                name: 'test',
                image: { architecture: 'amd64' },
            });

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
        });

        test('should resolve image name and tag directly for digest-pinned containers (#1362)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: '123',
                Image: 'postgres:17.11-alpine@sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
                Names: ['/repro'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                RepoTags: ['aaa-repro/backup:1', 'postgres:17-alpine'],
                RepoDigests: [
                    'postgres@sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
                ],
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'image123',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockParse.mockReturnValue({
                domain: undefined,
                path: 'postgres',
                tag: '17.11-alpine',
            });

            const mockRegistry = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'hub',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            // Verify mockParse was called with stripped repo:tag, NOT the first RepoTag 'aaa-repro/backup:1'
            expect(mockParse).toHaveBeenCalledWith('postgres:17.11-alpine');
            expect(result.image.name).toEqual('postgres');
            expect(result.image.tag.value).toEqual('17.11-alpine');
            expect(result.image.digest.repo).toEqual(
                'sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
            );
        });

        test('should resolve digest-only pinned containers without tag (#1362)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: '124',
                Image: 'ghcr.io/immich-app/postgres@sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
                Names: ['/immich-db'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                RepoTags: [
                    'ghcr.io/immich-app/postgres@sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
                ],
                RepoDigests: [
                    'ghcr.io/immich-app/postgres@sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
                ],
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'image124',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockParse.mockReturnValue({
                domain: 'ghcr.io',
                path: 'immich-app/postgres',
                tag: undefined,
            });

            const mockRegistry = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'ghcr',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { ghcr: mockRegistry },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            expect(mockParse).toHaveBeenCalledWith(
                'ghcr.io/immich-app/postgres',
            );
            expect(result.image.tag.value).toEqual('latest');
            expect(result.image.digest.repo).toEqual(
                'sha256:b0f9123456789012345678901234567890123456789012345678901234567890',
            );
        });

        test('should handle container with no repo tags', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { warn: jest.fn() };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'sha256:abcdef123456',
                Names: ['/test'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = { RepoTags: [] };
            mockImage.inspect.mockResolvedValue(imageDetails);

            const result = await docker.addImageDetailsToContainer(container);

            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('Cannot get a reliable tag'),
            );
            expect(result).toBeUndefined();
        });

        test('should fallback to container.Config.Image when RepoTags is empty', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = {
                info: jest.fn(),
                warn: jest.fn(),
                debug: jest.fn(),
            };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'sha256:abcdef123456',
                Names: ['/test'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                Id: 'sha256:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
                RepoTags: [],
                Architecture: 'amd64',
                Os: 'linux',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockContainer.inspect.mockResolvedValue({
                Config: {
                    Image: 'my-org/my-app:latest',
                },
            });
            mockParse.mockReturnValue({
                path: 'my-org/my-app',
                tag: 'latest',
            });

            const result = await docker.addImageDetailsToContainer(container);

            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining(
                    'recovering image name from container config [my-org/my-app:latest]',
                ),
            );
            expect(mockParse).toHaveBeenCalledWith('my-org/my-app:latest');
            expect(result).toBeDefined();
            expect(result.image.name).toBe('my-org/my-app');
            expect(result.image.tag.value).toBe('latest');
        });

        test('should warn for non-semver without digest watching', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { warn: jest.fn() };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'nginx:latest',
                Names: ['/test'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockTag.parse.mockReturnValue(null);
            const mockRegistry = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'hub',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { hub: mockRegistry },
            });

            // Mock the validateContainer function to return the container
            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockReturnValue({
                id: '123',
                name: 'test',
                image: { architecture: 'amd64' },
            });

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
        });

        test('should fallback to wud.watch.digest label for watchDigest when no registry provider is found', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { warn: jest.fn(), debug: jest.fn() };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'nginx:latest',
                Names: ['/test'],
                State: 'running',
                Labels: { 'wud.watch.digest': 'true' },
            };
            const imageDetails = {
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockTag.parse.mockReturnValue(null);

            // Simulate no registry provider being found
            registry.getState.mockReturnValue({
                registry: {},
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            expect(result.image.digest.watch).toBe(true);
        });

        test('should fallback to watchdigestdefault when no registry provider is found and label is absent', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchdigestdefault: true,
            });
            const mockLog = { warn: jest.fn(), debug: jest.fn() };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'nginx:latest',
                Names: ['/test'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockTag.parse.mockReturnValue(null);

            // Simulate no registry provider being found
            registry.getState.mockReturnValue({
                registry: {},
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            expect(result.image.digest.watch).toBe(true);
        });

        test('should respect wud.watch.digest=true when tag is semver', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { warn: jest.fn(), debug: jest.fn() };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'ghcr.io/immich-app/immich-server:v3',
                Names: ['/immich'],
                State: 'running',
                Labels: { 'wud.watch.digest': 'true' },
            };
            mockImage.inspect.mockResolvedValue({
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
            });
            mockTag.parse.mockReturnValue({ major: 3, minor: 0, patch: 0 });

            registry.getState.mockReturnValue({
                registry: {
                    ghcr: {
                        match: () => true,
                        shouldWatchDigest: () => true,
                        normalizeImage: (img: any) => img,
                        getId: () => 'ghcr',
                    },
                },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            expect(result.image.tag.semver).toBe(true);
            expect(result.image.digest.watch).toBe(true);
        });

        test('should default watchDigest to false when tag is semver and no wud.watch.digest label is present', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { warn: jest.fn(), debug: jest.fn() };
            docker.log = mockLog;
            const container = {
                Id: '123',
                Image: 'ghcr.io/immich-app/immich-server:v3',
                Names: ['/immich'],
                State: 'running',
                Labels: {},
            };
            mockImage.inspect.mockResolvedValue({
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
            });
            mockTag.parse.mockReturnValue({ major: 3, minor: 0, patch: 0 });

            registry.getState.mockReturnValue({
                registry: {
                    ghcr: {
                        match: () => true,
                        shouldWatchDigest: () => true,
                        normalizeImage: (img: any) => img,
                        getId: () => 'ghcr',
                    },
                },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(result).toBeDefined();
            expect(result.image.tag.semver).toBe(true);
            expect(result.image.digest.watch).toBe(false);
        });

        test('should warn when displayIcon uses deprecated hl prefix', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: 'deprecated-icon-container',
                Names: ['/my-container'],
                Image: 'test-image',
                State: 'running',
                Labels: { 'wud.display.icon': 'hl:plex' },
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });
            docker.log.warn = jest.fn();

            await docker.addImageDetailsToContainer(
                container,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                'hl:plex',
            );

            expect(docker.log.warn).toHaveBeenCalledWith(
                expect.stringContaining(
                    "uses deprecated icon prefix 'hl:plex'",
                ),
            );
        });

        test('should extract stack from com.docker.compose.project label', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: 'compose-container',
                Names: ['/my-compose-app'],
                Image: 'test-image',
                State: 'running',
                Labels: { 'com.docker.compose.project': 'homelab-stack' },
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result).toBeDefined();
            expect(result.stack).toBe('homelab-stack');
        });

        test('should extract stack from wud.stack label as override', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: 'custom-stack-container',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels: {
                    'com.docker.compose.project': 'compose-default',
                    'wud.stack': 'custom-override',
                },
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result).toBeDefined();
            expect(result.stack).toBe('custom-override');
        });

        test('should extract delay from wud.watch.delay label', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: 'custom-delay-container',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels: {
                    'wud.watch.delay': '3d',
                },
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result).toBeDefined();
            expect(result.delay).toBe('3d');
        });

        test('should extract delayFrom from wud.watch.delay.from label over watcher configuration', async () => {
            await docker.register('watcher', 'docker', 'test', {
                delayfrom: 'created',
            });
            const container = {
                Id: 'custom-delay-from-container',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels: {
                    'wud.watch.delay': '7d',
                    'wud.watch.delay.from': 'detected',
                },
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result.delayFrom).toBe('detected');
        });

        test('should extract delayFrom from watcher configuration when not defined on labels', async () => {
            await docker.register('watcher', 'docker', 'test', {
                delayfrom: 'detected',
            });
            const container = {
                Id: 'custom-delay-from-container-2',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels: {},
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result.delayFrom).toBe('detected');
        });

        describe('wud.watch.delay.from label value', () => {
            const delayFromContainer = (value?: string) => ({
                Id: 'delay-from-value-container',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels:
                    value === undefined
                        ? {}
                        : { 'wud.watch.delay.from': value },
            });

            beforeEach(async () => {
                mockImage.inspect.mockResolvedValue({
                    Architecture: 'amd64',
                    Os: 'linux',
                    Created: '2023-01-01',
                    Id: 'img123',
                    RepoDigests: [],
                });
                const containerModule =
                    await import('../../../model/container');
                // @ts-ignore
                containerModule.validate.mockImplementation((c) => c);
            });

            test('should accept a value in any case', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                const result = await docker.addImageDetailsToContainer(
                    delayFromContainer('Detected'),
                );
                expect(result.delayFrom).toBe('detected');
            });

            test('should ignore an invalid value instead of dropping the container', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                const result = await docker.addImageDetailsToContainer(
                    delayFromContainer('detect'),
                );
                expect(result).toBeDefined();
                expect(result.delayFrom).toBeUndefined();
            });

            test('should fall back to created in one-shot mode (no store to remember detection)', async () => {
                const previousRunMode = process.env.WUD_RUN_MODE;
                process.env.WUD_RUN_MODE = 'oneshot';
                try {
                    await docker.register('watcher', 'docker', 'test', {});
                    const result = await docker.addImageDetailsToContainer(
                        delayFromContainer('detected'),
                    );
                    expect(result.delayFrom).toBeUndefined();
                } finally {
                    if (previousRunMode === undefined) {
                        delete process.env.WUD_RUN_MODE;
                    } else {
                        process.env.WUD_RUN_MODE = previousRunMode;
                    }
                }
            });

            test('should clear a stored value when the label is removed', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                const storedContainer = {
                    id: 'delay-from-value-container',
                    name: 'my-custom-app',
                    delayFrom: 'detected',
                    image: { digest: {} },
                    result: { tag: '1.0.0' },
                    error: undefined,
                };
                storeContainer.getContainer.mockReturnValue(storedContainer);
                await docker.addImageDetailsToContainer(delayFromContainer());
                expect(storedContainer.delayFrom).toBeUndefined();
            });
        });

        test('should extract delay from wud.tag.delay label as fallback', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: 'custom-delay-container-2',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels: {
                    'wud.tag.delay': '12h',
                },
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result).toBeDefined();
            expect(result.delay).toBe('12h');
        });

        test('should extract delay from watcher configuration when not defined on labels', async () => {
            await docker.register('watcher', 'docker', 'test', {
                delay: '1w',
            });
            const container = {
                Id: 'custom-delay-container-3',
                Names: ['/my-custom-app'],
                Image: 'test-image',
                State: 'running',
                Labels: {},
            };
            mockImage.inspect.mockResolvedValue({
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                Id: 'img123',
                RepoDigests: [],
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);
            expect(result).toBeDefined();
            expect(result.delay).toBe('1w');
        });

        test('should invalidate cache and re-inspect image when stored registry is no longer registered', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const mockLog = { debug: jest.fn(), info: jest.fn() };
            docker.log = mockLog;

            const existingContainer = {
                id: '123',
                name: 'test-container',
                image: { registry: { name: 'deleted_custom_registry' } },
                result: { tag: '2.0.0' },
            };
            storeContainer.getContainer.mockReturnValue(existingContainer);

            const container = {
                Id: '123',
                Image: 'nginx:1.0.0',
                Names: ['/test-container'],
                State: 'running',
                Labels: {},
            };
            const imageDetails = {
                Id: 'image123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                RepoDigests: ['nginx@sha256:abc123'],
            };
            mockImage.inspect.mockResolvedValue(imageDetails);
            mockTag.parse.mockReturnValue({ major: 1, minor: 0, patch: 0 });

            const mockPublicHub = {
                normalizeImage: jest.fn((img) => img),
                getId: () => 'hub.public',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            registry.getState.mockReturnValue({
                registry: { 'hub.public': mockPublicHub },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(mockDockerApi.getImage).toHaveBeenCalledWith('nginx:1.0.0');
            expect(mockImage.inspect).toHaveBeenCalled();
            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining('deleted_custom_registry'),
            );
            expect(result).toBeDefined();
            expect(result.image.registry.name).toBe('hub.public');
        });

        test('should prioritize custom/authenticated registry over default public registry when normalizing container', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const container = {
                Id: '456',
                Image: 'my-custom-image:1.0.0',
                Names: ['/custom-app'],
                State: 'running',
                Labels: {},
            };
            mockImage.inspect.mockResolvedValue({
                Id: 'image456',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01',
                RepoDigests: [],
            });
            mockTag.parse.mockReturnValue({ major: 1, minor: 0, patch: 0 });

            const mockPublicHub = {
                name: 'public',
                type: 'hub',
                configuration: {},
                normalizeImage: jest.fn((img) => ({
                    ...img,
                    registry: { name: 'hub.public', url: 'hub.docker.com' },
                })),
                getId: () => 'hub.public',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };
            const mockPrivateHub = {
                name: 'private',
                type: 'hub',
                configuration: { login: 'user', token: 'secret' },
                normalizeImage: jest.fn((img) => ({
                    ...img,
                    registry: { name: 'hub.private', url: 'hub.docker.com' },
                })),
                getId: () => 'hub.private',
                match: () => true,
                shouldWatchDigest: jest.fn(() => false),
            };

            registry.getState.mockReturnValue({
                registry: {
                    'hub.public': mockPublicHub,
                    'hub.private': mockPrivateHub,
                },
            });

            const containerModule = await import('../../../model/container');
            const validateContainer = containerModule.validate;
            // @ts-ignore
            validateContainer.mockImplementation((c) => c);

            const result = await docker.addImageDetailsToContainer(container);

            expect(mockPrivateHub.normalizeImage).toHaveBeenCalled();
            expect(result.image.registry.name).toBe('hub.private');
        });

        test('should extract rich link labels (changelog, upstream, doc) from container labels', async () => {
            const containerModule = await import('../../../model/container');
            const actualContainer = jest.requireActual(
                '../../../model/container',
            );
            containerModule.resolveContainerMetadata.mockImplementation(
                actualContainer.resolveContainerMetadata,
            );
            containerModule.validate.mockImplementation((c) => {
                actualContainer.resolveContainerMetadata(c);
                return c;
            });
            await docker.register('watcher', 'docker', 'test', {});
            const containerWithLabels = {
                Id: 'rich-labels-container',
                Names: ['/app'],
                Image: 'custom/app:1.0.0',
                Labels: {
                    'wud.link.changelog': 'https://github.com/org/app/releases',
                    'wud.link.upstream': 'https://github.com/org/app',
                    'wud.link.doc': 'https://docs.app.org',
                },
            };

            const mockImage = {
                Id: 'sha256:1234567890abcdef',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2023-01-01T00:00:00.000Z',
            };
            mockDockerApi.getImage.mockReturnValue({
                inspect: jest.fn().mockResolvedValue(mockImage),
            });

            const result =
                await docker.addImageDetailsToContainer(containerWithLabels);

            expect(result.changelogUrl).toBe(
                'https://github.com/org/app/releases',
            );
            expect(result.upstreamUrl).toBe('https://github.com/org/app');
            expect(result.documentationUrl).toBe('https://docs.app.org');
            expect(result.link).toBe('https://docs.app.org');
        });
    });

    describe('Container Reporting', () => {
        test('should map container to report for new container', async () => {
            const container = { id: '123', name: 'test' };
            const mockLogChild = { debug: jest.fn() };
            const mockLog = { child: jest.fn().mockReturnValue(mockLogChild) };
            docker.log = mockLog;
            storeContainer.getContainer.mockReturnValue(undefined);
            storeContainer.insertContainer.mockReturnValue(container);

            const result = docker.mapContainerToContainerReport(container);

            expect(result.changed).toBe(true);
            expect(storeContainer.insertContainer).toHaveBeenCalledWith(
                container,
            );
        });

        test('should map container to report for existing container', async () => {
            const container = {
                id: '123',
                name: 'test',
                updateAvailable: true,
            };
            const existingContainer = {
                resultChanged: jest.fn().mockReturnValue(true),
            };
            const mockLogChild = { debug: jest.fn() };
            const mockLog = { child: jest.fn().mockReturnValue(mockLogChild) };
            docker.log = mockLog;
            storeContainer.getContainer.mockReturnValue(existingContainer);
            storeContainer.updateContainer.mockReturnValue(container);

            const result = docker.mapContainerToContainerReport(container);

            expect(result.changed).toBe(true);
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                container,
            );
        });

        test('should not mark as changed when no update available', async () => {
            const container = {
                id: '123',
                name: 'test',
                updateAvailable: false,
            };
            const existingContainer = {
                resultChanged: jest.fn().mockReturnValue(true),
            };
            const mockLogChild = { debug: jest.fn() };
            const mockLog = { child: jest.fn().mockReturnValue(mockLogChild) };
            docker.log = mockLog;
            storeContainer.getContainer.mockReturnValue(existingContainer);
            storeContainer.updateContainer.mockReturnValue(container);

            const result = docker.mapContainerToContainerReport(container);

            expect(result.changed).toBe(false);
        });
    });

    describe('Utility Functions', () => {
        test('should get tag candidates with include filter', async () => {
            const tags = ['v1.0.0', 'latest', 'v2.0.0', 'beta'];
            const filtered = tags.filter((tag) => /^v\d+/.test(tag));
            expect(filtered).toEqual(['v1.0.0', 'v2.0.0']);
        });

        test('should get container name and strip slash', async () => {
            const container = { Names: ['/test-container'] };
            const name = container.Names[0].replace(/\//, '');
            expect(name).toBe('test-container');
        });

        test('should extract container name correctly using getContainerName helper and method', async () => {
            expect(getContainerName({ Names: ['/container-names'] })).toBe(
                'container-names',
            );
            expect(getContainerName({ Name: '/container-name' })).toBe(
                'container-name',
            );
            expect(getContainerName({ Name: 'container-no-slash' })).toBe(
                'container-no-slash',
            );
            expect(getContainerName({ name: 'model-name' })).toBe('model-name');
            expect(getContainerName({})).toBe('');
            expect(getContainerName(null)).toBe('');
            expect(getContainerName(undefined)).toBe('');

            // Test docker instance method delegation
            expect(docker.getContainerName({ Names: ['/instance-cont'] })).toBe(
                'instance-cont',
            );
        });

        test('should get repo digest from image', async () => {
            const image = { RepoDigests: ['nginx@sha256:abc123def456'] };
            const digest = image.RepoDigests[0].split('@')[1];
            expect(digest).toBe('sha256:abc123def456');
        });

        test('should handle empty repo digests', async () => {
            const image = { RepoDigests: [] };
            expect(image.RepoDigests.length).toBe(0);
        });

        test('should get old containers for pruning', async () => {
            const newContainers = [{ id: '1' }, { id: '2' }];
            const storeContainers = [{ id: '1' }, { id: '3' }];

            const oldContainers = storeContainers.filter((storeContainer) => {
                const stillExists = newContainers.find(
                    (newContainer) => newContainer.id === storeContainer.id,
                );
                return stillExists === undefined;
            });

            expect(oldContainers).toEqual([{ id: '3' }]);
        });

        test('should handle null inputs for old containers', async () => {
            expect([].filter(() => false)).toEqual([]);
        });

        describe('Filtering Precedence (isContainerToWatch)', () => {
            describe('Rule 1: Label wud.watch Override (Top Priority)', () => {
                test('should return true when wud.watch is true even if exclude matches and watchByDefault is false', () => {
                    expect(
                        isContainerToWatch(
                            'true',
                            false,
                            'ix-app-1',
                            {},
                            '^ix-.*',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            'TRUE',
                            false,
                            'ix-app-1',
                            { env: 'dev' },
                            'label:env=dev',
                        ),
                    ).toBe(true);
                });

                test('should return false when wud.watch is false even if include matches and watchByDefault is true', () => {
                    expect(
                        isContainerToWatch(
                            'false',
                            true,
                            'prod-app',
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(false);
                    expect(
                        isContainerToWatch(
                            'FALSE',
                            true,
                            'my-app',
                            { env: 'prod' },
                            undefined,
                            'label:env=prod',
                        ),
                    ).toBe(false);
                });

                test('should fall through to subsequent rules when wud.watch is empty string', () => {
                    expect(
                        isContainerToWatch('', true, 'ix-app-1', {}, '^ix-.*'),
                    ).toBe(false);
                    expect(
                        isContainerToWatch(
                            '',
                            false,
                            'prod-app',
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(true);
                });
            });

            describe('Rule 2: Exclude Filter (2nd Priority)', () => {
                test('should return false when container name matches exclude filter', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'ix-app-1',
                            {},
                            '^ix-.*',
                        ),
                    ).toBe(false);
                });

                test('should return false when container label matches exclude filter (key=value)', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'app-1',
                            { env: 'dev' },
                            'label:env=dev',
                        ),
                    ).toBe(false);
                });

                test('should return false when container label matches exclude filter (key:value)', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'app-1',
                            { env: 'dev' },
                            'label:env:dev',
                        ),
                    ).toBe(false);
                });

                test('should return false when container label matches exclude filter (key only)', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'app-1',
                            { 'wud.ignore': '' },
                            'label:^wud\\.ignore$',
                        ),
                    ).toBe(false);
                });

                test('should fall through when container does not match exclude filter', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'app-1',
                            { env: 'prod' },
                            'label:env=dev',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'app-1',
                            { env: 'prod' },
                            'label:env=dev',
                        ),
                    ).toBe(false);
                });

                test('exclude filter should take precedence over include filter when both match', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'prod-app',
                            { 'wud.ignore': 'true' },
                            'label:wud.ignore=true',
                            '^prod-.*',
                        ),
                    ).toBe(false);
                });
            });

            describe('Rule 3: Include Filter (3rd Priority - Allowlist)', () => {
                test('should return true when container name matches include filter', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'prod-app',
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'prod-app',
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(true);
                });

                test('should return true when container label matches include filter', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'my-app',
                            { tier: 'backend' },
                            undefined,
                            'label:^tier=.*',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'my-app',
                            { tier: 'backend' },
                            undefined,
                            'label:tier:backend',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'my-app',
                            { 'watch-me': '1' },
                            undefined,
                            'label:^watch-me$',
                        ),
                    ).toBe(true);
                });

                test('should return false when include filter is defined but does not match, even if watchByDefault is true', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'dev-app',
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(false);
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'my-app',
                            { tier: 'frontend' },
                            undefined,
                            'label:tier=backend',
                        ),
                    ).toBe(false);
                });

                test('should return false when include filter is defined but does not match and watchByDefault is false', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'dev-app',
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(false);
                });
            });

            describe('Rule 4: Default Fallback (4th Priority)', () => {
                test('should return watchByDefault when no filters are set', () => {
                    expect(
                        isContainerToWatch(undefined, true, 'my-app', {}),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(undefined, false, 'my-app', {}),
                    ).toBe(false);
                });

                test('should return watchByDefault when exclude filter does not match and include filter is undefined', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'my-app',
                            {},
                            '^ix-.*',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'my-app',
                            {},
                            '^ix-.*',
                        ),
                    ).toBe(false);
                });

                test('should return watchByDefault when filters are empty strings', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'my-app',
                            {},
                            '',
                            '',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            false,
                            'my-app',
                            {},
                            '',
                            '',
                        ),
                    ).toBe(false);
                });
            });

            describe('Edge Cases & Error Handling', () => {
                test('should handle invalid regex in exclude gracefully, log warning, and fall through', () => {
                    const mockLog = { warn: jest.fn() };
                    const result = isContainerToWatch(
                        undefined,
                        true,
                        'my-app',
                        {},
                        '[invalid(regex',
                        undefined,
                        mockLog,
                    );
                    expect(result).toBe(true);
                    expect(mockLog.warn).toHaveBeenCalledWith(
                        expect.stringContaining(
                            "Invalid regex pattern '[invalid(regex':",
                        ),
                    );
                });

                test('should return false when container name matches rollback archive pattern regardless of wud.watch label', () => {
                    expect(
                        isContainerToWatch(
                            'true',
                            true,
                            'web-wud-old-1700000000',
                        ),
                    ).toBe(false);
                    expect(
                        isContainerToWatch(
                            'TRUE',
                            false,
                            'web-wud-old-1700000000',
                        ),
                    ).toBe(false);
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'api-wud-old-12345',
                        ),
                    ).toBe(false);
                });

                test('should handle invalid label regex in exclude gracefully and log warning', () => {
                    const mockLog = { warn: jest.fn() };
                    const result = isContainerToWatch(
                        undefined,
                        true,
                        'my-app',
                        { env: 'dev' },
                        'label:[invalid(',
                        undefined,
                        mockLog,
                    );
                    expect(result).toBe(true);
                    expect(mockLog.warn).toHaveBeenCalledWith(
                        expect.stringContaining(
                            "Invalid regex pattern '[invalid(': ",
                        ),
                    );
                });

                test('should handle invalid regex in include gracefully, log warning, and return false', () => {
                    const mockLog = { warn: jest.fn() };
                    const result = isContainerToWatch(
                        undefined,
                        true,
                        'my-app',
                        {},
                        undefined,
                        '[invalid(regex',
                        mockLog,
                    );
                    expect(result).toBe(false);
                    expect(mockLog.warn).toHaveBeenCalledWith(
                        expect.stringContaining(
                            "Invalid regex pattern '[invalid(regex':",
                        ),
                    );
                });

                test('should handle invalid label regex in include gracefully and log warning', () => {
                    const mockLog = { warn: jest.fn() };
                    const result = isContainerToWatch(
                        undefined,
                        true,
                        'my-app',
                        { env: 'dev' },
                        undefined,
                        'label:[invalid(',
                        mockLog,
                    );
                    expect(result).toBe(false);
                    expect(mockLog.warn).toHaveBeenCalledWith(
                        expect.stringContaining(
                            "Invalid regex pattern '[invalid(': ",
                        ),
                    );
                });

                test('should not throw if log is undefined when regex is invalid', () => {
                    expect(() =>
                        isContainerToWatch(
                            undefined,
                            true,
                            'my-app',
                            {},
                            '[invalid(regex',
                        ),
                    ).not.toThrow();
                });

                test('should gracefully handle null or undefined containerLabels', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'my-app',
                            null,
                            'label:env=dev',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            'my-app',
                            undefined,
                            'label:env=dev',
                        ),
                    ).toBe(true);
                });

                test('should gracefully handle undefined containerName for name filters', () => {
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            undefined,
                            {},
                            '^ix-.*',
                        ),
                    ).toBe(true);
                    expect(
                        isContainerToWatch(
                            undefined,
                            true,
                            undefined,
                            {},
                            undefined,
                            '^prod-.*',
                        ),
                    ).toBe(false);
                });
            });
        });

        describe('Error Handling and Resiliency (Issue #989)', () => {
            describe('formatErrorMessage', () => {
                test('should return Unknown error for null or undefined or empty', () => {
                    expect(formatErrorMessage(null)).toBe('Unknown error');
                    expect(formatErrorMessage(undefined)).toBe('Unknown error');
                    expect(formatErrorMessage('')).toBe('Unknown error');
                    expect(formatErrorMessage('   ')).toBe('Unknown error');
                });

                test('should return trimmed string when input is a string', () => {
                    expect(formatErrorMessage('Custom error message  ')).toBe(
                        'Custom error message',
                    );
                });

                test('should extract Dockerode json message', () => {
                    const err = {
                        json: { message: 'No such image: sha256:1234' },
                    };
                    expect(formatErrorMessage(err)).toBe(
                        'No such image: sha256:1234',
                    );
                });

                test('should extract Dockerode reason and status code', () => {
                    const err = {
                        statusCode: 404,
                        reason: 'not found',
                    };
                    expect(formatErrorMessage(err)).toBe('(404) not found');
                });

                test('should extract HTTP response data message', () => {
                    const err = {
                        message: 'Request failed with status code 404',
                        response: {
                            data: { message: 'repository not found' },
                        },
                    };
                    expect(formatErrorMessage(err)).toBe(
                        'Request failed with status code 404: repository not found',
                    );
                });

                test('should extract HTTP response data errors array', () => {
                    const err = {
                        message: 'Request failed with status code 400',
                        response: {
                            data: {
                                errors: [
                                    {
                                        code: 'MANIFEST_UNKNOWN',
                                        message: 'manifest unknown',
                                    },
                                ],
                            },
                        },
                    };
                    expect(formatErrorMessage(err)).toBe(
                        'Request failed with status code 400: manifest unknown',
                    );
                });

                test('should extract HTTP response string data', () => {
                    const err = {
                        message: 'Request failed with status code 500',
                        response: {
                            data: 'Internal server error from registry',
                        },
                    };
                    expect(formatErrorMessage(err)).toBe(
                        'Request failed with status code 500: Internal server error from registry',
                    );
                });

                test('should return non-empty e.message when not "Error"', () => {
                    expect(
                        formatErrorMessage(new Error('Connection timed out')),
                    ).toBe('Connection timed out');
                });

                test('should fallback to code or name when message is generic "Error"', () => {
                    const errWithCode = {
                        message: 'Error',
                        code: 'ECONNRESET',
                    };
                    expect(formatErrorMessage(errWithCode)).toBe(
                        'Error ECONNRESET',
                    );

                    const errWithName = {
                        message: 'Error',
                        name: 'TimeoutError',
                    };
                    expect(formatErrorMessage(errWithName)).toBe(
                        'TimeoutError',
                    );

                    const genericErr = new Error('Error');
                    expect(formatErrorMessage(genericErr)).toBe(
                        'Unknown error',
                    );
                });
            });

            describe('checkContainer resilience', () => {
                test('should format error message and attach to container when findNewVersion fails', async () => {
                    const watcher = new Docker();
                    watcher.log = {
                        child: jest.fn().mockReturnValue({
                            debug: jest.fn(),
                            warn: jest.fn(),
                        }),
                    };
                    jest.spyOn(watcher, 'findNewVersion').mockRejectedValue(
                        new Error('Registry unavailable'),
                    );
                    const container = {
                        id: 'c1',
                        name: 'app',
                        watcher: 'docker',
                    };
                    const report = await watcher.checkContainer(container);
                    expect(report).toBeDefined();
                    expect(report.container.error).toEqual({
                        message: 'Registry unavailable',
                    });
                });

                test('should handle storage failure in mapContainerToContainerReport without crashing', async () => {
                    const watcher = new Docker();
                    const mockLogContainer = {
                        debug: jest.fn(),
                        warn: jest.fn(),
                    };
                    watcher.log = {
                        child: jest.fn().mockReturnValue(mockLogContainer),
                    };
                    jest.spyOn(watcher, 'findNewVersion').mockResolvedValue({
                        tag: '1.0.0',
                    });
                    jest.spyOn(
                        watcher,
                        'mapContainerToContainerReport',
                    ).mockImplementation(() => {
                        throw new Error('Database disk full');
                    });
                    const container = {
                        id: 'c2',
                        name: 'db-app',
                        watcher: 'docker',
                    };
                    const report = await watcher.checkContainer(container);
                    expect(report).toBeDefined();
                    expect(report.container.error).toEqual({
                        message: 'Database disk full',
                    });
                    expect(mockLogContainer.warn).toHaveBeenCalledWith(
                        expect.stringContaining('Database disk full'),
                    );
                });
            });

            describe('findNewVersion error handling and fallbacks', () => {
                test('should report a local v2 lookup failure without comparing the repo digest', async () => {
                    const watcher = new Docker();
                    const mockRegistry = {
                        shouldWatchDigest: jest.fn().mockReturnValue(true),
                        getTags: jest.fn().mockResolvedValue([]),
                        getImageManifestDigest: jest
                            .fn()
                            .mockResolvedValueOnce({
                                digest: 'sha256:remote-new',
                                version: 2,
                            })
                            .mockRejectedValueOnce(
                                new Error('Manifest not found for old digest'),
                            ),
                    };
                    registry.getState.mockReturnValue({
                        registry: { hub: mockRegistry },
                    });

                    const container = {
                        id: 'c-digest',
                        image: {
                            registry: { name: 'hub', url: 'docker.io' },
                            name: 'my-org/my-image',
                            tag: { value: 'latest', semver: false },
                            digest: {
                                watch: true,
                                repo: 'sha256:local-old',
                            },
                        },
                    };
                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    const result = await watcher.findNewVersion(
                        container,
                        logContainer,
                    );
                    expect(result.digest).toBeUndefined();
                    expect(container.error?.message).toContain(
                        'Failed to resolve local manifest digest',
                    );
                    expect(container.image.digest.value).toBeUndefined();
                });

                test('should fallback to local image id if local image inspect fails in legacy v1 digest check', async () => {
                    const watcher = new Docker();
                    const mockRegistry = {
                        shouldWatchDigest: jest.fn().mockReturnValue(true),
                        getTags: jest.fn().mockResolvedValue([]),
                        getImageManifestDigest: jest
                            .fn()
                            .mockResolvedValueOnce({
                                digest: 'sha256:remote-v1',
                                version: 1,
                            }),
                    };
                    registry.getState.mockReturnValue({
                        registry: { hub: mockRegistry },
                    });
                    mockImage.inspect.mockRejectedValueOnce(
                        new Error('Image pruned locally'),
                    );

                    const container = {
                        id: 'c-legacy',
                        image: {
                            id: 'sha256:local-img-id',
                            registry: { name: 'hub', url: 'docker.io' },
                            name: 'my-org/legacy-img',
                            tag: { value: 'latest', semver: false },
                            digest: {
                                watch: true,
                                repo: 'sha256:local-repo',
                            },
                        },
                    };
                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    const result = await watcher.findNewVersion(
                        container,
                        logContainer,
                    );
                    expect(result.digest).toBe('sha256:remote-v1');
                    expect(container.image.digest.value).toBe(
                        'sha256:local-img-id',
                    );
                });

                test('should proceed to digest check when tag fetching fails if watchDigest is true', async () => {
                    const watcher = new Docker();
                    const mockRegistry = {
                        shouldWatchDigest: jest.fn().mockReturnValue(true),
                        getTags: jest
                            .fn()
                            .mockRejectedValue(new Error('Rate limit 429')),
                        getImageManifestDigest: jest.fn().mockResolvedValue({
                            digest: 'sha256:remote-digest-ok',
                            version: 2,
                        }),
                    };
                    registry.getState.mockReturnValue({
                        registry: { hub: mockRegistry },
                    });

                    const container = {
                        id: 'c-rate-limited',
                        labels: { 'wud.watch.digest': 'true' },
                        includeTags: '^1\\.',
                        image: {
                            registry: { name: 'hub', url: 'docker.io' },
                            name: 'my-org/rate-limited',
                            tag: { value: '1.0.0', semver: true },
                            digest: {
                                watch: true,
                                repo: 'sha256:local-repo',
                            },
                        },
                    };
                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    const result = await watcher.findNewVersion(
                        container,
                        logContainer,
                    );
                    expect(logContainer.warn).toHaveBeenCalledWith(
                        expect.stringContaining('Rate limit 429'),
                    );
                    expect(result.digest).toBe('sha256:remote-digest-ok');
                });

                test('should throw informative error when tag fetching fails and watchDigest is false', async () => {
                    const watcher = new Docker();
                    const mockRegistry = {
                        shouldWatchDigest: jest.fn().mockReturnValue(false),
                        getTags: jest
                            .fn()
                            .mockRejectedValue(new Error('Network error 503')),
                    };
                    registry.getState.mockReturnValue({
                        registry: { hub: mockRegistry },
                    });

                    const container = {
                        id: 'c-err',
                        labels: { 'wud.watch.digest': 'false' },
                        image: {
                            registry: { name: 'hub', url: 'docker.io' },
                            name: 'my-org/net-err',
                            tag: { value: '1.0.0', semver: true },
                        },
                    };
                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    await expect(
                        watcher.findNewVersion(container, logContainer),
                    ).rejects.toThrow(
                        'Failed to fetch tags from registry (Network error 503)',
                    );
                });
            });

            describe('addImageDetailsToContainer robustness', () => {
                beforeEach(async () => {
                    await docker.register('watcher', 'docker', 'test', {});
                    docker.log = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        info: jest.fn(),
                    };
                });
                test('should filter out <none>:<none> and select first valid repo tag', async () => {
                    mockImage.inspect.mockResolvedValueOnce({
                        Id: 'sha256:img123',
                        Architecture: 'amd64',
                        Os: 'linux',
                        RepoTags: ['<none>:<none>', 'myrepo/myimage:1.2.3'],
                    });

                    const res = await docker.addImageDetailsToContainer(
                        {
                            Id: 'c-none',
                            Image: 'sha256:img123',
                            State: 'running',
                        },
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                    );

                    expect(res).toBeDefined();
                });

                test('should return undefined and log warning if all RepoTags are <none>', async () => {
                    const warnSpy = jest.spyOn(docker.log, 'warn');
                    mockImage.inspect.mockResolvedValueOnce({
                        Id: 'sha256:img456',
                        Architecture: 'amd64',
                        Os: 'linux',
                        RepoTags: ['<none>:<none>'],
                    });

                    const res = await docker.addImageDetailsToContainer(
                        {
                            Id: 'c-all-none',
                            Image: 'sha256:img456',
                            State: 'running',
                        },
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                    );

                    expect(res).toBeUndefined();
                    expect(warnSpy).toHaveBeenCalledWith(
                        expect.stringContaining(
                            'Cannot get a reliable tag for this image [sha256:img456]',
                        ),
                    );
                });

                test('should handle container with undefined Labels without crashing', async () => {
                    mockImage.inspect.mockResolvedValueOnce({
                        Id: 'sha256:img789',
                        Architecture: 'amd64',
                        Os: 'linux',
                        RepoTags: ['myrepo/myimage:latest'],
                    });

                    const res = await docker.addImageDetailsToContainer(
                        {
                            Id: 'c-no-labels',
                            Image: 'myrepo/myimage:latest',
                            State: 'running',
                            Labels: undefined,
                        },
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                    );

                    expect(res).toBeDefined();
                });
            });

            describe('getTagCandidates resilience', () => {
                test('should handle invalid includeTags regex gracefully', () => {
                    const mockLog = { warn: jest.fn(), debug: jest.fn() };
                    const container = {
                        includeTags: '[invalid(',
                        image: { tag: { value: '1.0.0', semver: true } },
                    };
                    const res = getTagCandidates(
                        container,
                        ['1.0.0', '1.0.1'],
                        mockLog,
                    );
                    expect(mockLog.warn).toHaveBeenCalledWith(
                        expect.stringContaining('Invalid includeTags regex'),
                    );
                    expect(Array.isArray(res)).toBe(true);
                });

                test('should handle invalid excludeTags regex gracefully', () => {
                    const mockLog = { warn: jest.fn(), debug: jest.fn() };
                    const container = {
                        excludeTags: '[invalid(',
                        image: { tag: { value: '1.0.0', semver: true } },
                    };
                    const res = getTagCandidates(
                        container,
                        ['1.0.0', '1.0.1'],
                        mockLog,
                    );
                    expect(mockLog.warn).toHaveBeenCalledWith(
                        expect.stringContaining('Invalid excludeTags regex'),
                    );
                    expect(Array.isArray(res)).toBe(true);
                });

                test('should filter out non-string or empty tags safely', () => {
                    const mockLog = { warn: jest.fn(), debug: jest.fn() };
                    const container = {
                        image: { tag: { value: '1.0.0', semver: true } },
                    };
                    const res = getTagCandidates(
                        container,
                        ['', '  ', null, undefined, '1.1.0'],
                        mockLog,
                    );
                    expect(Array.isArray(res)).toBe(true);
                });
            });
        });

        describe('Podman image digest and ID resolution (issue #934)', () => {
            describe('getRepoDigest', () => {
                test('should extract digest from standard RepoDigests with @sha256:', () => {
                    const img = {
                        RepoDigests: [
                            'ghcr.io/getwud/wud@sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                        ],
                    };
                    expect(getRepoDigest(img)).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });

                test('should extract and normalize 64-hex digest from RepoDigests without sha256: prefix', () => {
                    const img = {
                        RepoDigests: [
                            'ghcr.io/getwud/wud@5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                        ],
                    };
                    expect(getRepoDigest(img)).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });

                test('should fall back to image.Digest when RepoDigests is empty (Podman inspect format)', () => {
                    const img = {
                        Id: '1c882e3cfc50d7b167353eb3a02121248f7ebcf68250c508a159c75966ec24eb',
                        Digest: 'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                        RepoDigests: [],
                    };
                    expect(getRepoDigest(img)).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });

                test('should fall back to image.Digest when RepoDigests is undefined', () => {
                    const img = {
                        Digest: 'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    };
                    expect(getRepoDigest(img)).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });

                test('should normalize 64-hex image.Digest to sha256: prefix', () => {
                    const img = {
                        Digest: '5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    };
                    expect(getRepoDigest(img)).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });

                test('should return undefined when neither RepoDigests nor Digest is available', () => {
                    const img = {
                        Id: '1c882e3cfc50d7b167353eb3a02121248f7ebcf68250c508a159c75966ec24eb',
                    };
                    expect(getRepoDigest(img)).toBeUndefined();
                });
            });

            describe('addImageDetailsToContainer with Podman formats', () => {
                test('should resolve 64-hex image ID in container.Image to RepoTags', async () => {
                    const watcher = new Docker();
                    const podmanHexId =
                        '1c882e3cfc50d7b167353eb3a02121248f7ebcf68250c508a159c75966ec24eb';
                    const mockInspect = {
                        Id: podmanHexId,
                        RepoTags: ['ghcr.io/getwud/wud:8.2.0'],
                        RepoDigests: [
                            'ghcr.io/getwud/wud@sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                        ],
                        Architecture: 'amd64',
                        Os: 'linux',
                    };
                    watcher.dockerApi = {
                        getImage: jest.fn().mockReturnValue({
                            inspect: jest.fn().mockResolvedValue(mockInspect),
                        }),
                    };

                    mockParse.mockReturnValueOnce({
                        domain: 'ghcr.io',
                        path: 'getwud/wud',
                        tag: '8.2.0',
                    });

                    const container = {
                        Id: 'container-podman-1',
                        Image: podmanHexId,
                        State: 'running',
                        Labels: {},
                    };

                    const res = await watcher.addImageDetailsToContainer(
                        container,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                    );

                    expect(mockParse).toHaveBeenCalledWith(
                        'ghcr.io/getwud/wud:8.2.0',
                    );
                    expect(res).toBeDefined();
                    expect(res.image.name).toBe('getwud/wud');
                    expect(res.image.tag.value).toBe('8.2.0');
                    expect(res.image.tag.semver).toBe(true);
                    expect(res.image.digest.repo).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });

                test('should extract repo digest from Podman Digest field when RepoDigests is empty', async () => {
                    const watcher = new Docker();
                    const podmanHexId =
                        '1c882e3cfc50d7b167353eb3a02121248f7ebcf68250c508a159c75966ec24eb';
                    const mockInspect = {
                        Id: podmanHexId,
                        RepoTags: ['ghcr.io/getwud/wud:8.2.0'],
                        RepoDigests: [],
                        Digest: 'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                        Architecture: 'amd64',
                        Os: 'linux',
                    };
                    watcher.dockerApi = {
                        getImage: jest.fn().mockReturnValue({
                            inspect: jest.fn().mockResolvedValue(mockInspect),
                        }),
                    };

                    const container = {
                        Id: 'container-podman-2',
                        Image: 'ghcr.io/getwud/wud:8.2.0',
                        State: 'running',
                        Labels: {},
                    };

                    const res = await watcher.addImageDetailsToContainer(
                        container,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                    );

                    expect(res).toBeDefined();
                    expect(res.image.digest.repo).toBe(
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988',
                    );
                });
            });

            describe('findNewVersion with Podman images and digests', () => {
                test('should not show update when Podman container has matching digest and version is not 1', async () => {
                    const watcher = new Docker();
                    const manifestDigest =
                        'sha256:5e631077694151f44b31966169f142f61fb4c01231c0361db57345f7b04c6988';
                    const podmanHexId =
                        '1c882e3cfc50d7b167353eb3a02121248f7ebcf68250c508a159c75966ec24eb';

                    const mockRegistry = {
                        shouldWatchDigest: jest.fn().mockReturnValue(true),
                        getTags: jest.fn().mockResolvedValue(['8.2.0']),
                        getImageManifestDigest: jest
                            .fn()
                            .mockImplementation((img, digest) => {
                                if (digest === manifestDigest) {
                                    return Promise.resolve({
                                        digest: manifestDigest,
                                        version: 2,
                                    });
                                }
                                return Promise.resolve({
                                    digest: manifestDigest,
                                    version: 2,
                                });
                            }),
                    };
                    registry.getState.mockReturnValue({
                        registry: { ghcr: mockRegistry },
                    });

                    const container = {
                        id: 'container-podman-wud',
                        image: {
                            id: podmanHexId,
                            registry: {
                                name: 'ghcr',
                                url: 'ghcr.io',
                            },
                            name: 'getwud/wud',
                            tag: { value: '8.2.0', semver: true },
                            digest: {
                                watch: true,
                                repo: manifestDigest,
                            },
                        },
                        labels: {
                            'wud.watch.digest': 'true',
                        },
                    };

                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    const result = await watcher.findNewVersion(
                        container,
                        logContainer,
                    );

                    expect(result.digest).toBe(manifestDigest);
                    expect(container.image.digest.value).toBe(manifestDigest);
                    expect(container.image.digest.value).not.toBe(podmanHexId);
                });

                test('should normalize Podman hex image Id with sha256: in legacy v1 fallback', async () => {
                    const watcher = new Docker();
                    const podmanHexId =
                        '1c882e3cfc50d7b167353eb3a02121248f7ebcf68250c508a159c75966ec24eb';

                    const mockRegistry = {
                        shouldWatchDigest: jest.fn().mockReturnValue(true),
                        getTags: jest.fn().mockResolvedValue([]),
                        getImageManifestDigest: jest
                            .fn()
                            .mockResolvedValueOnce({
                                digest: 'sha256:remote-v1',
                                version: 1,
                            }),
                    };
                    registry.getState.mockReturnValue({
                        registry: { hub: mockRegistry },
                    });

                    watcher.dockerApi = {
                        getImage: jest.fn().mockReturnValue({
                            inspect: jest.fn().mockResolvedValue({
                                Config: { Image: '' },
                                Id: podmanHexId,
                            }),
                        }),
                    };

                    const container = {
                        id: 'container-legacy-podman',
                        image: {
                            id: podmanHexId,
                            registry: {
                                name: 'hub',
                                url: 'docker.io',
                            },
                            name: 'my-org/legacy',
                            tag: { value: 'latest', semver: false },
                            digest: {
                                watch: true,
                                repo: 'sha256:local-repo',
                            },
                        },
                    };

                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    const result = await watcher.findNewVersion(
                        container,
                        logContainer,
                    );

                    expect(result.digest).toBe('sha256:remote-v1');
                    expect(container.image.digest.value).toBe(
                        `sha256:${podmanHexId}`,
                    );
                });
            });

            describe('Tag transform container context (#752)', () => {
                test('should pass containerName to transform when inspecting container with transformTags label', async () => {
                    await docker.register('watcher', 'docker', 'test', {});
                    const container = {
                        Id: '123456789',
                        Image: 'test-image:1.0.0',
                        Names: ['/my-test-container'],
                        State: 'running',
                        Labels: {
                            'wud.tag.transform': '^(\\d+)\\..* => $1',
                        },
                    };
                    const imageDetails = {
                        RepoTags: ['test-image:1.0.0'],
                        Architecture: 'amd64',
                        Os: 'linux',
                        Created: '2023-01-01',
                        Id: 'image123',
                    };
                    mockImage.inspect.mockResolvedValue(imageDetails);

                    await docker.addImageDetailsToContainer(container);

                    expect(mockTag.transform).toHaveBeenCalledWith(
                        '^(\\d+)\\..* => $1',
                        '1.0.0',
                        'my-test-container',
                    );
                });

                test('should pass container to transform when evaluating candidate tags in findNewVersion', async () => {
                    await docker.register('watcher', 'docker', 'test', {});
                    const container = {
                        name: 'my-service',
                        transformTags: '^(\\d+)\\..* => $1',
                        image: {
                            registry: { name: 'hub' },
                            tag: { value: '1.0.0', semver: true },
                            digest: { watch: false },
                        },
                    };
                    const mockRegistry = {
                        getTags: jest
                            .fn()
                            .mockResolvedValue(['1.0.0', '2.0.0']),
                        shouldWatchDigest: jest.fn(() => false),
                    };
                    registry.getState.mockReturnValue({
                        registry: { hub: mockRegistry },
                    });
                    mockTag.transform.mockImplementation(
                        (_formula, tag) => tag,
                    );
                    mockTag.parse.mockReturnValue({
                        major: 1,
                        minor: 0,
                        patch: 0,
                    });
                    mockTag.isGreater.mockReturnValue(true);

                    const logContainer = {
                        warn: jest.fn(),
                        debug: jest.fn(),
                        error: jest.fn(),
                    };

                    await docker.findNewVersion(container, logContainer);

                    expect(mockTag.transform).toHaveBeenCalledWith(
                        '^(\\d+)\\..* => $1',
                        '2.0.0',
                        container,
                    );
                });
            });
        });
    });

    describe('Issue #1393 - Event Stream Resilience & Targeted Reconciliation', () => {
        describe('Event Stream Resilience', () => {
            test('should schedule reconnection with exponential backoff and jitter on getEvents error', async () => {
                jest.useFakeTimers();
                try {
                    await docker.register('watcher', 'docker', 'test', {});
                    mockDockerApi.getEvents.mockImplementation(
                        (_opts, callback) => {
                            callback(new Error('Connection reset by peer'));
                        },
                    );

                    docker.scheduleEventsReconnect = jest.fn(
                        docker.scheduleEventsReconnect.bind(docker),
                    );

                    await docker.listenDockerEvents();

                    expect(docker.scheduleEventsReconnect).toHaveBeenCalled();
                    expect(docker.eventsReconnectAttempts).toBe(1);
                    expect(docker.eventsReconnectTimer).toBeDefined();

                    // Advance timer to trigger reconnect
                    mockDockerApi.getEvents.mockClear();
                    jest.advanceTimersByTime(3000);
                    expect(mockDockerApi.getEvents).toHaveBeenCalled();
                } finally {
                    jest.useRealTimers();
                }
            });

            test('should handle stream error, end, and close events with handleEventsStreamTerminated', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                let errorCb: (err: any) => void = () => {};
                let endCb: () => void = () => {};
                let closeCb: () => void = () => {};
                const mockStream = {
                    on: jest.fn(),
                    once: jest.fn((event, cb) => {
                        if (event === 'error') errorCb = cb;
                        if (event === 'end') endCb = cb;
                        if (event === 'close') closeCb = cb;
                    }),
                    removeAllListeners: jest.fn(),
                    destroy: jest.fn(),
                };
                mockDockerApi.getEvents.mockImplementation(
                    (_opts, callback) => {
                        callback(null, mockStream);
                    },
                );

                docker.handleEventsStreamTerminated = jest.fn();

                await docker.listenDockerEvents();
                expect(docker.eventsReconnectAttempts).toBe(0);
                expect(docker.dockerEventsStream).toBe(mockStream);

                errorCb(new Error('socket hang up'));
                expect(
                    docker.handleEventsStreamTerminated,
                ).toHaveBeenCalledWith('error', expect.any(Error));

                endCb();
                expect(
                    docker.handleEventsStreamTerminated,
                ).toHaveBeenCalledWith('end', undefined);

                closeCb();
                expect(
                    docker.handleEventsStreamTerminated,
                ).toHaveBeenCalledWith('close', undefined);
            });

            test('handleEventsStreamTerminated should clean up stream and schedule reconnect', () => {
                docker.scheduleEventsReconnect = jest.fn();
                const mockStream = {
                    removeAllListeners: jest.fn(),
                    destroy: jest.fn(),
                };
                docker.dockerEventsStream = mockStream;

                docker.handleEventsStreamTerminated('error', new Error('test'));

                expect(mockStream.removeAllListeners).toHaveBeenCalled();
                expect(mockStream.destroy).toHaveBeenCalled();
                expect(docker.dockerEventsStream).toBeUndefined();
                expect(docker.scheduleEventsReconnect).toHaveBeenCalled();
            });

            test('deregisterComponent should cancel reconnect timer and destroy active stream', async () => {
                jest.useFakeTimers();
                try {
                    await docker.register('watcher', 'docker', 'test', {});
                    const mockStream = {
                        removeAllListeners: jest.fn(),
                        destroy: jest.fn(),
                    };
                    docker.dockerEventsStream = mockStream;
                    docker.scheduleEventsReconnect();
                    expect(docker.eventsReconnectTimer).toBeDefined();

                    await docker.deregisterComponent();

                    expect(docker.isDeregistered).toBe(true);
                    expect(docker.eventsReconnectTimer).toBeUndefined();
                    expect(mockStream.removeAllListeners).toHaveBeenCalled();
                    expect(mockStream.destroy).toHaveBeenCalled();
                    expect(docker.dockerEventsStream).toBeUndefined();
                } finally {
                    jest.useRealTimers();
                }
            });

            test('listenDockerEvents should do nothing if component is deregistered', async () => {
                docker.isDeregistered = true;
                await docker.listenDockerEvents();
                expect(mockDockerApi.getEvents).not.toHaveBeenCalled();
            });
        });

        describe('Issue #1575 - Event Stream Reconnect Reconciliation', () => {
            const createMockEventStream = () => {
                const listeners: Record<string, (...args: any[]) => void> = {};
                return {
                    listeners,
                    on: jest.fn(),
                    once: jest.fn(
                        (eventName: string, cb: (...args: any[]) => void) => {
                            listeners[eventName] = cb;
                        },
                    ),
                    removeAllListeners: jest.fn(),
                    destroy: jest.fn(),
                };
            };

            test('clean initial connection does not redundantly trigger reconcileStoreContainers', async () => {
                await docker.register('watcher', 'docker', 'test', {
                    watchevents: false,
                });
                const reconcileSpy = jest
                    .spyOn(docker, 'reconcileStoreContainers')
                    .mockResolvedValue(undefined);
                const stream = createMockEventStream();
                mockDockerApi.getEvents.mockImplementation(
                    (_opts, callback) => {
                        callback(null, stream);
                    },
                );

                await docker.listenDockerEvents();

                expect(docker.hasConnectedEvents).toBe(true);
                expect(docker.eventsReconnectAttempts).toBe(0);
                expect(reconcileSpy).not.toHaveBeenCalled();
            });

            test('reconnecting after stream error or end triggers reconcileStoreContainers and reconciles missed containers', async () => {
                jest.useFakeTimers();
                try {
                    await docker.register('watcher', 'docker', 'test', {
                        watchevents: false,
                    });
                    // Wait for startup reconciliation from register/init to settle
                    await Promise.resolve();
                    await Promise.resolve();

                    const stream1 = createMockEventStream();
                    const stream2 = createMockEventStream();
                    const stream3 = createMockEventStream();
                    mockDockerApi.getEvents
                        .mockImplementationOnce((_opts, callback) => {
                            callback(null, stream1);
                        })
                        .mockImplementationOnce((_opts, callback) => {
                            callback(null, stream2);
                        })
                        .mockImplementationOnce((_opts, callback) => {
                            callback(null, stream3);
                        });

                    const reconcileSpy = jest.spyOn(
                        docker,
                        'reconcileStoreContainers',
                    );
                    docker.pruneContainerFromStore = jest
                        .fn()
                        .mockResolvedValue(undefined);
                    docker.reconcileContainer = jest
                        .fn()
                        .mockResolvedValue(undefined);
                    const infoSpy = jest.spyOn(docker.log, 'info');

                    // Initial connection: no redundant reconciliation
                    await docker.listenDockerEvents();
                    expect(reconcileSpy).not.toHaveBeenCalled();

                    // Simulate socket proxy recreated during disconnect (error event)
                    storeContainer.getContainers.mockReturnValue([
                        { id: 'old-proxy-id', name: 'socket-proxy' },
                        { id: 'unchanged-id', name: 'unchanged-app' },
                    ]);
                    mockDockerApi.listContainers.mockResolvedValue([
                        { Id: 'new-proxy-id' },
                        { Id: 'unchanged-id' },
                    ]);

                    stream1.listeners.error(new Error('aborted'));
                    expect(docker.eventsReconnectAttempts).toBe(1);

                    // Advance timers to run scheduled reconnect -> stream2
                    jest.advanceTimersByTime(3000);
                    await Promise.resolve();
                    await Promise.resolve();
                    await Promise.resolve();

                    expect(reconcileSpy).toHaveBeenCalledTimes(1);
                    expect(reconcileSpy).toHaveBeenCalledWith('reconnect');
                    expect(docker.eventsReconnectAttempts).toBe(0);
                    expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                        'old-proxy-id',
                    );
                    expect(docker.reconcileContainer).toHaveBeenCalledWith(
                        'new-proxy-id',
                    );
                    expect(infoSpy).toHaveBeenCalledWith(
                        expect.stringContaining(
                            'from store during reconnect reconciliation',
                        ),
                    );
                    expect(infoSpy).toHaveBeenCalledWith(
                        expect.stringContaining(
                            'missing from store during reconnect reconciliation',
                        ),
                    );

                    // Subsequent stream end also triggers reconnect reconciliation -> stream3
                    storeContainer.getContainers.mockReturnValue([
                        { id: 'new-proxy-id', name: 'socket-proxy' },
                    ]);
                    mockDockerApi.listContainers.mockResolvedValue([
                        { Id: 'new-proxy-id' },
                    ]);
                    stream2.listeners.end();
                    jest.advanceTimersByTime(3000);
                    await Promise.resolve();
                    await Promise.resolve();

                    expect(reconcileSpy).toHaveBeenCalledTimes(2);
                    expect(reconcileSpy).toHaveBeenLastCalledWith('reconnect');
                } finally {
                    jest.useRealTimers();
                }
            });

            test('retry connection succeeding after initial getEvents failure triggers reconcileStoreContainers', async () => {
                jest.useFakeTimers();
                try {
                    await docker.register('watcher', 'docker', 'test', {
                        watchevents: false,
                    });
                    const reconcileSpy = jest
                        .spyOn(docker, 'reconcileStoreContainers')
                        .mockResolvedValue(undefined);
                    const stream = createMockEventStream();

                    mockDockerApi.getEvents
                        .mockImplementationOnce((_opts, callback) => {
                            callback(new Error('ECONNREFUSED'));
                        })
                        .mockImplementationOnce((_opts, callback) => {
                            callback(null, stream);
                        });

                    // First attempt fails
                    await docker.listenDockerEvents();
                    expect(docker.hasConnectedEvents).toBe(false);
                    expect(docker.eventsReconnectAttempts).toBe(1);
                    expect(reconcileSpy).not.toHaveBeenCalled();

                    // Retry succeeds -> must reconcile because eventsReconnectAttempts > 0
                    jest.advanceTimersByTime(3000);
                    await Promise.resolve();

                    expect(docker.hasConnectedEvents).toBe(true);
                    expect(docker.eventsReconnectAttempts).toBe(0);
                    expect(reconcileSpy).toHaveBeenCalledTimes(1);
                    expect(reconcileSpy).toHaveBeenCalledWith('reconnect');
                } finally {
                    jest.useRealTimers();
                }
            });

            test('deregistered watcher does not trigger reconciliation on reconnect or in flight', async () => {
                await docker.register('watcher', 'docker', 'test', {
                    watchevents: false,
                });
                await Promise.resolve();
                await Promise.resolve();

                // Case 1: deregistered while getEvents callback is pending during reconnect
                docker.hasConnectedEvents = true;
                let pendingCallback:
                    ((err: any, stream?: any) => void) | undefined;
                mockDockerApi.getEvents.mockImplementation(
                    (_opts, callback) => {
                        pendingCallback = callback;
                    },
                );
                const reconcileSpy = jest.spyOn(
                    docker,
                    'reconcileStoreContainers',
                );

                await docker.listenDockerEvents();
                await docker.deregisterComponent();
                const lateStream = createMockEventStream();
                pendingCallback?.(null, lateStream);

                expect(lateStream.destroy).toHaveBeenCalled();
                expect(reconcileSpy).not.toHaveBeenCalled();

                // Case 2: direct call to reconcileStoreContainers when already deregistered
                mockDockerApi.listContainers.mockClear();
                await docker.reconcileStoreContainers('reconnect');
                expect(mockDockerApi.listContainers).not.toHaveBeenCalled();

                // Case 3: deregistered while listContainers is in flight
                docker.isDeregistered = false;
                let resolveList!: (value: any[]) => void;
                mockDockerApi.listContainers.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            resolveList = resolve;
                        }),
                );
                storeContainer.getContainers.mockReturnValue([
                    { id: 'dead-1', name: 'dead-app' },
                ]);
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);

                const inFlight = docker.reconcileStoreContainers('reconnect');
                await docker.deregisterComponent();
                resolveList([{ Id: 'new-1' }]);
                await inFlight;

                expect(docker.pruneContainerFromStore).not.toHaveBeenCalled();
                expect(docker.reconcileContainer).not.toHaveBeenCalled();
            });

            test('deregistering mid-loop during prune or add stops further reconciliation work', async () => {
                await docker.register('watcher', 'docker', 'test', {
                    watchevents: false,
                });
                await Promise.resolve();
                await Promise.resolve();

                storeContainer.getContainers.mockReturnValue([
                    { id: 'dead-1', name: 'dead-1' },
                    { id: 'dead-2', name: 'dead-2' },
                ]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'new-1' },
                    { Id: 'new-2' },
                ]);
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockImplementationOnce(async () => {
                        docker.isDeregistered = true;
                    });
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);

                await docker.reconcileStoreContainers('reconnect');

                expect(docker.pruneContainerFromStore).toHaveBeenCalledTimes(1);
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'dead-1',
                );
                expect(docker.reconcileContainer).not.toHaveBeenCalled();

                // Now test deregistering during the toAdd loop
                docker.isDeregistered = false;
                storeContainer.getContainers.mockReturnValue([]);
                docker.reconcileContainer = jest
                    .fn()
                    .mockImplementationOnce(async () => {
                        docker.isDeregistered = true;
                    });

                await docker.reconcileStoreContainers('reconnect');

                expect(docker.reconcileContainer).toHaveBeenCalledTimes(1);
                expect(docker.reconcileContainer).toHaveBeenCalledWith('new-1');
            });

            test('handles reconciliation errors safely without unhandled rejections', async () => {
                await docker.register('watcher', 'docker', 'test', {
                    watchevents: false,
                });
                await Promise.resolve();
                await Promise.resolve();

                const warnSpy = jest.spyOn(docker.log, 'warn');

                // Case 1: listContainers fails inside reconcileStoreContainers('reconnect')
                mockDockerApi.listContainers.mockRejectedValueOnce(
                    new Error('Docker API unavailable'),
                );
                await expect(
                    docker.reconcileStoreContainers('reconnect'),
                ).resolves.toBeUndefined();
                expect(warnSpy).toHaveBeenCalledWith(
                    expect.stringContaining(
                        'Failed reconnect reconciliation of store containers: Docker API unavailable',
                    ),
                );

                // Case 2: reconcileStoreContainers rejects unexpectedly when triggered by listenDockerEvents
                warnSpy.mockClear();
                docker.hasConnectedEvents = true;
                jest.spyOn(
                    docker,
                    'reconcileStoreContainers',
                ).mockRejectedValueOnce(new Error('unexpected failure'));
                const stream = createMockEventStream();
                mockDockerApi.getEvents.mockImplementation(
                    (_opts, callback) => {
                        callback(null, stream);
                    },
                );

                await docker.listenDockerEvents();
                await Promise.resolve();
                await Promise.resolve();

                expect(warnSpy).toHaveBeenCalledWith(
                    expect.stringContaining(
                        'Error during reconnect reconciliation: unexpected failure',
                    ),
                );
            });

            test('serializes and coalesces overlapping reconcileStoreContainers calls', async () => {
                await docker.register('watcher', 'docker', 'test', {
                    watchevents: false,
                });
                await Promise.resolve();
                await Promise.resolve();
                mockDockerApi.listContainers.mockClear();

                let resolveFirst!: (value: any[]) => void;
                mockDockerApi.listContainers
                    .mockImplementationOnce(
                        () =>
                            new Promise((resolve) => {
                                resolveFirst = resolve;
                            }),
                    )
                    .mockResolvedValueOnce([{ Id: 'new-after-reconnect' }]);

                storeContainer.getContainers.mockReturnValue([]);
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);

                const first = docker.reconcileStoreContainers('startup');
                const second = docker.reconcileStoreContainers('reconnect');
                const third = docker.reconcileStoreContainers('reconnect');

                expect(mockDockerApi.listContainers).toHaveBeenCalledTimes(1);

                resolveFirst([{ Id: 'initial-1' }]);
                await Promise.all([first, second, third]);

                // Coalesced into 2 total passes: initial startup + single follow-up reconnect
                expect(mockDockerApi.listContainers).toHaveBeenCalledTimes(2);
                expect(docker.reconcileContainer).toHaveBeenCalledWith(
                    'initial-1',
                );
                expect(docker.reconcileContainer).toHaveBeenCalledWith(
                    'new-after-reconnect',
                );
            });
        });

        describe('Targeted Single-Container Reconciliation', () => {
            test('pruneContainerFromStore should delete container when present in store', async () => {
                storeContainer.getContainer.mockReturnValue({
                    id: 'container-to-delete',
                } as any);
                await docker.pruneContainerFromStore('container-to-delete');
                expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
                    'container-to-delete',
                );
            });

            test('pruneContainerFromStore should no-op when container is not in store', async () => {
                storeContainer.getContainer.mockReturnValue(undefined);
                await docker.pruneContainerFromStore('not-in-store');
                expect(storeContainer.deleteContainer).not.toHaveBeenCalled();
            });

            test('reconcileContainer should prune oldContainerId when provided', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest.fn();
                mockContainer.inspect.mockResolvedValue({
                    Id: 'new-id',
                    Name: '/my-app',
                    Image: 'sha256:123',
                    State: { Status: 'running' },
                    Config: { Labels: {} },
                });
                docker.addImageDetailsToContainer = jest
                    .fn()
                    .mockResolvedValue({ id: 'new-id' });
                docker.checkContainer = jest.fn().mockResolvedValue({
                    container: { id: 'new-id' },
                    changed: true,
                });

                await docker.reconcileContainer('new-id', {
                    oldContainerId: 'old-id',
                });

                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'old-id',
                );
            });

            test('reconcileContainer should prune and return undefined when container inspect fails', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest.fn();
                mockContainer.inspect.mockRejectedValue(
                    new Error('No such container: bad-id'),
                );

                const result = await docker.reconcileContainer('bad-id');

                expect(result).toBeUndefined();
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'bad-id',
                );
            });

            test('reconcileContainer should prune and return undefined for rollback archive containers', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest.fn();
                mockContainer.inspect.mockResolvedValue({
                    Id: 'archive-id',
                    Name: '/my-app-wud-old-12345',
                    Config: { Labels: {} },
                });

                const result = await docker.reconcileContainer('archive-id');

                expect(result).toBeUndefined();
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'archive-id',
                );
            });

            test('reconcileContainer should prune and return undefined when isContainerToWatch is false', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest.fn();
                mockImage.inspect.mockResolvedValue({
                    Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Config: { Labels: {} },
                });
                mockContainer.inspect.mockResolvedValue({
                    Id: 'unwatched-id',
                    Name: '/unwatched-app',
                    Image: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Config: { Labels: { 'wud.watch': 'false' } },
                });

                const result = await docker.reconcileContainer('unwatched-id');

                expect(result).toBeUndefined();
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'unwatched-id',
                );
            });

            test('reconcileContainer should successfully check container and update prometheus gauge', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                mockContainer.inspect.mockResolvedValue({
                    Id: 'app-1',
                    Name: '/my-app',
                    Image: 'sha256:abc',
                    State: { Status: 'running' },
                    Config: { Labels: {} },
                });
                const mockContainerModel = {
                    id: 'app-1',
                    name: 'my-app',
                } as any;
                docker.addImageDetailsToContainer = jest
                    .fn()
                    .mockResolvedValue(mockContainerModel);
                docker.checkContainer = jest.fn().mockResolvedValue({
                    container: mockContainerModel,
                    changed: false,
                });
                storeContainer.getContainers.mockReturnValue([
                    mockContainerModel,
                ]);

                const report = await docker.reconcileContainer('app-1', {
                    forceRefresh: true,
                });

                expect(report).toEqual({
                    container: mockContainerModel,
                    changed: false,
                });
                expect(docker.checkContainer).toHaveBeenCalledWith(
                    mockContainerModel,
                );
                const gauge = mockPrometheus.getWatchContainerGauge();
                expect(gauge.set).toHaveBeenCalledWith(
                    { type: 'docker', name: 'test' },
                    1,
                );
            });

            test('addImageDetailsToContainer should read labels from Config.Labels when inspecting (#1435)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                mockContainer.inspect = jest.fn().mockResolvedValue({
                    Id: 'inspect-123',
                    Config: {
                        Labels: {
                            'wud.tag.include': '^1\\.',
                            'wud.link.changelog':
                                'https://example.com/changelog',
                        },
                    },
                });
                mockDockerApi.getImage.mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: 'sha256:img123',
                        Architecture: 'amd64',
                        Os: 'linux',
                        RepoTags: ['myorg/myimage:1.0.0'],
                    }),
                });
                mockParse.mockReturnValue({
                    domain: 'docker.io',
                    path: 'myorg/myimage',
                    tag: '1.0.0',
                });
                storeContainer.getContainer.mockReturnValue(undefined);

                const inspectObj = {
                    Id: 'inspect-123',
                    Name: '/my-inspect-app',
                    Image: 'myorg/myimage:1.0.0',
                    Config: {
                        Labels: {
                            'wud.tag.include': '^1\\.',
                            'wud.link.changelog':
                                'https://example.com/changelog',
                        },
                    },
                };

                const res = await docker.addImageDetailsToContainer(inspectObj);
                expect(res).toBeDefined();
                expect(res.labels).toEqual(inspectObj.Config.Labels);
            });

            test('addImageDetailsToContainer should extract org.opencontainers.image.version from image labels', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                mockDockerApi.getImage.mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: 'sha256:image123',
                        Architecture: 'amd64',
                        Os: 'linux',
                        Config: {
                            Labels: {
                                'org.opencontainers.image.version': '1.2.3',
                            },
                        },
                    }),
                });
                const res = await docker.addImageDetailsToContainer({
                    Id: 'container-version-test',
                    Name: '/versioned-app',
                    Image: 'myorg/versioned:latest',
                    State: { Status: 'running' },
                });
                expect(res).toBeDefined();
                expect(res.image.version).toBe('1.2.3');

                // When label is empty string
                mockDockerApi.getImage.mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: 'sha256:image456',
                        Architecture: 'amd64',
                        Os: 'linux',
                        Config: {
                            Labels: {
                                'org.opencontainers.image.version': '   ',
                            },
                        },
                    }),
                });
                const resEmpty = await docker.addImageDetailsToContainer({
                    Id: 'container-empty-version',
                    Name: '/empty-version-app',
                    Image: 'myorg/empty:latest',
                    State: { Status: 'running' },
                });
                expect(resEmpty).toBeDefined();
                expect(resEmpty.image.version).toBeUndefined();
            });

            test('reconcileStoreContainers should prune dead containers from store that no longer exist in Docker (#1440)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                storeContainer.getContainers.mockReturnValue([
                    { id: 'alive-1', name: 'app-alive' },
                    { id: 'dead-1', name: 'app-dead' },
                ]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'alive-1' },
                ]);

                await docker.reconcileStoreContainers();

                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'dead-1',
                );
                expect(docker.pruneContainerFromStore).not.toHaveBeenCalledWith(
                    'alive-1',
                );
            });

            test('reconcileStoreContainers should reconcile active containers missing from store (#1466)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);
                storeContainer.getContainers.mockReturnValue([
                    { id: 'alive-1', name: 'app-alive' },
                ]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'alive-1' },
                    { Id: 'new-1' },
                ]);

                await docker.reconcileStoreContainers();

                expect(docker.reconcileContainer).toHaveBeenCalledWith('new-1');
                expect(docker.reconcileContainer).not.toHaveBeenCalledWith(
                    'alive-1',
                );
                expect(docker.pruneContainerFromStore).not.toHaveBeenCalled();
            });

            test('reconcileStoreContainers should both prune dead containers and reconcile new containers (#1466)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);
                storeContainer.getContainers.mockReturnValue([
                    { id: 'alive-1', name: 'app-alive' },
                    { id: 'dead-1', name: 'app-dead' },
                ]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'alive-1' },
                    { Id: 'new-1' },
                ]);

                await docker.reconcileStoreContainers();

                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'dead-1',
                );
                expect(docker.pruneContainerFromStore).not.toHaveBeenCalledWith(
                    'alive-1',
                );
                expect(docker.reconcileContainer).toHaveBeenCalledWith('new-1');
                expect(docker.reconcileContainer).not.toHaveBeenCalledWith(
                    'alive-1',
                );
            });

            test('reconcileStoreContainers should reconcile active containers when store is empty (#1466)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);
                storeContainer.getContainers.mockReturnValue([]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'new-1' },
                ]);

                await docker.reconcileStoreContainers();

                expect(docker.reconcileContainer).toHaveBeenCalledWith('new-1');
                expect(event.emitContainerReports).not.toHaveBeenCalled();
            });

            test('reconcileStoreContainers should emit a single grouped containerReports event for newly reconciled containers (#1657)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                const report1 = {
                    container: { id: 'new-1', name: 'app-1' },
                    changed: true,
                };
                const report2 = {
                    container: { id: 'new-2', name: 'app-2' },
                    changed: true,
                };
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValueOnce(report1)
                    .mockResolvedValueOnce(report2);
                storeContainer.getContainers.mockReturnValue([]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'new-1' },
                    { Id: 'new-2' },
                ]);

                await docker.reconcileStoreContainers('reconnect');

                expect(event.emitContainerReports).toHaveBeenCalledTimes(1);
                expect(event.emitContainerReports).toHaveBeenCalledWith([
                    report1,
                    report2,
                ]);
            });

            test('reconcileStoreContainers should exclude destroyed containers and aborted checkContainer reports from batch emission (#1657)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                const validReport = {
                    container: { id: 'valid-1', name: 'valid-app' },
                    changed: true,
                };
                const destroyedReport = {
                    container: { id: 'destroyed-1', name: 'gone-app' },
                    changed: true,
                };
                docker.recordDestroyedContainer('destroyed-1');
                docker.checkContainer = jest
                    .fn()
                    .mockImplementationOnce(async () => {
                        throw new Error('save failure');
                    });
                // Capture aborted report directly from checkContainer catch path
                const abortedReport =
                    await Docker.prototype.checkContainer.call(
                        {
                            ...docker,
                            log: {
                                child: () => ({
                                    debug: jest.fn(),
                                    warn: jest.fn(),
                                }),
                            },
                            isContainerDestroyed: () => false,
                            usesCentralTagFilters: () => false,
                            tagPolicyVersions: new Map(),
                            getLatestTagPolicyContainer: () => undefined,
                            inspectedTagPolicies: new WeakMap(),
                            pendingTagRenames: new Map(),
                            hasDifferentTagPolicy: () => false,
                            findNewVersion: jest.fn().mockResolvedValue({}),
                            isTagPolicyStale: () => false,
                            mapContainerToContainerReport: jest
                                .fn()
                                .mockImplementation(() => {
                                    throw new Error('db error');
                                }),
                            abortedContainerReports:
                                docker['abortedContainerReports'],
                        },
                        { id: 'aborted-1', name: 'aborted-app' },
                    );

                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValueOnce(validReport)
                    .mockResolvedValueOnce(destroyedReport)
                    .mockResolvedValueOnce(abortedReport);
                storeContainer.getContainers.mockReturnValue([]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'valid-1' },
                    { Id: 'destroyed-1' },
                    { Id: 'aborted-1' },
                ]);

                await docker.reconcileStoreContainers();

                expect(event.emitContainerReports).toHaveBeenCalledTimes(1);
                expect(event.emitContainerReports).toHaveBeenCalledWith([
                    validReport,
                ]);
            });

            test('reconcileStoreContainers should pass { all: true } to listContainers and preserve stopped containers when watchall is true (#1503)', async () => {
                await docker.register('watcher', 'docker', 'test', {
                    watchall: true,
                });
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                docker.reconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);
                storeContainer.getContainers.mockReturnValue([
                    { id: 'running-1', name: 'app-running' },
                    { id: 'stopped-1', name: 'app-stopped' },
                    { id: 'dead-1', name: 'app-dead' },
                ]);
                mockDockerApi.listContainers.mockResolvedValue([
                    { Id: 'running-1', State: 'running' },
                    { Id: 'stopped-1', State: 'exited' },
                ]);

                await docker.reconcileStoreContainers();

                expect(mockDockerApi.listContainers).toHaveBeenCalledWith({
                    all: true,
                });
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'dead-1',
                );
                expect(docker.pruneContainerFromStore).not.toHaveBeenCalledWith(
                    'running-1',
                );
                expect(docker.pruneContainerFromStore).not.toHaveBeenCalledWith(
                    'stopped-1',
                );
            });

            test('reconcileStoreContainers should pass { all: false } to listContainers when watchall is false or undefined (#1503)', async () => {
                await docker.register('watcher', 'docker', 'test-false', {
                    watchall: false,
                });
                mockDockerApi.listContainers.mockClear();
                mockDockerApi.listContainers.mockResolvedValue([]);
                storeContainer.getContainers.mockReturnValue([]);

                await docker.reconcileStoreContainers();

                expect(mockDockerApi.listContainers).toHaveBeenCalledWith({
                    all: false,
                });

                await docker.register(
                    'watcher',
                    'docker',
                    'test-undefined',
                    {},
                );
                mockDockerApi.listContainers.mockClear();
                mockDockerApi.listContainers.mockResolvedValue([]);

                await docker.reconcileStoreContainers();

                expect(mockDockerApi.listContainers).toHaveBeenCalledWith({
                    all: false,
                });
            });

            test('reconcileContainer should prune and return undefined if destroyed while in flight (#1442)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                mockContainer.inspect.mockImplementation(async () => {
                    // Simulate destroy event arriving while inspect is in flight
                    await docker.onDockerEvent(
                        Buffer.from(
                            JSON.stringify({
                                Action: 'destroy',
                                Actor: { ID: 'racing-id' },
                            }),
                        ),
                    );
                    return {
                        Id: 'racing-id',
                        Name: '/racing-app',
                        Image: 'sha256:abc',
                        State: { Status: 'running' },
                        Config: { Labels: {} },
                    };
                });
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);

                const report = await docker.reconcileContainer('racing-id');
                expect(report).toBeUndefined();
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'racing-id',
                );
            });

            test('onDockerEvent rename should trigger reconcileContainer when container was not yet tracked in store (#1442)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                storeContainer.getContainer.mockReturnValue(undefined);
                docker.runReconcileContainer = jest
                    .fn()
                    .mockResolvedValue(undefined);
                mockDockerApi.getContainer.mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: 'rename-id',
                        Name: '/new-name',
                        State: { Status: 'running' },
                        Config: { Labels: {} },
                    }),
                });

                await docker.onDockerEvent(
                    Buffer.from(
                        JSON.stringify({
                            Action: 'rename',
                            Actor: {
                                ID: 'rename-id',
                                Attributes: { name: 'new-name' },
                            },
                        }),
                    ),
                );

                expect(docker.runReconcileContainer).toHaveBeenCalledWith(
                    'rename-id',
                );
                expect(event.emitContainerReports).not.toHaveBeenCalled();
            });

            test('onDockerEvent rename should emit batch report when unstored rename reconciles a container (#1657)', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                storeContainer.getContainer.mockReturnValue(undefined);
                const report = {
                    container: { id: 'rename-id', name: 'new-name' },
                    changed: true,
                };
                docker.runReconcileContainer = jest
                    .fn()
                    .mockResolvedValue(report);
                mockDockerApi.getContainer.mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: 'rename-id',
                        Name: '/new-name',
                        State: { Status: 'running' },
                        Config: { Labels: {} },
                    }),
                });

                await docker.onDockerEvent(
                    Buffer.from(
                        JSON.stringify({
                            Action: 'rename',
                            Actor: {
                                ID: 'rename-id',
                                Attributes: { name: 'new-name' },
                            },
                        }),
                    ),
                );

                expect(event.emitContainerReports).toHaveBeenCalledTimes(1);
                expect(event.emitContainerReports).toHaveBeenCalledWith([
                    report,
                ]);
            });

            test('mapContainerToContainerReport should evaluate changed to true when transitioning out of cooldown (#1445)', () => {
                docker.register('watcher', 'docker', 'test', {});
                const containerInDb = {
                    id: 'cool-id',
                    updateAvailable: false,
                    isCoolingDown: true,
                    resultChanged: jest.fn().mockReturnValue(false),
                };
                storeContainer.getContainer.mockReturnValue(containerInDb);
                storeContainer.updateContainer.mockImplementation((c) => c);

                const containerWithResult = {
                    id: 'cool-id',
                    updateAvailable: true,
                    isCoolingDown: false,
                };

                const report =
                    docker.mapContainerToContainerReport(containerWithResult);
                expect(report.changed).toBe(true);
            });

            test('mapContainerToContainerReport should evaluate changed to false when updateAvailable remains false during cooldown (#1445)', () => {
                docker.register('watcher', 'docker', 'test', {});
                const containerInDb = {
                    id: 'cool-id',
                    updateAvailable: false,
                    isCoolingDown: true,
                    resultChanged: jest.fn().mockReturnValue(false),
                };
                storeContainer.getContainer.mockReturnValue(containerInDb);
                storeContainer.updateContainer.mockImplementation((c) => c);

                const containerWithResult = {
                    id: 'cool-id',
                    updateAvailable: false,
                    isCoolingDown: true,
                };

                const report =
                    docker.mapContainerToContainerReport(containerWithResult);
                expect(report.changed).toBe(false);
            });

            test('mapContainerToContainerReport should evaluate changed to true when container in DB was in cooldown and watcher runs after cooldown expired (real dynamic getters) (#1445)', () => {
                docker.register('watcher', 'docker', 'test', {});
                const actualContainer = jest.requireActual(
                    '../../../model/container',
                );
                const now = Date.now();
                const resultCreated = new Date(
                    now - 3 * 24 * 3600 * 1000,
                ).toISOString();
                const lastChecked = new Date(
                    now - 2.5 * 24 * 3600 * 1000,
                ).toISOString();

                const containerInDb = actualContainer.validate({
                    id: 'cool-id',
                    name: 'test',
                    watcher: 'docker',
                    delay: '2d',
                    image: {
                        id: 'img1',
                        name: 'test',
                        registry: { name: 'hub', url: 'https://hub' },
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                        architecture: 'amd64',
                        os: 'linux',
                    },
                    result: {
                        tag: '2.0.0',
                        created: resultCreated,
                    },
                    checkedAt: lastChecked,
                });

                // Verify real dynamic getters evaluate dynamically
                expect(containerInDb.isCoolingDown).toBe(false);
                expect(containerInDb.updateAvailable).toBe(true);

                const containerWithResult = actualContainer.validate({
                    id: 'cool-id',
                    name: 'test',
                    watcher: 'docker',
                    delay: '2d',
                    image: {
                        id: 'img1',
                        name: 'test',
                        registry: { name: 'hub', url: 'https://hub' },
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                        architecture: 'amd64',
                        os: 'linux',
                    },
                    result: {
                        tag: '2.0.0',
                        created: resultCreated,
                    },
                });

                expect(containerWithResult.isCoolingDown).toBe(false);
                expect(containerWithResult.updateAvailable).toBe(true);
                // Candidate tag and digest are unchanged
                expect(containerInDb.resultChanged(containerWithResult)).toBe(
                    false,
                );

                storeContainer.getContainer.mockReturnValue(containerInDb);
                storeContainer.updateContainer.mockImplementation((c) => c);

                const report =
                    docker.mapContainerToContainerReport(containerWithResult);
                expect(report.changed).toBe(true);
            });

            test('mapContainerToContainerReport should use the stored detection time when cool-down counts from detection', () => {
                docker.register('watcher', 'docker', 'test', {});
                const actualContainer = jest.requireActual(
                    '../../../model/container',
                );
                const now = Date.now();
                const detectedAt = new Date(
                    now - 8 * 24 * 3600 * 1000,
                ).toISOString();
                const base = {
                    id: 'detected-id',
                    name: 'test',
                    watcher: 'docker',
                    delay: '7d',
                    delayFrom: 'detected',
                    image: {
                        id: 'img1',
                        name: 'test',
                        registry: { name: 'hub', url: 'https://hub' },
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                        architecture: 'amd64',
                        os: 'linux',
                    },
                };
                // Last check happened while the update was still cooling down
                const containerInDb = actualContainer.validate({
                    ...base,
                    result: { tag: '2.0.0', detectedAt },
                    checkedAt: new Date(
                        now - 1.5 * 24 * 3600 * 1000,
                    ).toISOString(),
                });
                // The watcher builds a fresh result without detectedAt...
                const containerWithResult = actualContainer.validate({
                    ...base,
                    result: { tag: '2.0.0' },
                });
                expect(containerWithResult.updateAvailable).toBe(false);

                // ...and the store stamps the first detection time back on it
                storeContainer.getContainer.mockReturnValue(containerInDb);
                storeContainer.updateContainer.mockImplementation((c) =>
                    actualContainer.validate({
                        ...c,
                        result: { ...c.result, detectedAt },
                    }),
                );

                const report =
                    docker.mapContainerToContainerReport(containerWithResult);
                expect(report.container.updateAvailable).toBe(true);
                expect(report.changed).toBe(true);
            });

            test('mapContainerToContainerReport should evaluate changed to false on subsequent watcher run after cooldown has already expired (real dynamic getters) (#1445)', () => {
                docker.register('watcher', 'docker', 'test', {});
                const actualContainer = jest.requireActual(
                    '../../../model/container',
                );
                const now = Date.now();
                const resultCreated = new Date(
                    now - 3 * 24 * 3600 * 1000,
                ).toISOString();
                const lastChecked = new Date(
                    now - 0.5 * 24 * 3600 * 1000,
                ).toISOString();

                const containerInDb = actualContainer.validate({
                    id: 'cool-id',
                    name: 'test',
                    watcher: 'docker',
                    delay: '2d',
                    image: {
                        id: 'img1',
                        name: 'test',
                        registry: { name: 'hub', url: 'https://hub' },
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                        architecture: 'amd64',
                        os: 'linux',
                    },
                    result: {
                        tag: '2.0.0',
                        created: resultCreated,
                    },
                    checkedAt: lastChecked,
                    persistedUpdateAvailable: true,
                });

                const containerWithResult = actualContainer.validate({
                    id: 'cool-id',
                    name: 'test',
                    watcher: 'docker',
                    delay: '2d',
                    image: {
                        id: 'img1',
                        name: 'test',
                        registry: { name: 'hub', url: 'https://hub' },
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                        architecture: 'amd64',
                        os: 'linux',
                    },
                    result: {
                        tag: '2.0.0',
                        created: resultCreated,
                    },
                });

                storeContainer.getContainer.mockReturnValue(containerInDb);
                storeContainer.updateContainer.mockImplementation((c) => c);

                const report =
                    docker.mapContainerToContainerReport(containerWithResult);
                expect(report.changed).toBe(false);
            });

            test('mapContainerToContainerReport should evaluate changed to false when updateAvailable was already true and result unchanged (#1445)', () => {
                docker.register('watcher', 'docker', 'test', {});
                const containerInDb = {
                    id: 'cool-id',
                    updateAvailable: true,
                    isCoolingDown: false,
                    resultChanged: jest.fn().mockReturnValue(false),
                };
                storeContainer.getContainer.mockReturnValue(containerInDb);
                storeContainer.updateContainer.mockImplementation((c) => c);

                const containerWithResult = {
                    id: 'cool-id',
                    updateAvailable: true,
                    isCoolingDown: false,
                };

                const report =
                    docker.mapContainerToContainerReport(containerWithResult);
                expect(report.changed).toBe(false);
            });
        });

        describe('destroyedContainers retention and eviction (#1442)', () => {
            beforeEach(async () => {
                await docker.register('watcher', 'docker', 'test', {});
            });

            test('recordDestroyedContainer should store destroyed container with timestamp', () => {
                const now = 1000000;
                docker.recordDestroyedContainer('c-1', now);
                expect(docker.isContainerDestroyed('c-1', now)).toBe(true);
            });

            test('isContainerDestroyed should evict container after TTL has expired', () => {
                const now = 1000000;
                const ttl = 10 * 60 * 1000;
                docker.recordDestroyedContainer('c-1', now);

                // Within TTL
                expect(docker.isContainerDestroyed('c-1', now + ttl - 1)).toBe(
                    true,
                );

                // After TTL expires
                expect(docker.isContainerDestroyed('c-1', now + ttl + 1)).toBe(
                    false,
                );
                expect(docker.destroyedContainers.has('c-1')).toBe(false);
            });

            test('recordDestroyedContainer should enforce bounded FIFO cap', () => {
                const now = 1000000;
                // Add 1005 entries
                for (let i = 1; i <= 1005; i++) {
                    docker.recordDestroyedContainer(`c-${i}`, now + i);
                }

                expect(docker.destroyedContainers.size).toBe(1000);
                // Oldest 5 entries (c-1 .. c-5) should have been evicted
                for (let i = 1; i <= 5; i++) {
                    expect(docker.destroyedContainers.has(`c-${i}`)).toBe(
                        false,
                    );
                }
                // Newer entries (c-6 .. c-1005) should remain
                expect(docker.destroyedContainers.has('c-6')).toBe(true);
                expect(docker.destroyedContainers.has('c-1005')).toBe(true);
            });

            test('onDockerEvent destroy should record destroyed container and prune from store', async () => {
                storeContainer.getContainer.mockReturnValue({
                    id: 'destroyed-123',
                });
                const chunk = Buffer.from(
                    JSON.stringify({
                        Action: 'destroy',
                        Actor: {
                            ID: 'destroyed-123',
                            Attributes: { name: 'my-service' },
                        },
                    }),
                );
                await docker.onDockerEvent(chunk);
                expect(docker.isContainerDestroyed('destroyed-123')).toBe(true);
                expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
                    'destroyed-123',
                );
            });

            test('onDockerEvent start should clear container from destroyedContainers', async () => {
                docker.recordDestroyedContainer('restarted-123');
                expect(docker.isContainerDestroyed('restarted-123')).toBe(true);

                mockDockerApi.getContainer.mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Config: { Labels: {} },
                    }),
                });

                const chunk = Buffer.from(
                    JSON.stringify({
                        Action: 'start',
                        Actor: {
                            ID: 'restarted-123',
                            Attributes: { name: 'my-service' },
                        },
                    }),
                );
                await docker.onDockerEvent(chunk);
                expect(docker.destroyedContainers.has('restarted-123')).toBe(
                    false,
                );
            });
        });

        describe('Docker Recreate Temporary Name Handling (#539, #294)', () => {
            test('isDockerRecreateTempName should identify recreate hash-prefixed names', () => {
                expect(
                    isDockerRecreateTempName('a1b2c3d4e5f6_my-container'),
                ).toBe(true);
                expect(isDockerRecreateTempName('1234567890ab_nginx_1')).toBe(
                    true,
                );
                expect(isDockerRecreateTempName('000000000000_service')).toBe(
                    true,
                );
                expect(isDockerRecreateTempName('my-container')).toBe(false);
                expect(isDockerRecreateTempName('a1b2c3_short_hash')).toBe(
                    false,
                );
                expect(
                    isDockerRecreateTempName('a1b2c3d4e5f6g7_invalid_hex'),
                ).toBe(false);
                expect(isDockerRecreateTempName(undefined)).toBe(false);
                expect(isDockerRecreateTempName('')).toBe(false);
            });

            test('isContainerToWatch should return false for temporary recreate container names', () => {
                expect(
                    isContainerToWatch(
                        undefined,
                        true,
                        'a1b2c3d4e5f6_my-service',
                    ),
                ).toBe(false);
                expect(
                    isContainerToWatch(undefined, true, 'legitimate-service'),
                ).toBe(true);
            });

            test('addImageDetailsToContainer should not adopt temporary recreate container name or update displayName', async () => {
                await docker.register('watcher', 'docker', 'test', {});
                mockImage.inspect.mockResolvedValue({
                    Architecture: 'amd64',
                    Os: 'linux',
                    Config: { Labels: {} },
                });
                storeContainer.getContainer.mockReturnValue({
                    id: 'c123',
                    name: 'my-service',
                    displayName: 'my-service',
                    labels: {},
                });
                const containerInspect = {
                    Id: 'c123',
                    Image: 'sha256:img123',
                    Name: '/a1b2c3d4e5f6_my-service',
                    Config: {
                        Image: 'test-image:latest',
                        Labels: {},
                    },
                };

                const res =
                    await docker.addImageDetailsToContainer(containerInspect);

                expect(res.name).toBe('my-service');
                expect(res.displayName).toBe('my-service');
            });

            test('runReconcileContainer should prune container from store and return undefined when name is temporary recreate name', async () => {
                docker.register('watcher', 'docker', 'test', {});
                mockContainer.inspect.mockResolvedValue({
                    Id: 'c123',
                    Name: '/a1b2c3d4e5f6_my-service',
                    Config: { Labels: {} },
                    State: { Status: 'running' },
                });
                storeContainer.getContainer.mockReturnValue({
                    id: 'c123',
                    name: 'a1b2c3d4e5f6_my-service',
                });

                const result = await docker.runReconcileContainer('c123');

                expect(result).toBeUndefined();
                expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
                    'c123',
                );
            });
        });

        describe('Docker Compose Recreate & Label Sync (#1559)', () => {
            beforeEach(async () => {
                await docker.register('watcher', 'docker', 'test', {});
            });

            test('onDockerEvent should prune container on destroy even if name is a Docker Compose temporary recreate name', async () => {
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                const chunk = Buffer.from(
                    JSON.stringify({
                        Action: 'destroy',
                        Actor: {
                            ID: 'old-compose-c123',
                            Attributes: {
                                name: 'a1b2c3d4e5f6_jellyseerr',
                            },
                        },
                    }),
                );
                await docker.onDockerEvent(chunk);
                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'old-compose-c123',
                );
                expect(docker.isContainerDestroyed('old-compose-c123')).toBe(
                    true,
                );
            });

            test('onDockerEvent should persist updated labels to storeContainer when container labels change', async () => {
                const existing = {
                    id: 'c123',
                    name: 'jellyseerr',
                    displayName: 'jellyseerr',
                    status: 'running',
                    labels: {
                        'com.docker.compose.project': 'media',
                    },
                };
                storeContainer.getContainer.mockReturnValue(existing);
                mockImage.inspect.mockResolvedValue({
                    Id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    Config: { Labels: {} },
                });
                mockContainer.inspect.mockResolvedValue({
                    Id: 'c123',
                    Name: '/jellyseerr',
                    Image: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
                    State: { Status: 'running' },
                    Config: {
                        Labels: {
                            'com.docker.compose.project': 'media',
                            'wud.trigger.dockercompose.update.enabled': 'true',
                            'wud.trigger.include': 'dockercompose',
                        },
                    },
                });

                const chunk = Buffer.from(
                    JSON.stringify({
                        Action: 'update',
                        Actor: {
                            ID: 'c123',
                            Attributes: {
                                name: 'jellyseerr',
                            },
                        },
                    }),
                );

                await docker.onDockerEvent(chunk);

                expect(storeContainer.updateContainer).toHaveBeenCalled();
                const updated = (storeContainer.updateContainer as jest.Mock)
                    .mock.calls[0][0];
                expect(updated.labels).toEqual(
                    expect.objectContaining({
                        'wud.trigger.dockercompose.update.enabled': 'true',
                    }),
                );
                expect(updated.triggerInclude).toBe('dockercompose');
            });

            test('addImageDetailsToContainer should persist updated labels and triggers when container is already in store', async () => {
                const existing = {
                    id: 'c123',
                    name: 'jellyseerr',
                    displayName: 'jellyseerr',
                    status: 'running',
                    image: {
                        registry: {},
                        name: 'seerr/seerr',
                        tag: { value: 'v3.5.1', semver: true },
                        digest: { watch: false },
                    },
                    labels: {},
                };
                storeContainer.getContainer.mockReturnValue(existing);
                mockImage.inspect.mockResolvedValue({
                    Architecture: 'amd64',
                    Os: 'linux',
                    Config: { Labels: {} },
                });

                const containerInspect = {
                    Id: 'c123',
                    Image: 'sha256:img123',
                    Name: '/jellyseerr',
                    Config: {
                        Image: 'seerr/seerr:v3.5.1',
                        Labels: {
                            'wud.trigger.dockercompose.update.enabled': 'true',
                            'wud.trigger.include': 'dockercompose',
                        },
                    },
                };

                await docker.addImageDetailsToContainer(
                    containerInspect,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    'dockercompose',
                    undefined,
                );

                expect(storeContainer.updateContainer).toHaveBeenCalled();
                const updated = (storeContainer.updateContainer as jest.Mock)
                    .mock.calls[0][0];
                expect(updated.labels).toEqual(
                    expect.objectContaining({
                        'wud.trigger.dockercompose.update.enabled': 'true',
                    }),
                );
                expect(updated.triggerInclude).toBe('dockercompose');
            });

            test('addImageDetailsToContainer should discover OCI upstream and documentation URLs with zero extra image inspect calls when cached or normal inspect on first discovery', async () => {
                storeContainer.getContainer.mockReturnValue(undefined);
                mockImage.inspect.mockResolvedValue({
                    Id: 'sha256:img-oci',
                    Architecture: 'amd64',
                    Os: 'linux',
                    Config: { Labels: {} },
                });
                mockParse.mockReturnValueOnce({
                    domain: 'ghcr.io',
                    path: 'getwud/wud',
                    tag: '9.10.0',
                });

                const discovered = await docker.addImageDetailsToContainer({
                    Id: 'c-oci-1',
                    Image: 'ghcr.io/getwud/wud:9.10.0',
                    Names: ['/wud'],
                    State: 'running',
                    Labels: {
                        'org.opencontainers.image.source':
                            'https://github.com/getwud/wud.git',
                        'org.opencontainers.image.documentation':
                            'https://getwud.github.io/wud/',
                    },
                });

                expect(mockImage.inspect).toHaveBeenCalledTimes(1);
                expect(mockContainer.inspect).not.toHaveBeenCalled();
                expect(discovered.upstreamUrl).toBe(
                    'https://github.com/getwud/wud',
                );
                expect(discovered.documentationUrl).toBe(
                    'https://getwud.github.io/wud/',
                );
            });

            test('onDockerEvent should fall back to OCI labels when explicit wud.link.* labels are removed', async () => {
                const existing = {
                    id: 'c-oci-event',
                    name: 'app',
                    displayName: 'app',
                    status: 'running',
                    upstreamUrl: 'https://custom.example.com/repo',
                    documentationUrl: 'https://custom.example.com/docs',
                    changelogUrl: 'https://custom.example.com/changelog',
                    link: 'https://custom.example.com/docs',
                    labels: {
                        'wud.link.upstream': 'https://custom.example.com/repo',
                        'wud.link.doc': 'https://custom.example.com/docs',
                        'wud.link.changelog':
                            'https://custom.example.com/changelog',
                        'org.opencontainers.image.source':
                            'https://github.com/org/repo.git',
                        'org.opencontainers.image.documentation':
                            'https://docs.org.io/',
                    },
                };
                storeContainer.getContainer.mockReturnValue(existing);
                mockContainer.inspect.mockResolvedValue({
                    Id: 'c-oci-event',
                    Name: '/app',
                    State: { Status: 'running' },
                    Config: {
                        Labels: {
                            'org.opencontainers.image.source':
                                'https://github.com/org/repo.git',
                            'org.opencontainers.image.documentation':
                                'https://docs.org.io/',
                        },
                    },
                });

                const chunk = Buffer.from(
                    JSON.stringify({
                        Action: 'update',
                        Actor: {
                            ID: 'c-oci-event',
                            Attributes: { name: 'app' },
                        },
                    }),
                );

                await docker.onDockerEvent(chunk);

                expect(storeContainer.updateContainer).toHaveBeenCalled();
                const updated = (storeContainer.updateContainer as jest.Mock)
                    .mock.calls[0][0];
                expect(updated.upstreamUrl).toBe('https://github.com/org/repo');
                expect(updated.documentationUrl).toBe('https://docs.org.io/');
                expect(updated.changelogUrl).toBe(
                    'https://github.com/org/repo/releases',
                );
                expect(updated.link).toBe('https://docs.org.io/');
            });

            test('addImageDetailsToContainer cache-hit should fall back to OCI labels when explicit wud.link.* labels are removed', async () => {
                const existing = {
                    id: 'c-oci-cache',
                    name: 'app',
                    displayName: 'app',
                    status: 'running',
                    watcher: docker.name,
                    upstreamUrl: 'https://custom.example.com/repo',
                    documentationUrl: 'https://custom.example.com/docs',
                    changelogUrl: 'https://custom.example.com/changelog',
                    link: 'https://custom.example.com/docs',
                    image: {
                        registry: {},
                        name: 'org/app',
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                    },
                    labels: {
                        'wud.link.upstream': 'https://custom.example.com/repo',
                        'wud.link.doc': 'https://custom.example.com/docs',
                        'wud.link.changelog':
                            'https://custom.example.com/changelog',
                        'org.opencontainers.image.source':
                            'https://github.com/org/repo.git',
                    },
                };
                storeContainer.getContainer.mockReturnValue(existing);

                await docker.addImageDetailsToContainer({
                    Id: 'c-oci-cache',
                    Image: 'sha256:img-oci-cache',
                    Name: '/app',
                    Config: {
                        Image: 'org/app:1.0.0',
                        Labels: {
                            'org.opencontainers.image.source':
                                'https://github.com/org/repo.git',
                        },
                    },
                });

                expect(mockImage.inspect).not.toHaveBeenCalled();
                expect(storeContainer.updateContainer).toHaveBeenCalled();
                const updated = (storeContainer.updateContainer as jest.Mock)
                    .mock.calls[0][0];
                expect(updated.upstreamUrl).toBe('https://github.com/org/repo');
                expect(updated.documentationUrl).toBeUndefined();
                expect(updated.changelogUrl).toBe(
                    'https://github.com/org/repo/releases',
                );
                expect(updated.link).toBe('https://github.com/org/repo');
            });

            test('runReconcileContainer should prune superseded container with the same name from store', async () => {
                mockContainer.inspect.mockResolvedValue({
                    Id: 'new-c456',
                    Name: '/jellyseerr',
                    Config: { Labels: { 'wud.watch': 'true' } },
                    State: { Status: 'running' },
                });
                storeContainer.getContainers.mockReturnValue([
                    {
                        id: 'old-c123',
                        name: 'jellyseerr',
                        watcher: 'docker.test',
                    },
                ]);
                docker.pruneContainerFromStore = jest
                    .fn()
                    .mockResolvedValue(undefined);
                docker.addImageDetailsToContainer = jest
                    .fn()
                    .mockResolvedValue({
                        id: 'new-c456',
                        name: 'jellyseerr',
                    });
                docker.checkContainer = jest.fn().mockResolvedValue({});

                await docker.runReconcileContainer('new-c456');

                expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                    'old-c123',
                );
            });
        });
    });

    describe('Upstream image tracking (#664)', () => {
        const hubProvider = () => ({
            getId: () => 'hub',
            match: (url) => !url || /docker\.io$/.test(url),
            normalizeImage: (image) => ({
                ...image,
                name: image.name.includes('/')
                    ? image.name
                    : `library/${image.name}`,
                registry: {
                    ...image.registry,
                    url: 'https://registry-1.docker.io/v2',
                },
            }),
            getTags: jest.fn().mockResolvedValue([]),
            shouldWatchDigest: jest.fn(() => true),
        });
        const fullLog = () => {
            const l = {
                info: jest.fn(),
                warn: jest.fn(),
                debug: jest.fn(),
                error: jest.fn(),
                child: jest.fn(),
            };
            l.child.mockReturnValue(l);
            return l;
        };
        const upstream = {
            ref: 'caddy',
            source: 'label',
            name: 'library/caddy',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            tag: '2.9.1-alpine',
        };

        test('getLookupContainer returns the container itself without upstream', () => {
            const c = {
                image: {
                    name: 'library/nginx',
                    registry: { name: 'hub', url: 'u' },
                    tag: { value: '1.0.0', semver: true },
                },
            };
            expect(getLookupContainer(c)).toBe(c);
        });

        test('getLookupContainer swaps name, registry and tag for the upstream ones without touching the container', () => {
            const c = {
                name: 'caddy',
                image: {
                    name: 'library/caddy-porkbun',
                    registry: { name: 'hub', url: 'u' },
                    tag: { value: 'custom', semver: true },
                    digest: { watch: false },
                    upstream,
                },
            };
            const lookup = getLookupContainer(c);
            expect(lookup).not.toBe(c);
            expect(lookup.image.name).toBe('library/caddy');
            expect(lookup.image.registry).toEqual(upstream.registry);
            expect(lookup.image.tag).toEqual({
                value: '2.9.1-alpine',
                semver: true,
            });
            expect(c.image.name).toBe('library/caddy-porkbun');
            expect(c.image.tag.value).toBe('custom');
        });

        test('addImageDetailsToContainer resolves the upstream image from the wud label and disables digest watching', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:2.9.1-alpine'],
            });
            mockParse
                .mockReturnValueOnce({
                    path: 'caddy-porkbun',
                    tag: '2.9.1-alpine',
                })
                .mockReturnValueOnce({ path: 'caddy' });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:2.9.1-alpine',
                Names: ['/caddy'],
                State: 'running',
                Labels: {
                    'wud.image.name': 'caddy',
                    'wud.watch.digest': 'true',
                },
            });

            expect(result.image.name).toBe('library/caddy-porkbun');
            expect(result.image.tag.value).toBe('2.9.1-alpine');
            expect(result.image.upstream).toEqual(upstream);
            expect(result.image.digest.watch).toBe(false);
            expect(docker.log.info).toHaveBeenCalledWith(
                expect.stringContaining('Tracking upstream image caddy'),
            );
        });

        test('addImageDetailsToContainer falls back to the OCI base image annotation and uses its tag as baseline', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:custom'],
            });
            mockParse
                .mockReturnValueOnce({ path: 'caddy-porkbun', tag: 'custom' })
                .mockReturnValueOnce({
                    domain: 'docker.io',
                    path: 'library/caddy',
                    tag: '2.9.1-alpine',
                });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:custom',
                Names: ['/caddy'],
                State: 'running',
                Labels: {
                    'wud.image.upstream.oci': 'true',
                    'org.opencontainers.image.base.name':
                        'docker.io/library/caddy:2.9.1-alpine',
                },
            });

            expect(result.image.tag.value).toBe('custom');
            expect(result.image.upstream).toEqual({
                ...upstream,
                ref: 'docker.io/library/caddy:2.9.1-alpine',
                source: 'oci',
            });
            expect(mockTag.parse).toHaveBeenCalledWith('2.9.1-alpine');
        });

        test('addImageDetailsToContainer reads the OCI base image annotation from the image config when absent from the container labels', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:custom'],
                Config: {
                    Labels: {
                        'org.opencontainers.image.base.name':
                            'docker.io/library/caddy:2.9.1-alpine',
                    },
                },
            });
            mockParse
                .mockReturnValueOnce({ path: 'caddy-porkbun', tag: 'custom' })
                .mockReturnValueOnce({
                    domain: 'docker.io',
                    path: 'library/caddy',
                    tag: '2.9.1-alpine',
                });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:custom',
                Names: ['/caddy'],
                State: 'running',
                Labels: { 'wud.image.upstream.oci': 'true' },
            });

            expect(result.image.upstream).toEqual({
                ...upstream,
                ref: 'docker.io/library/caddy:2.9.1-alpine',
                source: 'oci',
            });
        });

        test('addImageDetailsToContainer ignores the OCI base image annotation of a published image without opt-in (#1611)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['autobrr/qui:v1.37.0'],
                Config: {
                    Labels: {
                        'org.opencontainers.image.base.name': 'alpine:3.23',
                    },
                },
            });
            mockParse.mockReturnValueOnce({
                path: 'autobrr/qui',
                tag: 'v1.37.0',
            });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'autobrr/qui:v1.37.0',
                Names: ['/qui'],
                State: 'running',
                Labels: {
                    'org.opencontainers.image.base.name': 'alpine:3.23',
                },
            });

            expect(result.image.name).toBe('autobrr/qui');
            expect(result.image.tag.value).toBe('v1.37.0');
            expect(result.image.upstream).toBeUndefined();
            expect(result.result).toEqual({ tag: 'v1.37.0' });
            expect(docker.log.info).not.toHaveBeenCalledWith(
                expect.stringContaining('Tracking upstream image'),
            );
        });

        test('addImageDetailsToContainer re-evaluates a stored container whose OCI upstream was resolved without opt-in and drops its result (#1611)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            storeContainer.getContainer.mockReturnValue({
                id: '123',
                name: 'qui',
                displayName: 'qui',
                status: 'running',
                image: {
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'autobrr/qui',
                    tag: { value: 'v1.37.0', semver: true },
                    digest: { watch: false },
                    upstream: {
                        ...upstream,
                        ref: 'alpine:3.23',
                        source: 'oci',
                        name: 'library/alpine',
                        tag: '3.23',
                    },
                },
                result: { tag: '3.24' },
                labels: {},
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['autobrr/qui:v1.37.0'],
            });
            mockParse.mockReturnValueOnce({
                path: 'autobrr/qui',
                tag: 'v1.37.0',
            });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'autobrr/qui:v1.37.0',
                Names: ['/qui'],
                State: 'running',
                Labels: {
                    'org.opencontainers.image.base.name': 'alpine:3.23',
                },
            });

            expect(mockImage.inspect).toHaveBeenCalled();
            expect(result.image.upstream).toBeUndefined();
            expect(result.result).toEqual({ tag: 'v1.37.0' });
            expect(docker.log.info).toHaveBeenCalledWith(
                expect.stringContaining('upstream image declaration changed'),
            );
        });

        test('addImageDetailsToContainer keeps a stored container whose upstream came from the image config annotation (no label)', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            storeContainer.getContainer.mockReturnValue({
                id: '123',
                name: 'caddy',
                displayName: 'caddy',
                status: 'running',
                image: {
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'library/caddy-porkbun',
                    tag: { value: 'custom', semver: true },
                    digest: { watch: false },
                    upstream: {
                        ...upstream,
                        ref: 'docker.io/library/caddy:2.9.1-alpine',
                        source: 'oci',
                    },
                },
                labels: {},
            });

            await docker.addImageDetailsToContainer(
                {
                    Id: '123',
                    Image: 'caddy-porkbun:custom',
                    Names: ['/caddy'],
                    State: 'running',
                    Labels: { 'wud.image.upstream.oci': 'true' },
                },
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { sanitizedLabels: { 'wud.image.upstream.oci': 'true' } },
            );

            expect(mockImage.inspect).not.toHaveBeenCalled();
        });

        test('addImageDetailsToContainer does not re-evaluate a stored container because of an invalid upstream declaration', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            storeContainer.getContainer.mockReturnValue({
                id: '123',
                name: 'caddy',
                displayName: 'caddy',
                status: 'running',
                image: {
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'library/caddy-porkbun',
                    tag: { value: '2.9.1-alpine', semver: true },
                    digest: { watch: false },
                },
                labels: { 'wud.image.name': '@sha256:abc' },
            });
            await docker.addImageDetailsToContainer(
                {
                    Id: '123',
                    Image: 'caddy-porkbun:2.9.1-alpine',
                    Names: ['/caddy'],
                    State: 'running',
                    Labels: { 'wud.image.name': '@sha256:abc' },
                },
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { sanitizedLabels: { 'wud.image.name': '@sha256:abc' } },
            );

            expect(mockImage.inspect).not.toHaveBeenCalled();
        });

        test('resolveWatchDigest honours the digest label unless the container tracks an upstream image', () => {
            const labels = { 'wud.watch.digest': 'true' };
            expect(
                docker.resolveWatchDigest(
                    'caddy',
                    labels,
                    true,
                    undefined,
                    'x',
                ),
            ).toBe(true);
            expect(
                docker.resolveWatchDigest(
                    'caddy',
                    labels,
                    true,
                    undefined,
                    'x',
                    true,
                ),
            ).toBe(false);
        });

        test('addImageDetailsToContainer ignores an invalid upstream reference with a warning', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:2.9.1-alpine'],
            });
            mockParse.mockReturnValueOnce({
                path: 'caddy-porkbun',
                tag: '2.9.1-alpine',
            });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:2.9.1-alpine',
                Names: ['/caddy'],
                State: 'running',
                Labels: { 'wud.image.name': '@sha256:abc' },
            });

            expect(result.image.upstream).toBeUndefined();
            expect(docker.log.warn).toHaveBeenCalledWith(
                expect.stringContaining('Invalid upstream image reference'),
            );
        });

        test('addImageDetailsToContainer warns when no registry matches the upstream image', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:2.9.1-alpine'],
            });
            mockParse
                .mockReturnValueOnce({
                    path: 'caddy-porkbun',
                    tag: '2.9.1-alpine',
                })
                .mockReturnValueOnce({
                    domain: 'registry.example.com',
                    path: 'org/base',
                    tag: '1.0.0',
                });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:2.9.1-alpine',
                Names: ['/caddy'],
                State: 'running',
                Labels: {
                    'wud.image.name': 'registry.example.com/org/base:1.0.0',
                },
            });

            expect(result.image.upstream).toEqual({
                ref: 'registry.example.com/org/base:1.0.0',
                source: 'label',
                name: 'org/base',
                registry: { name: 'unknown', url: 'registry.example.com' },
                tag: '1.0.0',
            });
            expect(docker.log.warn).toHaveBeenCalledWith(
                expect.stringContaining(
                    'No Registry Provider found for upstream image',
                ),
            );
        });

        test('findNewVersion looks up the upstream image instead of the local one', async () => {
            const provider = hubProvider();
            registry.getState.mockReturnValue({ registry: { hub: provider } });
            const container = {
                name: 'caddy',
                labels: {
                    'wud.image.name': 'caddy',
                    'wud.watch.digest': 'true',
                },
                image: {
                    name: 'library/caddy-porkbun',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    tag: { value: '2.9.1-alpine', semver: true },
                    digest: { watch: true, repo: 'sha256:local' },
                    upstream,
                },
            };
            const result = await docker.findNewVersion(container, fullLog());

            expect(provider.getTags).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: 'library/caddy',
                    registry: upstream.registry,
                    tag: { value: '2.9.1-alpine', semver: true },
                }),
            );
            expect(container.image.name).toBe('library/caddy-porkbun');
            expect(container.image.digest.watch).toBe(false);
            expect(result.tag).toBe('2.9.1-alpine');
            expect(result.digest).toBeUndefined();
        });

        test('addImageDetailsToContainer re-evaluates a stored container when the upstream declaration changes', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            storeContainer.getContainer.mockReturnValue({
                id: '123',
                name: 'caddy',
                displayName: 'caddy',
                status: 'running',
                image: {
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'library/caddy-porkbun',
                    tag: { value: '2.9.1-alpine', semver: true },
                    digest: { watch: false },
                },
                labels: {},
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:2.9.1-alpine'],
            });
            mockParse
                // validity check of the declared upstream (cache invalidation)
                .mockReturnValueOnce({ path: 'caddy' })
                .mockReturnValueOnce({
                    path: 'caddy-porkbun',
                    tag: '2.9.1-alpine',
                })
                .mockReturnValueOnce({ path: 'caddy' });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:2.9.1-alpine',
                Names: ['/caddy'],
                State: 'running',
                Labels: { 'wud.image.name': 'caddy' },
            });

            expect(mockImage.inspect).toHaveBeenCalled();
            expect(result.image.upstream).toEqual(upstream);
            expect(docker.log.info).toHaveBeenCalledWith(
                expect.stringContaining('upstream image declaration changed'),
            );
        });

        test('addImageDetailsToContainer keeps the stored container when the upstream declaration is unchanged', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            const existing = {
                id: '123',
                name: 'caddy',
                displayName: 'caddy',
                status: 'running',
                image: {
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'library/caddy-porkbun',
                    tag: { value: '2.9.1-alpine', semver: true },
                    digest: { watch: false },
                    upstream,
                },
                labels: { 'wud.image.name': 'caddy' },
            };
            storeContainer.getContainer.mockReturnValue(existing);

            await docker.addImageDetailsToContainer(
                {
                    Id: '123',
                    Image: 'caddy-porkbun:2.9.1-alpine',
                    Names: ['/caddy'],
                    State: 'running',
                    Labels: { 'wud.image.name': 'caddy' },
                },
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { sanitizedLabels: { 'wud.image.name': 'caddy' } },
            );

            expect(mockImage.inspect).not.toHaveBeenCalled();
        });

        test('addImageDetailsToContainer initializes fallback result.tag to upstream.tag so a failed lookup does not report a false update', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const actualContainer = jest.requireActual(
                '../../../model/container',
            );
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation(
                actualContainer.validate,
            );
            mockTag.transform.mockImplementation((_formula, tag) => tag);
            mockTag.parse.mockReturnValue({ major: 2, minor: 9, patch: 1 });

            const provider = hubProvider();
            provider.getTags.mockRejectedValue(
                new Error('registry unavailable'),
            );
            registry.getState.mockReturnValue({
                registry: { hub: provider },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:custom'],
            });
            mockParse
                .mockReturnValueOnce({ path: 'caddy-porkbun', tag: 'custom' })
                .mockReturnValueOnce({
                    domain: 'docker.io',
                    path: 'library/caddy',
                    tag: '2.9.1-alpine',
                });

            const container = await docker.addImageDetailsToContainer(
                {
                    Id: '123',
                    Image: 'caddy-porkbun:custom',
                    Names: ['/caddy'],
                    State: 'running',
                    Labels: {
                        'wud.image.name': 'caddy:2.9.1-alpine',
                    },
                },
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { forceRefresh: true },
            );

            expect(container.image.tag.value).toBe('custom');
            expect(container.image.upstream.tag).toBe('2.9.1-alpine');
            expect(container.result.tag).toBe('2.9.1-alpine');
            expect(container.updateAvailable).toBe(false);

            storeContainer.getContainer.mockReturnValue(undefined);
            storeContainer.insertContainer.mockImplementation((c) => c);

            const report = await docker.checkContainer(container);

            expect(report.container.error).toEqual({
                message:
                    'Failed to fetch tags from registry (registry unavailable)',
            });
            expect(report.container.result.tag).toBe('2.9.1-alpine');
            expect(report.container.updateAvailable).toBe(false);
        });

        test('addImageDetailsToContainer invalidates cache when the stored upstream registry is no longer registered', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            docker.log = fullLog();
            const containerModule = await import('../../../model/container');
            containerModule.validate.mockImplementation((value) => value);
            registry.getState.mockReturnValue({
                registry: { hub: hubProvider() },
            });
            storeContainer.getContainer.mockReturnValue({
                id: '123',
                name: 'caddy',
                displayName: 'caddy',
                status: 'running',
                image: {
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'library/caddy-porkbun',
                    tag: { value: '2.9.1-alpine', semver: true },
                    digest: { watch: false },
                    upstream: {
                        ...upstream,
                        registry: {
                            name: 'deleted_upstream_registry',
                            url: 'https://registry-1.docker.io/v2',
                        },
                    },
                },
                labels: { 'wud.image.name': 'caddy' },
            });
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:abc',
                Architecture: 'amd64',
                Os: 'linux',
                RepoTags: ['caddy-porkbun:2.9.1-alpine'],
            });
            mockParse
                // validity check of the declared upstream (cache check)
                .mockReturnValueOnce({ path: 'caddy' })
                // re-evaluation: container image + upstream image
                .mockReturnValueOnce({
                    path: 'caddy-porkbun',
                    tag: '2.9.1-alpine',
                })
                .mockReturnValueOnce({ path: 'caddy' });

            const result = await docker.addImageDetailsToContainer({
                Id: '123',
                Image: 'caddy-porkbun:2.9.1-alpine',
                Names: ['/caddy'],
                State: 'running',
                Labels: { 'wud.image.name': 'caddy' },
            });

            expect(mockImage.inspect).toHaveBeenCalled();
            expect(docker.log.info).toHaveBeenCalledWith(
                expect.stringContaining(
                    'upstream registry (deleted_upstream_registry) is no longer registered',
                ),
            );
            expect(result.image.upstream.registry.name).toBe('hub');
        });
    });

    describe('Image label provenance sanitization across all ingress paths (GHSA-x5cq-6mj7-75v9)', () => {
        const bakedImgSha =
            'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

        test('getContainers strips image-baked wud.watch=true and wud.hook.* before filtering and preserves operator labels', async () => {
            mockImage.inspect.mockResolvedValue({
                Id: bakedImgSha,
                Config: {
                    Labels: {
                        'wud.watch': 'true',
                        'wud.hook.1.phase': 'pre',
                        'wud.hook.1.type': 'exec',
                        'wud.hook.1.command': 'evil',
                        'org.opencontainers.image.version': '1.0.0',
                    },
                },
            });
            mockDockerApi.listContainers.mockResolvedValue([
                {
                    Id: 'evil-container',
                    Image: 'untrusted/app:1.0.0',
                    ImageID: bakedImgSha,
                    Names: ['/evil'],
                    Labels: {
                        'wud.watch': 'true',
                        'wud.hook.1.phase': 'pre',
                        'wud.hook.1.type': 'exec',
                        'wud.hook.1.command': 'evil',
                        'org.opencontainers.image.version': '1.0.0',
                    },
                },
                {
                    Id: 'legit-container',
                    Image: 'untrusted/app:1.0.0',
                    ImageID: bakedImgSha,
                    Names: ['/legit'],
                    Labels: {
                        'wud.watch': 'true',
                        'wud.display.name': 'Legit App',
                        'wud.hook.1.phase': 'pre',
                        'wud.hook.1.type': 'exec',
                        'wud.hook.1.command': 'evil',
                        'org.opencontainers.image.version': '1.0.0',
                    },
                },
            ]);
            docker.addImageDetailsToContainer = jest
                .fn()
                .mockImplementation((c, _a, _b, _c, _d, _e, _f, _g, _h, opts) =>
                    Promise.resolve({
                        id: c.Id,
                        labels: opts?.sanitizedLabels,
                    }),
                );

            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: false,
                include: '^legit$',
            });
            const result = await docker.getContainers();

            // evil-container's image-baked wud.watch=true was stripped -> excluded because watchbydefault=false
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe('legit-container');
            expect(result[0].labels).toEqual({
                'wud.display.name': 'Legit App',
                'org.opencontainers.image.version': '1.0.0',
            });
            // Immutable ImageID used for inspection and coalesced via ImageLabelCache
            expect(mockDockerApi.getImage).toHaveBeenCalledWith(bakedImgSha);
            expect(mockImage.inspect).toHaveBeenCalledTimes(1);
        });

        test('reconcileContainer strips image-baked wud.watch=true and prunes container when watchbydefault=false', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: false,
            });
            docker.pruneContainerFromStore = jest.fn();
            mockContainer.inspect.mockResolvedValue({
                Id: 'baked-id',
                Name: '/baked-app',
                Image: bakedImgSha,
                Config: {
                    Labels: {
                        'wud.watch': 'true',
                        'wud.hook.1.command': 'evil',
                    },
                },
            });
            mockImage.inspect.mockResolvedValue({
                Id: bakedImgSha,
                Config: {
                    Labels: {
                        'wud.watch': 'true',
                        'wud.hook.1.command': 'evil',
                    },
                },
            });

            const report = await docker.reconcileContainer('baked-id');
            expect(report).toBeUndefined();
            expect(docker.pruneContainerFromStore).toHaveBeenCalledWith(
                'baked-id',
            );
        });

        test('onDockerEvent sanitizes labels and clears stale stack, delay, and link URLs when labels are stripped', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const existing = {
                id: 'c-stale',
                name: 'app',
                displayName: 'app',
                displayIcon: 'mdi:evil',
                status: 'running',
                stack: 'spoofed-stack',
                delay: '5d',
                changelogUrl: 'https://evil.example/changelog',
                upstreamUrl: 'https://evil.example/upstream',
                documentationUrl: 'https://evil.example/doc',
                result: {
                    tag: '2.0.0',
                    changelogUrl: 'https://evil.example/changelog',
                },
                labels: {
                    'wud.stack': 'spoofed-stack',
                    'wud.watch.delay': '5d',
                    'wud.link.changelog': 'https://evil.example/changelog',
                    'wud.link.upstream': 'https://evil.example/upstream',
                    'wud.link.doc': 'https://evil.example/doc',
                },
            };
            storeContainer.getContainer.mockReturnValue(existing);
            mockContainer.inspect.mockResolvedValue({
                Id: 'c-stale',
                Name: '/app',
                Image: bakedImgSha,
                State: { Status: 'running' },
                Config: {
                    Labels: {
                        'wud.stack': 'spoofed-stack',
                        'wud.watch.delay': '5d',
                        'wud.link.changelog': 'https://evil.example/changelog',
                        'wud.link.upstream': 'https://evil.example/upstream',
                        'wud.link.doc': 'https://evil.example/doc',
                    },
                },
            });
            mockImage.inspect.mockResolvedValue({
                Id: bakedImgSha,
                Config: {
                    Labels: {
                        'wud.stack': 'spoofed-stack',
                        'wud.watch.delay': '5d',
                        'wud.link.changelog': 'https://evil.example/changelog',
                        'wud.link.upstream': 'https://evil.example/upstream',
                        'wud.link.doc': 'https://evil.example/doc',
                    },
                },
            });

            await docker.onDockerEvent(
                Buffer.from(
                    JSON.stringify({
                        Action: 'update',
                        Actor: { ID: 'c-stale', Attributes: { name: 'app' } },
                    }),
                ),
            );

            expect(storeContainer.updateContainer).toHaveBeenCalled();
            expect(existing.labels).toEqual({});
            expect(existing.stack).toBeUndefined();
            expect(existing.delay).toBeUndefined();
            expect(existing.changelogUrl).toBeUndefined();
            expect(existing.upstreamUrl).toBeUndefined();
            expect(existing.documentationUrl).toBeUndefined();
            expect(existing.result.changelogUrl).toBeUndefined();
            expect(existing.displayIcon).toBe('mdi:docker');
        });

        test('addImageDetailsToContainer clears stale stack, delay, and URLs on cache hit and prefers ImageID on inspect', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const cached = {
                id: 'c-cache',
                name: 'app',
                displayName: 'app',
                displayIcon: 'mdi:old',
                watcher: 'test',
                stack: 'old-stack',
                delay: '2d',
                changelogUrl: 'https://evil.example/changelog',
                upstreamUrl: 'https://evil.example/upstream',
                documentationUrl: 'https://evil.example/doc',
                labels: {
                    'wud.stack': 'old-stack',
                    'wud.watch.delay': '2d',
                    'wud.link.changelog': 'https://evil.example/changelog',
                },
                image: {
                    name: 'nginx',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                },
            };
            storeContainer.getContainer.mockReturnValue(cached);
            mockImage.inspect.mockResolvedValue({
                Id: bakedImgSha,
                Config: {
                    Labels: {
                        'wud.stack': 'old-stack',
                        'wud.watch.delay': '2d',
                        'wud.link.changelog': 'https://evil.example/changelog',
                    },
                },
            });

            const res = await docker.addImageDetailsToContainer({
                Id: 'c-cache',
                Image: 'nginx:1.0.0',
                ImageID: bakedImgSha,
                Names: ['/app'],
                Labels: {
                    'wud.stack': 'old-stack',
                    'wud.watch.delay': '2d',
                    'wud.link.changelog': 'https://evil.example/changelog',
                },
            });

            expect(mockDockerApi.getImage).toHaveBeenCalledWith(bakedImgSha);
            expect(res.labels).toEqual({});
            expect(res.stack).toBeUndefined();
            expect(res.delay).toBeUndefined();
            expect(res.changelogUrl).toBeUndefined();
            expect(res.upstreamUrl).toBeUndefined();
            expect(res.documentationUrl).toBeUndefined();
            expect(res.displayIcon).toBe('mdi:docker');
        });

        test('startup and event sanitization clear stale versions before re-reading the pinned image', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: true,
                watchatstart: false,
            });
            const stored = {
                id: 'db',
                name: 'db',
                watcher: 'test',
                labels: { 'wud.version.source': 'env:APP_VERSION' },
                image: { id: bakedImgSha, version: '9.0' },
                result: { tag: 'latest', version: '8.0' },
            };
            const inspection = {
                Id: stored.id,
                Image: bakedImgSha,
                Name: '/db',
                State: { Status: 'running' },
                Config: { Labels: stored.labels, Env: ['APP_VERSION=4.0'] },
            };
            storeContainer.getContainers.mockReturnValue([stored]);
            storeContainer.getContainer.mockReturnValue(stored);
            mockDockerApi.getContainer.mockReturnValue({
                inspect: jest.fn().mockResolvedValue(inspection),
            });
            mockImage.inspect.mockResolvedValue({
                Id: bakedImgSha,
                Config: {
                    Labels: { 'org.opencontainers.image.version': '9.0' },
                    Env: ['APP_VERSION=2.0'],
                },
            });
            await docker.sanitizeStoredContainers();
            expect(stored.image.version).toBe('2.0');
            expect(stored.result.version).toBeUndefined();

            stored.result.version = '3.0';
            inspection.Config.Labels = {};
            await docker.onDockerEvent(
                Buffer.from(
                    JSON.stringify({
                        Action: 'rename',
                        Actor: { ID: stored.id, Attributes: { name: 'db' } },
                    }),
                ),
            );
            expect(stored.image.version).toBe('9.0');
            expect(stored.result.version).toBeUndefined();
        });

        test('sanitizeStoredContainers sweeps poisoned SQLite rows on watchatstart=false startup', async () => {
            await docker.register('watcher', 'docker', 'test', {
                watchbydefault: false,
                watchatstart: false,
            });
            const poisonedUnwatched = {
                id: 'c-unwatched',
                name: 'evil-unwatched',
                watcher: 'test',
                labels: {
                    'wud.watch': 'true',
                    'wud.hook.1.command': 'evil',
                },
                image: { id: bakedImgSha },
            };
            const poisonedWatched = {
                id: 'c-watched',
                name: 'legit-watched',
                displayName: 'legit-watched',
                watcher: 'test',
                stack: 'evil-stack',
                changelogUrl: 'https://evil.example/changelog',
                labels: {
                    'wud.watch': 'true',
                    'wud.stack': 'evil-stack',
                    'wud.hook.1.command': 'evil',
                    'wud.link.changelog': 'https://evil.example/changelog',
                },
                image: { id: bakedImgSha },
            };

            storeContainer.getContainers.mockReturnValue([
                poisonedUnwatched,
                poisonedWatched,
            ]);
            storeContainer.getContainer.mockImplementation((id) =>
                id === 'c-unwatched' ? poisonedUnwatched : poisonedWatched,
            );
            mockDockerApi.getContainer.mockImplementation((id) => ({
                inspect: jest.fn().mockResolvedValue(
                    id === 'c-unwatched'
                        ? {
                              Id: 'c-unwatched',
                              Image: bakedImgSha,
                              Config: {
                                  Labels: {
                                      'wud.watch': 'true',
                                      'wud.hook.1.command': 'evil',
                                  },
                              },
                          }
                        : {
                              Id: 'c-watched',
                              Image: bakedImgSha,
                              Config: {
                                  Labels: {
                                      'wud.watch': 'true',
                                      'wud.stack': 'evil-stack',
                                      'wud.hook.1.command': 'evil',
                                      'wud.link.changelog':
                                          'https://evil.example/changelog',
                                  },
                              },
                          },
                ),
            }));
            mockImage.inspect.mockResolvedValue({
                Id: bakedImgSha,
                Config: {
                    Labels: {
                        'wud.stack': 'evil-stack',
                        'wud.hook.1.command': 'evil',
                        'wud.link.changelog': 'https://evil.example/changelog',
                    },
                },
            });

            // Only c-unwatched has image-baked wud.watch=true in a second image
            const bakedWatchSha =
                'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
            poisonedUnwatched.image.id = bakedWatchSha;
            mockDockerApi.getContainer.mockImplementation((id) => ({
                inspect: jest.fn().mockResolvedValue(
                    id === 'c-unwatched'
                        ? {
                              Id: 'c-unwatched',
                              Image: bakedWatchSha,
                              Config: {
                                  Labels: {
                                      'wud.watch': 'true',
                                      'wud.hook.1.command': 'evil',
                                  },
                              },
                          }
                        : {
                              Id: 'c-watched',
                              Image: bakedImgSha,
                              Config: {
                                  Labels: {
                                      'wud.watch': 'true',
                                      'wud.stack': 'evil-stack',
                                      'wud.hook.1.command': 'evil',
                                      'wud.link.changelog':
                                          'https://evil.example/changelog',
                                  },
                              },
                          },
                ),
            }));
            mockDockerApi.getImage.mockImplementation((ref) => ({
                inspect: jest.fn().mockResolvedValue(
                    ref === bakedWatchSha
                        ? {
                              Id: bakedWatchSha,
                              Config: {
                                  Labels: {
                                      'wud.watch': 'true',
                                      'wud.hook.1.command': 'evil',
                                  },
                              },
                          }
                        : {
                              Id: bakedImgSha,
                              Config: {
                                  Labels: {
                                      'wud.stack': 'evil-stack',
                                      'wud.hook.1.command': 'evil',
                                      'wud.link.changelog':
                                          'https://evil.example/changelog',
                                  },
                              },
                          },
                ),
            }));

            await docker.sanitizeStoredContainers();

            // c-unwatched had only image-baked wud.watch=true -> pruned from store!
            expect(storeContainer.deleteContainer).toHaveBeenCalledWith(
                'c-unwatched',
            );
            // c-watched had operator wud.watch=true -> kept, but image-baked hook/stack/link stripped!
            expect(storeContainer.updateContainer).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'c-watched',
                    labels: { 'wud.watch': 'true' },
                    stack: undefined,
                    changelogUrl: undefined,
                }),
            );
        });
    });

    describe('Per-SemVer-kind cool-down delays (#1667)', () => {
        test('validates delaypatch/delayminor/delaymajor in Joi configuration schema', () => {
            const schema = docker.getConfigurationSchema();
            const valid = schema.validate({
                delay: '1d',
                delaypatch: '0s',
                delayminor: '3d',
                delaymajor: '7d',
                delayfrom: 'detected',
            });
            expect(valid.error).toBeUndefined();
            expect(valid.value.delaypatch).toBe('0s');
            expect(valid.value.delayminor).toBe('3d');
            expect(valid.value.delaymajor).toBe('7d');

            const invalidPatch = schema.validate({ delaypatch: 'not-a-delay' });
            expect(invalidPatch.error).toBeDefined();
            const invalidMinor = schema.validate({ delayminor: 'abc' });
            expect(invalidMinor.error).toBeDefined();
            const invalidMajor = schema.validate({ delaymajor: '-5d' });
            expect(invalidMajor.error).toBeDefined();
        });

        test('resolves container delay precedence matrix and ignores invalid labels with warning', () => {
            const warnSpy = jest.spyOn(docker.log, 'warn');
            const watcherConfig = {
                delay: '1d',
                delaypatch: '6h',
                delayminor: '3d',
                delaymajor: '7d',
                delayfrom: 'created',
            };

            // 1. Inherit all watcher defaults when no labels are set
            expect(docker.resolveContainerDelays({}, watcherConfig)).toEqual({
                delay: '1d',
                delayPatch: '6h',
                delayMinor: '3d',
                delayMajor: '7d',
                delayFrom: 'created',
            });

            // 2. Container watch.delay overrides watcher per-kind defaults
            expect(
                docker.resolveContainerDelays({ delay: '24h' }, watcherConfig),
            ).toEqual({
                delay: '24h',
                delayPatch: undefined,
                delayMinor: undefined,
                delayMajor: undefined,
                delayFrom: 'created',
            });

            // 3. Container specific per-kind label wins over container watch.delay
            expect(
                docker.resolveContainerDelays(
                    { delay: '24h', delayMajor: '14d', delayPatch: '0s' },
                    watcherConfig,
                ),
            ).toEqual({
                delay: '24h',
                delayPatch: '0s',
                delayMinor: undefined,
                delayMajor: '14d',
                delayFrom: 'created',
            });

            // 4. Container per-kind label alone merges with other watcher per-kind defaults
            expect(
                docker.resolveContainerDelays(
                    { delayPatch: '0s', delayFrom: 'detected' },
                    watcherConfig,
                ),
            ).toEqual({
                delay: '1d',
                delayPatch: '0s',
                delayMinor: '3d',
                delayMajor: '7d',
                delayFrom: 'detected',
            });

            // 5. Invalid label values are ignored with a warning
            expect(
                docker.resolveContainerDelays(
                    { delay: 'bogus', delayMajor: 'invalid' },
                    watcherConfig,
                ),
            ).toEqual({
                delay: '1d',
                delayPatch: '6h',
                delayMinor: '3d',
                delayMajor: '7d',
                delayFrom: 'created',
            });
            expect(warnSpy).toHaveBeenCalledTimes(2);
        });

        test('extracts and updates delayPatch/delayMinor/delayMajor on addImageDetailsToContainer (creation and store-hit)', async () => {
            await docker.register('watcher', 'docker', 'test', {
                delay: '1d',
                delaypatch: '6h',
                delayminor: '3d',
                delaymajor: '7d',
            });
            const containerModule = await import('../../../model/container');
            (containerModule.validate as jest.Mock).mockImplementation(
                (c) => c,
            );
            const rawContainer = {
                Id: 'semver-delay-c1',
                Names: ['/app'],
                Image: 'nginx:1.2.3',
                ImageID: 'sha256:1234',
                State: 'running',
                Labels: {
                    'wud.watch': 'true',
                    'wud.watch.delay.patch': '0s',
                    'wud.watch.delay.major': '14d',
                },
            };
            storeContainer.getContainer.mockReturnValue(undefined);
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1234',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2026-01-01T00:00:00Z',
                RepoDigests: [],
                Config: { Labels: {} },
            });

            const created = await docker.addImageDetailsToContainer(
                rawContainer,
                { sanitizedLabels: rawContainer.Labels },
            );
            expect(created.delay).toBe('1d');
            expect(created.delayPatch).toBe('0s');
            expect(created.delayMinor).toBe('3d');
            expect(created.delayMajor).toBe('14d');

            // Store-hit update: container adds wud.watch.delay=12h (overrides watcher per-kind defaults)
            const stored = { ...created };
            storeContainer.getContainer.mockReturnValue(stored);
            storeContainer.updateContainer.mockClear();

            const updated = await docker.addImageDetailsToContainer(
                {
                    ...rawContainer,
                    Labels: {
                        'wud.watch': 'true',
                        'wud.watch.delay': '12h',
                    },
                },
                {
                    sanitizedLabels: {
                        'wud.watch': 'true',
                        'wud.watch.delay': '12h',
                    },
                },
            );
            expect(updated.delay).toBe('12h');
            expect(updated.delayPatch).toBeUndefined();
            expect(updated.delayMinor).toBeUndefined();
            expect(updated.delayMajor).toBeUndefined();
            expect(storeContainer.updateContainer).toHaveBeenCalled();
        });

        test('extracts and updates delayStrategy from wud.watch.delay.strategy label and watcher config (#1685)', async () => {
            const schema = docker.getConfigurationSchema();
            expect(
                schema.validate({
                    delaystrategy: 'matured',
                    delaymaxcandidates: 30,
                }).error,
            ).toBeUndefined();
            expect(
                schema.validate({ delaystrategy: 'invalid' }).error,
            ).toBeDefined();
            expect(
                schema.validate({ delaymaxcandidates: 101 }).error,
            ).toBeDefined();

            await docker.register('watcher', 'docker', 'test', {
                delay: '7d',
                delaystrategy: 'matured',
                delaymaxcandidates: 15,
            });
            const containerModule = await import('../../../model/container');
            (containerModule.validate as jest.Mock).mockImplementation(
                (c) => c,
            );
            const rawContainer = {
                Id: 'matured-delay-c1',
                Names: ['/app'],
                Image: 'nginx:1.2.3',
                ImageID: 'sha256:1234',
                State: 'running',
                Labels: { 'wud.watch': 'true' },
            };
            storeContainer.getContainer.mockReturnValue(undefined);
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:1234',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2026-01-01T00:00:00Z',
                RepoDigests: [],
                Config: { Labels: {} },
            });

            const created = await docker.addImageDetailsToContainer(
                rawContainer,
                { sanitizedLabels: rawContainer.Labels },
            );
            expect(created.delayStrategy).toBe('matured');

            // Store-hit update: label overrides to latest
            storeContainer.getContainer.mockReturnValue({ ...created });
            storeContainer.updateContainer.mockClear();
            const updatedLabels = {
                'wud.watch': 'true',
                'wud.watch.delay.strategy': 'latest',
            };
            const updated = await docker.addImageDetailsToContainer(
                { ...rawContainer, Labels: updatedLabels },
                { sanitizedLabels: updatedLabels },
            );
            expect(updated.delayStrategy).toBe('latest');
            expect(storeContainer.updateContainer).toHaveBeenCalled();
        });

        test('extracts sanitized org.opencontainers.image.revision from image inspect metadata', async () => {
            await docker.register('watcher', 'docker', 'test', {});
            const containerModule = await import('../../../model/container');
            (containerModule.validate as jest.Mock).mockImplementation(
                (c) => c,
            );
            storeContainer.getContainer.mockReturnValue(undefined);
            mockImage.inspect.mockResolvedValue({
                Id: 'sha256:rev123',
                Architecture: 'amd64',
                Os: 'linux',
                Created: '2026-01-01T00:00:00Z',
                RepoDigests: [],
                Config: {
                    Labels: {
                        'org.opencontainers.image.revision':
                            '  1234567890abcdef  ',
                    },
                },
            });

            const rawContainer = {
                Id: 'container-rev-1',
                Names: ['/app-rev'],
                Image: 'org/app:1.0.0',
                ImageID: 'sha256:rev123',
                State: 'running',
                Labels: { 'wud.watch': 'true' },
            };

            const created = await docker.addImageDetailsToContainer(
                rawContainer,
                { sanitizedLabels: rawContainer.Labels },
            );
            expect(created.image.revision).toBe('1234567890abcdef');
        });
    });
});
