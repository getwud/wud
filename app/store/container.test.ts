import * as container from './container';
import * as event from '../event';
import { initDatabase, closeDatabase, getSqlite } from './db';
import { migrations } from './db/migrations';
import Registry from '../registries/Registry';
import { resolveCandidateConfig } from '../watchers/imageConfig';

jest.mock('../event');

describe('Container Store (SQLite)', () => {
    beforeEach(() => {
        closeDatabase();
        initDatabase(':memory:');
        jest.clearAllMocks();
    });

    afterAll(() => {
        closeDatabase();
    });

    const sampleContainer = {
        id: 'container-123456789',
        name: 'test',
        displayName: 'test',
        displayIcon: 'mdi:docker',
        status: 'running',
        watcher: 'docker-local',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'registry',
                url: 'https://hub.docker.com',
            },
            name: 'organization/image',
            tag: {
                value: '1.0.0',
                semver: true,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'amd64',
            os: 'linux',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '1.1.0',
        },
    };

    test('insertContainer should insert container and emit an event', () => {
        const spyEvent = jest.spyOn(event, 'emitContainerAdded');
        const inserted = container.insertContainer(sampleContainer);

        expect(inserted.id).toEqual(sampleContainer.id);
        expect(inserted.name).toEqual(sampleContainer.name);
        expect(spyEvent).toHaveBeenCalled();

        const fetched = container.getContainer(sampleContainer.id);
        expect(fetched).toBeDefined();
        expect(fetched?.name).toEqual(sampleContainer.name);
        expect(fetched?.image.tag.value).toEqual('1.0.0');
        expect(fetched?.result?.tag).toEqual('1.1.0');
        expect(fetched?.updateAvailable).toBe(true);
    });

    test('updateContainer should update container, record history and emit an event', () => {
        container.insertContainer(sampleContainer);

        const spyEvent = jest.spyOn(event, 'emitContainerUpdated');
        const updatedPayload = {
            ...sampleContainer,
            name: 'updated-name',
            result: {
                tag: '1.2.0',
            },
        };

        const updated = container.updateContainer(updatedPayload);
        expect(updated.name).toEqual('updated-name');
        expect(spyEvent).toHaveBeenCalled();

        const fetched = container.getContainer(sampleContainer.id);
        expect(fetched?.name).toEqual('updated-name');
        expect(fetched?.result?.tag).toEqual('1.2.0');

        const history = container.getContainerHistory(sampleContainer.id);
        expect(history.length).toBe(2);
        expect(history[0].tag).toBe('1.2.0');
        expect(history[1].tag).toBe('1.1.0');
    });

    test('clear selected versions on an unchanged digest when the selector changes or is removed', () => {
        const original = {
            ...sampleContainer,
            labels: { 'wud.version.source': 'env:VERSION' },
            image: {
                ...sampleContainer.image,
                version: '1.0.0',
                digest: { watch: true, value: 'old' },
            },
            result: { tag: '1.0.0', digest: 'new', version: '1.1.0' },
        };
        container.insertContainer(original);
        expect(container.getContainer(original.id).updateKind.semverDiff).toBe(
            'minor',
        );
        for (const labels of [
            { 'wud.version.source': 'label:missing' },
            undefined,
        ]) {
            container.updateContainer({
                ...original,
                labels,
                image: { ...original.image, version: undefined },
                result: { ...original.result, version: undefined },
            });
            const stored = container.getContainer(original.id);
            expect(stored.image.version).toBeUndefined();
            expect(stored.result.version).toBeUndefined();
            expect(stored.labels).toEqual(labels);
            expect(stored.updateAvailable).toBe(true);
            expect(stored.updateKind.semverDiff).toBeUndefined();
            expect(container.getContainerHistory(original.id)).toHaveLength(1);
        }
    });

    test('retry an unchanged digest after a source change and a failed config lookup', async () => {
        const digest = 'sha256:' + 'a'.repeat(64);
        const old = container.insertContainer({
            ...sampleContainer,
            labels: { 'wud.version.source': 'env:OLD' },
            result: {
                tag: '1.1.0',
                digest,
                version: '1.1.0',
                created: '2026-01-01T00:00:00.000Z',
            },
        });
        const provider = new Registry();
        const lookup = jest
            .spyOn(provider, 'getImageConfig')
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({ version: '2.0.0' });
        const check = async () => {
            const current = container.getContainer(old.id);
            current.labels = { 'wud.version.source': 'label:build' };
            current.result = { tag: '1.1.0', digest };
            await resolveCandidateConfig({
                registryProvider: provider,
                container: current,
                candidateTag: current.result.tag,
                candidateRemoteDigest: {
                    digest,
                    versionTarget: {
                        config: {
                            mediaType:
                                'application/vnd.oci.image.config.v1+json',
                            digest,
                        },
                    },
                },
                result: current.result,
            });
            container.updateContainer(current);
            return container.getContainer(old.id);
        };
        const missed = await check();
        expect(missed.result.version).toBeUndefined();
        expect(missed.result.created).toEqual(old.result.created);
        expect((await check()).result.version).toBe('2.0.0');
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    test('updateContainer should clear persisted tag filters', () => {
        container.insertContainer({
            ...sampleContainer,
            includeTags: '^18$',
            excludeTags: '-upgrade$',
        });

        container.updateContainer(sampleContainer);

        const fetched = container.getContainer(sampleContainer.id);
        expect(fetched?.includeTags).toBeUndefined();
        expect(fetched?.excludeTags).toBeUndefined();
    });

    test('updateContainer should pass the previous container version to the event', () => {
        container.insertContainer(sampleContainer);

        const spyEvent = jest.spyOn(event, 'emitContainerUpdated');
        container.updateContainer({ ...sampleContainer, name: 'renamed' });

        expect(spyEvent).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'renamed' }),
            expect.objectContaining({ name: 'test' }),
        );
    });

    test('updateContainer with same result should touch timestamp without duplicating history', () => {
        container.insertContainer(sampleContainer);

        container.updateContainer({
            ...sampleContainer,
        });

        const history = container.getContainerHistory(sampleContainer.id);
        expect(history.length).toBe(1);
    });

    test('getContainers should return all containers sorted by watcher, name, and image tag', () => {
        container.insertContainer({
            ...sampleContainer,
            id: 'c3',
            name: 'container3',
        });
        container.insertContainer({
            ...sampleContainer,
            id: 'c1',
            name: 'container1',
        });
        container.insertContainer({
            ...sampleContainer,
            id: 'c2',
            name: 'container2',
        });

        const results = container.getContainers();
        expect(results.length).toBe(3);
        expect(results[0].name).toEqual('container1');
        expect(results[1].name).toEqual('container2');
        expect(results[2].name).toEqual('container3');
    });

    test('getContainers with filter query should filter containers', () => {
        container.insertContainer({
            ...sampleContainer,
            id: 'c1',
            name: 'target-name',
        });
        container.insertContainer({
            ...sampleContainer,
            id: 'c2',
            name: 'other-name',
        });

        const results = container.getContainers({ name: 'target-name' });
        expect(results.length).toBe(1);
        expect(results[0].id).toBe('c1');
    });

    test('getContainer should return undefined when not found', () => {
        const result = container.getContainer('non-existent-id');
        expect(result).toBeUndefined();
    });

    test('getContainers should filter by the installed image tag, not the update candidate', () => {
        container.insertContainer(sampleContainer);
        container.insertContainer({
            ...sampleContainer,
            id: 'other-tag',
            image: {
                ...sampleContainer.image,
                tag: { value: '2.0.0', semver: true },
            },
        });

        expect(
            container.getContainers({ tag: '1.0.0' }).map((c) => c.id),
        ).toEqual([sampleContainer.id]);
        expect(container.getContainers({ tag: '1.1.0' })).toEqual([]);
        expect(container.getContainers({ tag: 'missing' })).toEqual([]);
    });

    test('getContainers should combine image tag and existing query filters', () => {
        container.insertContainer(sampleContainer);
        container.insertContainer({
            ...sampleContainer,
            id: 'other-watcher',
            watcher: 'remote',
        });

        expect(
            container
                .getContainers({
                    tag: '1.0.0',
                    watcher: 'docker-local',
                    status: 'running',
                    updateAvailable: true,
                })
                .map((c) => c.id),
        ).toEqual([sampleContainer.id]);
        expect(
            container.getContainers({ tag: '1.0.0', status: 'exited' }),
        ).toEqual([]);
    });

    test('deleteContainer should delete container and emit an event', () => {
        container.insertContainer(sampleContainer);
        const spyEvent = jest.spyOn(event, 'emitContainerRemoved');

        container.deleteContainer(sampleContainer.id);

        expect(spyEvent).toHaveBeenCalled();
        expect(container.getContainer(sampleContainer.id)).toBeUndefined();
        expect(container.getContainerHistory(sampleContainer.id).length).toBe(
            0,
        );
    });

    test('insertContainer, updateContainer and getContainers should persist and filter by stack', () => {
        const stackContainer = {
            ...sampleContainer,
            id: 'stack-container-id',
            name: 'stack-container',
            stack: 'monitoring',
        };

        container.insertContainer(stackContainer);
        let stored = container.getContainer('stack-container-id');
        expect(stored?.stack).toBe('monitoring');

        // Filter by stack
        const filtered = container.getContainers({ stack: 'monitoring' });
        expect(filtered.length).toBe(1);
        expect(filtered[0].id).toBe('stack-container-id');

        // Update stack
        stackContainer.stack = 'observability';
        container.updateContainer(stackContainer);
        stored = container.getContainer('stack-container-id');
        expect(stored?.stack).toBe('observability');

        container.deleteContainer('stack-container-id');
    });

    test('getContainer and getContainers should restore updateAvailable and updateKind from history', () => {
        const updateContainerSample = {
            ...sampleContainer,
            id: 'container-update-kind',
            name: 'update-kind-test',
            updateAvailable: true,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '2.0.0',
                semverDiff: 'major',
            },
            result: {
                tag: '2.0.0',
            },
        };

        container.insertContainer(updateContainerSample);

        const fetched = container.getContainer('container-update-kind');
        expect(fetched).toBeDefined();
        expect(fetched?.updateAvailable).toBe(true);
        expect(fetched?.updateKind).toEqual({
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
            semverDiff: 'major',
        });

        const list = container.getContainers({ name: 'update-kind-test' });
        expect(list.length).toBe(1);
        expect(list[0].updateAvailable).toBe(true);
        expect(list[0].updateKind).toEqual({
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
            semverDiff: 'major',
        });
    });

    test('getContainers should filter by updateAvailable and combined query parameters', () => {
        const containerWithUpdate = {
            ...sampleContainer,
            id: 'c-with-update',
            name: 'c-with-update',
            watcher: 'docker-local',
            updateAvailable: true,
            result: {
                tag: '1.1.0',
            },
        };
        const containerNoUpdate = {
            ...sampleContainer,
            id: 'c-no-update',
            name: 'c-no-update',
            watcher: 'docker-local',
            updateAvailable: false,
            result: {
                tag: '1.0.0',
            },
        };
        const containerOtherWatcherWithUpdate = {
            ...sampleContainer,
            id: 'c-other-watcher-with-update',
            name: 'c-other-watcher-with-update',
            watcher: 'docker-remote',
            updateAvailable: true,
            result: {
                tag: '2.0.0',
            },
        };

        container.insertContainer(containerWithUpdate);
        container.insertContainer(containerNoUpdate);
        container.insertContainer(containerOtherWatcherWithUpdate);

        // Filter only updateAvailable: true
        const withUpdateOnly = container.getContainers({
            updateAvailable: true,
        });
        expect(withUpdateOnly.map((c) => c.id).sort()).toEqual([
            'c-other-watcher-with-update',
            'c-with-update',
        ]);

        // Filter only updateAvailable: false
        const noUpdateOnly = container.getContainers({
            updateAvailable: false,
        });
        expect(noUpdateOnly.map((c) => c.id)).toEqual(['c-no-update']);

        // Combined filter watcher + updateAvailable: true
        const combined = container.getContainers({
            watcher: 'docker-local',
            updateAvailable: true,
        });
        expect(combined.map((c) => c.id)).toEqual(['c-with-update']);

        // Combined filter watcher + updateAvailable: false
        const combinedNoUpdate = container.getContainers({
            watcher: 'docker-local',
            updateAvailable: false,
        });
        expect(combinedNoUpdate.map((c) => c.id)).toEqual(['c-no-update']);

        // Non-matching filter
        const nonMatching = container.getContainers({
            watcher: 'docker-remote',
            updateAvailable: false,
        });
        expect(nonMatching).toEqual([]);
    });

    test('snoozeContainer should snooze update and emit emitContainerUpdated', () => {
        container.insertContainer(sampleContainer);
        const spyEvent = jest.spyOn(event, 'emitContainerUpdated');

        const until = Date.now() + 86400000;
        const snoozed = container.snoozeContainer(
            sampleContainer.id,
            '1.1.0',
            until,
        );

        expect(snoozed.snoozedVersion).toBe('1.1.0');
        expect(snoozed.snoozedUntil).toBe(until);
        expect(snoozed.isSnoozed).toBe(true);
        expect(snoozed.updateAvailable).toBe(false);
        expect(spyEvent).toHaveBeenCalled();

        const fetched = container.getContainer(sampleContainer.id);
        expect(fetched?.snoozedVersion).toBe('1.1.0');
        expect(fetched?.snoozedUntil).toBe(until);
        expect(fetched?.isSnoozed).toBe(true);
        expect(fetched?.updateAvailable).toBe(false);
    });

    test('unsnoozeContainer should unsnooze update and emit emitContainerUpdated', () => {
        container.insertContainer(sampleContainer);
        container.snoozeContainer(sampleContainer.id, '1.1.0');

        const spyEvent = jest.spyOn(event, 'emitContainerUpdated');
        const unsnoozed = container.unsnoozeContainer(sampleContainer.id);

        expect(unsnoozed.snoozedVersion).toBeUndefined();
        expect(unsnoozed.snoozedUntil).toBeUndefined();
        expect(unsnoozed.isSnoozed).toBe(false);
        expect(unsnoozed.updateAvailable).toBe(true);
        expect(spyEvent).toHaveBeenCalled();

        const fetched = container.getContainer(sampleContainer.id);
        expect(fetched?.snoozedVersion).toBeUndefined();
        expect(fetched?.isSnoozed).toBe(false);
        expect(fetched?.updateAvailable).toBe(true);
    });

    test('snoozeContainer and unsnoozeContainer should throw if container not found', () => {
        expect(() => container.snoozeContainer('unknown-id', '1.0.0')).toThrow(
            'Container unknown-id not found',
        );
        expect(() => container.unsnoozeContainer('unknown-id')).toThrow(
            'Container unknown-id not found',
        );
    });

    test('insertContainer and getContainer should preserve delay property and calculate cool-down', () => {
        const containerWithDelay = {
            ...sampleContainer,
            id: 'container-with-delay',
            delay: '2d',
            result: {
                tag: '2.0.0',
                created: new Date().toISOString(),
            },
        };

        container.insertContainer(containerWithDelay);

        const fetched = container.getContainer('container-with-delay');
        expect(fetched).toBeDefined();
        expect(fetched?.delay).toBe('2d');
        expect(fetched?.isCoolingDown).toBe(true);
        expect(fetched?.updateAvailable).toBe(false);
    });

    describe('cool-down from detection (delayFrom=detected)', () => {
        const detectedContainer = {
            ...sampleContainer,
            id: 'container-detected',
            delay: '7d',
            delayFrom: 'detected',
            result: {
                tag: '1.1.0',
                digest: 'sha256:aaa',
                created: '2020-01-01T00:00:00.000Z',
            },
        };

        afterEach(() => {
            jest.useRealTimers();
        });

        test('insertContainer should stamp detectedAt and hold the update', () => {
            jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
            const inserted = container.insertContainer(detectedContainer);
            expect(inserted.result?.detectedAt).toBe(
                '2026-12-01T10:00:00.000Z',
            );

            const fetched = container.getContainer('container-detected');
            expect(fetched?.delayFrom).toBe('detected');
            expect(fetched?.result?.detectedAt).toBe(
                '2026-12-01T10:00:00.000Z',
            );
            expect(fetched?.isCoolingDown).toBe(true);
            expect(fetched?.updateAvailable).toBe(false);
        });

        test('updateContainer with the same result should keep the first detectedAt', () => {
            jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
            container.insertContainer(detectedContainer);

            jest.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
            const updated = container.updateContainer({
                ...detectedContainer,
                result: { ...detectedContainer.result },
            });
            expect(updated.result?.detectedAt).toBe('2026-12-01T10:00:00.000Z');
            expect(updated.isCoolingDown).toBe(false);
            expect(updated.updateAvailable).toBe(true);
        });

        test('updateContainer with a new digest should restart detection', () => {
            jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
            container.insertContainer(detectedContainer);

            jest.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
            const updated = container.updateContainer({
                ...detectedContainer,
                result: { ...detectedContainer.result, digest: 'sha256:bbb' },
            });
            expect(updated.result?.detectedAt).toBe('2026-12-09T10:00:00.000Z');
            expect(updated.isCoolingDown).toBe(true);
            expect(updated.updateAvailable).toBe(false);
        });

        test('a failed check between two identical results should keep the first detectedAt', () => {
            jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
            container.insertContainer(detectedContainer);

            jest.setSystemTime(new Date('2026-12-03T10:00:00.000Z'));
            const failed = container.updateContainer({
                ...detectedContainer,
                result: { ...detectedContainer.result },
                error: { message: 'Too Many Requests' },
            });
            expect(failed.result?.detectedAt).toBe('2026-12-01T10:00:00.000Z');

            jest.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
            const recovered = container.updateContainer({
                ...detectedContainer,
                result: { ...detectedContainer.result },
            });
            expect(recovered.result?.detectedAt).toBe(
                '2026-12-01T10:00:00.000Z',
            );
            expect(recovered.isCoolingDown).toBe(false);
            expect(recovered.updateAvailable).toBe(true);
        });

        test('migration 0010_cooldown_from_detection backfills detected_at from checked_at as UTC ISO-8601', () => {
            const sqlite = getSqlite();
            const applied = sqlite
                .prepare('SELECT id, name FROM __wud_migrations WHERE id = 10')
                .get();
            expect(applied).toEqual({
                id: 10,
                name: '0010_cooldown_from_detection',
            });

            container.insertContainer(detectedContainer);
            sqlite
                .prepare(
                    "UPDATE container_results_history SET detected_at = NULL, checked_at = '2026-12-01 10:00:00' WHERE container_id = ?",
                )
                .run('container-detected');
            const migration = migrations.find((m) => m.id === 10);
            migration?.sql
                .filter((statement) => statement.startsWith('UPDATE'))
                .forEach((statement) => sqlite.exec(statement));

            expect(
                container.getContainer('container-detected')?.result
                    ?.detectedAt,
            ).toBe('2026-12-01T10:00:00.000Z');
        });

        test('updateContainer should stamp a stored result that predates detectedAt', () => {
            jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
            container.insertContainer(detectedContainer);
            getSqlite()
                .prepare(
                    'UPDATE container_results_history SET detected_at = NULL WHERE container_id = ?',
                )
                .run('container-detected');

            jest.setSystemTime(new Date('2026-12-05T10:00:00.000Z'));
            const updated = container.updateContainer({
                ...detectedContainer,
                result: { ...detectedContainer.result },
            });
            expect(updated.result?.detectedAt).toBe('2026-12-05T10:00:00.000Z');
            expect(
                container.getContainer('container-detected')?.result
                    ?.detectedAt,
            ).toBe('2026-12-05T10:00:00.000Z');
        });

        test('updateContainer should persist a changed delayFrom', () => {
            container.insertContainer(sampleContainer);
            container.updateContainer({
                ...sampleContainer,
                delayFrom: 'detected',
            });
            expect(container.getContainer(sampleContainer.id)?.delayFrom).toBe(
                'detected',
            );
        });
    });

    test('updateContainer should update delay property', () => {
        container.insertContainer(sampleContainer);

        const updated = container.updateContainer({
            ...sampleContainer,
            delay: '1w',
        });
        expect(updated.delay).toBe('1w');

        const fetched = container.getContainer(sampleContainer.id);
        expect(fetched?.delay).toBe('1w');
    });

    test('insertContainer should persist labels and getContainer should rehydrate them accurately', () => {
        const containerWithLabels = {
            ...sampleContainer,
            id: 'container-with-labels',
            labels: {
                'wud.watch': 'true',
                'com.docker.compose.project': 'my-stack',
            },
        };

        container.insertContainer(containerWithLabels);

        const fetched = container.getContainer('container-with-labels');
        expect(fetched).toBeDefined();
        expect(fetched?.labels).toEqual({
            'wud.watch': 'true',
            'com.docker.compose.project': 'my-stack',
        });
    });

    test('getContainers should return labels for containers that have them and undefined for those that do not', () => {
        const cWithoutLabels = {
            ...sampleContainer,
            id: 'c-without-labels',
            name: 'c-without',
        };
        const cWithLabels = {
            ...sampleContainer,
            id: 'c-with-labels',
            name: 'c-with',
            labels: {
                environment: 'production',
                team: 'core',
            },
        };

        container.insertContainer(cWithoutLabels);
        container.insertContainer(cWithLabels);

        const containers = container.getContainers();
        const foundWithout = containers.find(
            (c) => c.id === 'c-without-labels',
        );
        const foundWith = containers.find((c) => c.id === 'c-with-labels');

        expect(foundWithout).toBeDefined();
        expect(foundWithout?.labels).toBeUndefined();

        expect(foundWith).toBeDefined();
        expect(foundWith?.labels).toEqual({
            environment: 'production',
            team: 'core',
        });
    });

    test('updateContainer should update labels properly', () => {
        const initialContainer = {
            ...sampleContainer,
            id: 'container-update-labels',
            labels: {
                version: '1.0',
            },
        };

        container.insertContainer(initialContainer);

        const updated = container.updateContainer({
            ...initialContainer,
            labels: {
                version: '2.0',
                release: 'candidate',
            },
        });
        expect(updated.labels).toEqual({
            version: '2.0',
            release: 'candidate',
        });

        const fetched = container.getContainer('container-update-labels');
        expect(fetched?.labels).toEqual({
            version: '2.0',
            release: 'candidate',
        });
    });

    test('getContainers and getContainer should gracefully handle invalid documentationUrl in labels or corrupt DB rows without crashing', () => {
        const rawWithInvalidDoc = {
            ...sampleContainer,
            id: 'container-corrupt-doc',
            labels: {
                'wud.link.doc': 'not-a-valid-uri',
            },
        };

        expect(() =>
            container.insertContainer(rawWithInvalidDoc),
        ).not.toThrow();

        const fetched = container.getContainer('container-corrupt-doc');
        expect(fetched).toBeDefined();
        expect(fetched?.documentationUrl).toBeUndefined();

        const allContainers = container.getContainers();
        expect(
            allContainers.some((c) => c.id === 'container-corrupt-doc'),
        ).toBe(true);
    });

    test('cooldown transition in store should accurately reflect history and transition status (#1445)', async () => {
        const { hasTransitionedOutOfCooldown } =
            await import('../model/container');

        // 1. Insert container during cooldown (created 1 hour ago, delay 2 days)
        const initialCreated = new Date(Date.now() - 3600 * 1000).toISOString();
        const containerDuringCooldown = {
            ...sampleContainer,
            id: 'container-cooldown-transition',
            delay: '2d',
            result: {
                tag: '2.0.0',
                created: initialCreated,
            },
        };

        container.insertContainer(containerDuringCooldown);
        const inDb1 = container.getContainer('container-cooldown-transition');
        expect(inDb1).toBeDefined();
        expect(inDb1?.isCoolingDown).toBe(true);
        expect(inDb1?.updateAvailable).toBe(false);
        expect(inDb1?.persistedUpdateAvailable).toBe(false);
        expect(inDb1?.checkedAt).toBeDefined();

        // 2. Cooldown expires: remote created is shifted to 3 days ago
        const expiredCreated = new Date(
            Date.now() - 3 * 24 * 3600 * 1000,
        ).toISOString();
        const containerWithExpiredCooldown = {
            ...sampleContainer,
            id: 'container-cooldown-transition',
            delay: '2d',
            result: {
                tag: '2.0.0',
                created: expiredCreated,
            },
        };

        // When container in DB is checked against expired created:
        // Set the result in DB to the expired one (as if watcher discovered it 3 days ago)
        // With checkedAt from earlier (during cooldown)
        const containerInDbDuringCooldown = {
            ...inDb1,
            result: {
                tag: '2.0.0',
                created: expiredCreated,
            },
            // checkedAt was recorded during cooldown (e.g. 2.5 days ago)
            checkedAt: new Date(
                Date.now() - 2.5 * 24 * 3600 * 1000,
            ).toISOString(),
        };

        const validatedWithResult = (
            await import('../model/container')
        ).validate(containerWithExpiredCooldown);
        expect(validatedWithResult.isCoolingDown).toBe(false);
        expect(validatedWithResult.updateAvailable).toBe(true);

        expect(
            hasTransitionedOutOfCooldown(
                containerInDbDuringCooldown as any,
                validatedWithResult,
            ),
        ).toBe(true);

        // 3. Store updates the container with the new result
        container.updateContainer(validatedWithResult);

        // 4. On subsequent check, container in DB has updated checkedAt and updateAvailable: true
        const inDbAfterUpdate = container.getContainer(
            'container-cooldown-transition',
        );
        expect(inDbAfterUpdate?.persistedUpdateAvailable).toBe(true);
        expect(
            hasTransitionedOutOfCooldown(
                inDbAfterUpdate as any,
                validatedWithResult,
            ),
        ).toBe(false);
    });

    test('insertContainer and updateContainer should persist update candidates per kind', () => {
        const containerWithCandidates = {
            ...sampleContainer,
            id: 'container-candidates-store-test',
            result: {
                tag: '2024.12.1',
                candidates: { minor: '2024.12.1', patch: '2024.07.3' },
            },
        };

        container.insertContainer(containerWithCandidates);
        expect(
            container.getContainer('container-candidates-store-test')?.result
                ?.candidates,
        ).toEqual({ minor: '2024.12.1', patch: '2024.07.3' });

        // Same main result (touch path) with new candidates
        container.updateContainer({
            ...containerWithCandidates,
            result: {
                tag: '2024.12.1',
                candidates: { minor: '2024.12.1', patch: '2024.07.4' },
            },
        });
        expect(
            container.getContainer('container-candidates-store-test')?.result
                ?.candidates,
        ).toEqual({ minor: '2024.12.1', patch: '2024.07.4' });

        // Candidates disappear when no longer reported
        container.updateContainer({
            ...containerWithCandidates,
            result: { tag: '2024.12.1' },
        });
        expect(
            container.getContainer('container-candidates-store-test')?.result
                ?.candidates,
        ).toBeUndefined();
    });

    test('insertContainer and updateContainer should persist and retrieve version on image and result', () => {
        const containerWithVersion = {
            ...sampleContainer,
            id: 'container-version-store-test',
            image: {
                ...sampleContainer.image,
                version: '1.2.3',
            },
            result: {
                tag: 'latest',
                digest: 'sha256:new',
                version: '1.2.4',
            },
        };

        const inserted = container.insertContainer(containerWithVersion);
        expect(inserted.image.version).toBe('1.2.3');
        expect(inserted.result?.version).toBe('1.2.4');

        const fetched = container.getContainer('container-version-store-test');
        expect(fetched?.image.version).toBe('1.2.3');
        expect(fetched?.result?.version).toBe('1.2.4');

        const history = container.getContainerHistory(
            'container-version-store-test',
        );
        expect(history[0].version).toBe('1.2.4');

        // Update container with new version
        const updated = container.updateContainer({
            ...containerWithVersion,
            image: {
                ...containerWithVersion.image,
                version: '1.2.4',
            },
            result: {
                tag: 'latest',
                digest: 'sha256:newer',
                version: '2.0.0',
            },
        });
        expect(updated.image.version).toBe('1.2.4');
        expect(updated.result?.version).toBe('2.0.0');

        const fetchedUpdated = container.getContainer(
            'container-version-store-test',
        );
        expect(fetchedUpdated?.image.version).toBe('1.2.4');
        expect(fetchedUpdated?.result?.version).toBe('2.0.0');

        const historyUpdated = container.getContainerHistory(
            'container-version-store-test',
        );
        expect(historyUpdated.length).toBe(2);
        expect(historyUpdated[0].version).toBe('2.0.0');
    });

    test('insertContainer and updateContainer should persist and retrieve image.upstream (#664)', () => {
        const upstream = {
            ref: 'caddy',
            source: 'label',
            name: 'library/caddy',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            tag: '2.9.1-alpine',
        };
        const containerWithUpstream = {
            ...sampleContainer,
            id: 'container-upstream-store-test',
            image: {
                ...sampleContainer.image,
                upstream,
            },
        };

        const inserted = container.insertContainer(containerWithUpstream);
        expect(inserted.image.upstream).toEqual(upstream);

        const fetched = container.getContainer('container-upstream-store-test');
        expect(fetched?.image.upstream).toEqual(upstream);

        const updatedUpstream = {
            ...upstream,
            ref: 'caddy:2.9.2',
            tag: '2.9.2',
        };
        const updated = container.updateContainer({
            ...containerWithUpstream,
            image: {
                ...containerWithUpstream.image,
                upstream: updatedUpstream,
            },
        });
        expect(updated.image.upstream).toEqual(updatedUpstream);
        expect(
            container.getContainer('container-upstream-store-test')?.image
                .upstream,
        ).toEqual(updatedUpstream);

        // Removing the declaration clears the persisted value
        container.updateContainer({
            ...containerWithUpstream,
            image: { ...containerWithUpstream.image, upstream: undefined },
        });
        expect(
            container.getContainer('container-upstream-store-test')?.image
                .upstream,
        ).toBeUndefined();

        // The API shape keeps the field as well
        expect(
            container.completeContainerShapeForApi(inserted).image.upstream,
        ).toEqual(upstream);
    });

    test('insertContainer and getContainer preserve OCI-discovered upstreamUrl and documentationUrl across SQLite round-trip (#1620)', () => {
        const ociContainer = {
            ...sampleContainer,
            id: 'container-oci-links-roundtrip',
            image: {
                ...sampleContainer.image,
                name: 'getwud/wud',
            },
            labels: {
                'org.opencontainers.image.source':
                    'https://github.com/getwud/wud.git',
                'org.opencontainers.image.documentation':
                    'https://getwud.github.io/wud/',
            },
        };

        const inserted = container.insertContainer(ociContainer);
        expect(inserted.upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(inserted.documentationUrl).toBe('https://getwud.github.io/wud/');

        const fetched = container.getContainer('container-oci-links-roundtrip');
        expect(fetched).toBeDefined();
        expect(fetched?.upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(fetched?.documentationUrl).toBe('https://getwud.github.io/wud/');
        expect(fetched?.link).toBe('https://getwud.github.io/wud/');

        const apiShaped = container.completeContainerShapeForApi(inserted);
        expect(apiShaped.upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(apiShaped.documentationUrl).toBe(
            'https://getwud.github.io/wud/',
        );
    });

    describe('result.preloaded persistence & markContainerPreloaded (#1617)', () => {
        test('migration 0009_result_preloaded adds nullable preloaded column to container_results_history', () => {
            const sqlite = getSqlite();
            const applied = sqlite
                .prepare('SELECT id, name FROM __wud_migrations WHERE id = 9')
                .get() as { id: number; name: string } | undefined;
            expect(applied).toEqual({ id: 9, name: '0009_result_preloaded' });

            const columns = sqlite
                .prepare('PRAGMA table_info(container_results_history)')
                .all() as { name: string; type: string; notnull: number }[];
            const preloadedCol = columns.find((c) => c.name === 'preloaded');
            expect(preloadedCol).toBeDefined();
            expect(preloadedCol?.notnull).toBe(0);
        });

        test('markContainerPreloaded persists preloaded state and emits update only on change', () => {
            container.insertContainer(sampleContainer);
            jest.clearAllMocks();
            const spyEvent = jest.spyOn(event, 'emitContainerUpdated');

            // Initial mark true -> persists and emits
            const marked = container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                true,
            );
            expect(marked?.result?.preloaded).toBe(true);
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBe(true);
            expect(spyEvent).toHaveBeenCalledTimes(1);
            expect(spyEvent).toHaveBeenCalledWith(
                expect.objectContaining({
                    result: expect.objectContaining({ preloaded: true }),
                }),
                expect.objectContaining({
                    result: expect.objectContaining({ preloaded: undefined }),
                }),
            );

            // Idempotent mark true -> no duplicate event
            spyEvent.mockClear();
            const markedAgain = container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                true,
            );
            expect(markedAgain?.result?.preloaded).toBe(true);
            expect(spyEvent).not.toHaveBeenCalled();

            // Clear to false -> persists and emits
            const cleared = container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                false,
            );
            expect(cleared?.result?.preloaded).toBe(false);
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBe(false);
            expect(spyEvent).toHaveBeenCalledTimes(1);

            // Idempotent clear to false -> no duplicate event
            spyEvent.mockClear();
            container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                false,
            );
            expect(spyEvent).not.toHaveBeenCalled();
        });

        test('markContainerPreloaded refuses stale target, error row, missing id, or uninitialized DB', () => {
            container.insertContainer(sampleContainer);
            jest.clearAllMocks();
            const spyEvent = jest.spyOn(event, 'emitContainerUpdated');

            // Missing containerId
            expect(
                container.markContainerPreloaded(undefined, { tag: '1.1.0' }),
            ).toBeUndefined();

            // Unknown container
            expect(
                container.markContainerPreloaded('unknown-id', {
                    tag: '1.1.0',
                }),
            ).toBeUndefined();

            // Stale tag
            expect(
                container.markContainerPreloaded(sampleContainer.id, {
                    tag: '1.2.0',
                }),
            ).toBeUndefined();

            // Stale digest
            expect(
                container.markContainerPreloaded(sampleContainer.id, {
                    tag: '1.1.0',
                    digest: 'sha256:different',
                }),
            ).toBeUndefined();

            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBeUndefined();
            expect(spyEvent).not.toHaveBeenCalled();

            // Latest history row has error
            container.updateContainer({
                ...sampleContainer,
                result: undefined,
                error: { message: 'registry unreachable' },
            });
            spyEvent.mockClear();
            expect(
                container.markContainerPreloaded(sampleContainer.id, {}),
            ).toBeUndefined();
            expect(spyEvent).not.toHaveBeenCalled();

            // Uninitialized DB (one-shot / unit tests)
            closeDatabase();
            expect(
                container.markContainerPreloaded(sampleContainer.id, {
                    tag: '1.1.0',
                }),
            ).toBeUndefined();
        });

        test('updateContainer preserves preloaded across unchanged watch cycles and clears on changes', () => {
            const created = '2026-01-01T00:00:00.000Z';
            const withCreated = {
                ...sampleContainer,
                result: {
                    tag: '1.1.0',
                    created,
                },
            };
            container.insertContainer(withCreated);
            container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                true,
            );

            // Next watch cycle reports same candidate without preloaded field -> preserved
            const nextCycle = container.updateContainer({
                ...withCreated,
                result: { tag: '1.1.0', created },
            });
            expect(nextCycle.result?.preloaded).toBe(true);
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBe(true);

            // Result created timestamp changes (e.g. rebuild) -> cleared
            const rebuilt = container.updateContainer({
                ...withCreated,
                result: {
                    tag: '1.1.0',
                    created: '2026-01-02T00:00:00.000Z',
                },
            });
            expect(rebuilt.result?.preloaded).toBeUndefined();
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBeUndefined();

            // Mark preloaded again, then update image name -> cleared
            container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                true,
            );
            const renamedImage = container.updateContainer({
                ...withCreated,
                image: {
                    ...withCreated.image,
                    name: 'organization/other-image',
                },
                result: {
                    tag: '1.1.0',
                    created: '2026-01-02T00:00:00.000Z',
                },
            });
            expect(renamedImage.result?.preloaded).toBeUndefined();
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBeUndefined();

            // Mark preloaded again, then container upgrades so updateAvailable becomes false -> cleared
            container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                true,
            );
            const upgraded = container.updateContainer({
                ...withCreated,
                image: {
                    ...withCreated.image,
                    name: 'organization/other-image',
                    tag: { value: '1.1.0', semver: true },
                    created: '2026-01-02T00:00:00.000Z',
                },
                result: {
                    tag: '1.1.0',
                    created: '2026-01-02T00:00:00.000Z',
                },
            });
            expect(upgraded.updateAvailable).toBe(false);
            expect(upgraded.result?.preloaded).toBeUndefined();
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBeUndefined();

            // New candidate tag appends history without stale preloaded flag
            container.updateContainer({
                ...withCreated,
                image: {
                    ...withCreated.image,
                    name: 'organization/other-image',
                    tag: { value: '1.1.0', semver: true },
                    created: '2026-01-02T00:00:00.000Z',
                },
                result: {
                    tag: '1.2.0',
                },
            });
            expect(
                container.getContainer(sampleContainer.id)?.result?.preloaded,
            ).toBeUndefined();

            // Changing registry name or upstream ref clears preloaded
            container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.2.0' },
                true,
            );
            const changedRegistry = container.updateContainer({
                ...withCreated,
                image: {
                    ...withCreated.image,
                    name: 'organization/other-image',
                    registry: { name: 'ghcr', url: 'https://ghcr.io' },
                    tag: { value: '1.1.0', semver: true },
                    created: '2026-01-02T00:00:00.000Z',
                },
                result: {
                    tag: '1.2.0',
                },
            });
            expect(changedRegistry.result?.preloaded).toBeUndefined();
        });

        test('completeContainerShapeForApi preserves preloaded parity with store read-back', () => {
            const inserted = container.insertContainer(sampleContainer);
            const storedNonPreloaded = container.getContainer(
                sampleContainer.id,
            )!;
            const shapedNonPreloaded =
                container.completeContainerShapeForApi(inserted);
            expect(shapedNonPreloaded.result?.preloaded).toBeUndefined();
            expect(storedNonPreloaded.result?.preloaded).toBeUndefined();

            const preloaded = container.markContainerPreloaded(
                sampleContainer.id,
                { tag: '1.1.0' },
                true,
            )!;
            const shapedPreloaded =
                container.completeContainerShapeForApi(preloaded);
            expect(shapedPreloaded.result?.preloaded).toBe(true);
        });
    });

    describe('legacy invalid URL recovery on SQLite read-back', () => {
        test('drops invalid link and metadata URLs on SQLite read-back without failing', () => {
            container.insertContainer(sampleContainer);
            const sqlite = getSqlite();
            sqlite
                .prepare(
                    `UPDATE containers
                     SET link = ?,
                         link_template = ?,
                         labels = ?
                     WHERE id = ?`,
                )
                .run(
                    'javascript:alert(1)',
                    'javascript:alert(1)',
                    JSON.stringify({
                        'wud.link.doc':
                            'data:text/html,<script>alert(1)</script>',
                        'wud.link.changelog': 'vbscript:msgbox(1)',
                        'wud.link.upstream': 'file:///etc/passwd',
                    }),
                    sampleContainer.id,
                );

            const recovered = container.getContainer(sampleContainer.id);
            expect(recovered).toBeDefined();
            expect(recovered?.link).toBeUndefined();
            expect(recovered?.documentationUrl).toBeUndefined();
            expect(recovered?.changelogUrl).toBeUndefined();
            expect(recovered?.upstreamUrl).toBeUndefined();
        });

        test('strips link and linkTemplate in catch recovery when validation throws on legacy DB row', () => {
            container.insertContainer(sampleContainer);
            const sqlite = getSqlite();
            sqlite
                .prepare(
                    `UPDATE containers
                     SET link = ?,
                         link_template = ?
                     WHERE id = ?`,
                )
                .run('javascript:alert(1)', '', sampleContainer.id);

            const recovered = container.getContainer(sampleContainer.id);
            expect(recovered).toBeDefined();
            expect(recovered?.link).toBeUndefined();
            expect(recovered?.linkTemplate).toBeUndefined();
        });
    });

    describe('Per-SemVer-kind cool-down delays persistence (#1667)', () => {
        test('migration 0011_container_delay_semver is applied and adds delay_patch/minor/major columns', () => {
            const sqlite = getSqlite();
            const applied = sqlite
                .prepare('SELECT id, name FROM __wud_migrations WHERE id = 11')
                .get();
            expect(applied).toEqual({
                id: 11,
                name: '0011_container_delay_semver',
            });

            const columns = sqlite
                .prepare('PRAGMA table_info(containers)')
                .all() as { name: string }[];
            const columnNames = columns.map((c) => c.name);
            expect(columnNames).toEqual(
                expect.arrayContaining([
                    'delay_patch',
                    'delay_minor',
                    'delay_major',
                ]),
            );
        });

        test('insertContainer, getContainer, updateContainer, and clearing round-trip delayPatch/delayMinor/delayMajor', () => {
            const withDelays = {
                ...sampleContainer,
                id: 'container-semver-delays',
                delay: '1d',
                delayPatch: '0s',
                delayMinor: '3d',
                delayMajor: '7d',
            };
            container.insertContainer(withDelays);

            const fetched = container.getContainer('container-semver-delays');
            expect(fetched?.delay).toBe('1d');
            expect(fetched?.delayPatch).toBe('0s');
            expect(fetched?.delayMinor).toBe('3d');
            expect(fetched?.delayMajor).toBe('7d');

            // Update values
            container.updateContainer({
                ...withDelays,
                delayPatch: '6h',
                delayMinor: '2d',
                delayMajor: '14d',
            });
            const updated = container.getContainer('container-semver-delays');
            expect(updated?.delayPatch).toBe('6h');
            expect(updated?.delayMinor).toBe('2d');
            expect(updated?.delayMajor).toBe('14d');

            // Clear values (undefined -> NULL in SQLite)
            container.updateContainer({
                ...sampleContainer,
                id: 'container-semver-delays',
                delay: '1d',
            });
            const cleared = container.getContainer('container-semver-delays');
            expect(cleared?.delayPatch).toBeUndefined();
            expect(cleared?.delayMinor).toBeUndefined();
            expect(cleared?.delayMajor).toBeUndefined();
        });

        test('completeContainerShapeForApi preserves delayPatch, delayMinor, delayMajor', () => {
            const validated = container.completeContainerShapeForApi({
                ...sampleContainer,
                delay: '1d',
                delayPatch: '0s',
                delayMinor: '2d',
                delayMajor: '7d',
            } as any);
            expect(validated.delay).toBe('1d');
            expect(validated.delayPatch).toBe('0s');
            expect(validated.delayMinor).toBe('2d');
            expect(validated.delayMajor).toBe('7d');
        });
    });

    describe('delayStrategy persistence & migration 0012 (#1685)', () => {
        test('migration 0012_container_delay_strategy adds nullable delay_strategy column to containers', () => {
            const sqlite = getSqlite();
            const applied = sqlite
                .prepare('SELECT id, name FROM __wud_migrations WHERE id = 12')
                .get() as { id: number; name: string } | undefined;
            expect(applied).toEqual({
                id: 12,
                name: '0012_container_delay_strategy',
            });

            const columns = sqlite
                .prepare('PRAGMA table_info(containers)')
                .all() as { name: string; type: string; notnull: number }[];
            const col = columns.find((c) => c.name === 'delay_strategy');
            expect(col).toBeDefined();
            expect(col?.notnull).toBe(0);
        });

        test('insertContainer, getContainer, updateContainer, clearing, and completeContainerShapeForApi round-trip delayStrategy', () => {
            const withStrategy = {
                ...sampleContainer,
                id: 'container-delay-strategy',
                delay: '7d',
                delayStrategy: 'matured',
            };
            container.insertContainer(withStrategy);
            expect(
                container.getContainer('container-delay-strategy')
                    ?.delayStrategy,
            ).toBe('matured');

            container.updateContainer({
                ...withStrategy,
                delayStrategy: 'latest',
            });
            expect(
                container.getContainer('container-delay-strategy')
                    ?.delayStrategy,
            ).toBe('latest');

            container.updateContainer({
                ...sampleContainer,
                id: 'container-delay-strategy',
                delay: '7d',
            });
            expect(
                container.getContainer('container-delay-strategy')
                    ?.delayStrategy,
            ).toBeUndefined();

            const apiShaped = container.completeContainerShapeForApi({
                ...sampleContainer,
                delayStrategy: 'matured',
            } as any);
            expect(apiShaped.delayStrategy).toBe('matured');
        });

        test('persists image.revision and result.revision and supports limited formatted history', () => {
            const withRevision = {
                ...sampleContainer,
                id: 'container-revision',
                image: {
                    ...sampleContainer.image,
                    revision: 'aaaaaaa',
                },
                result: {
                    tag: '2.0.0',
                    revision: 'bbbbbbb',
                },
            };

            container.insertContainer(withRevision);
            const loaded = container.getContainer('container-revision');
            expect(loaded?.image.revision).toBe('aaaaaaa');
            expect(loaded?.result?.revision).toBe('bbbbbbb');

            // Update with new tag & revision appends a second history row
            container.updateContainer({
                ...withRevision,
                result: {
                    tag: '2.1.0',
                    revision: 'ccccccc',
                },
            });
            const updated = container.getContainer('container-revision');
            expect(updated?.result?.revision).toBe('ccccccc');

            const allHistory =
                container.getContainerHistory('container-revision');
            expect(allHistory).toHaveLength(2);

            const limited = container.getContainerHistory(
                'container-revision',
                1,
            );
            expect(limited).toHaveLength(1);
            const formatted = container.formatContainerHistoryRow(limited[0]);
            expect(formatted.tag).toBe('2.1.0');
            expect(formatted.revision).toBe('ccccccc');
            expect(formatted.checkedAt).toBeDefined();

            const apiShaped = container.completeContainerShapeForApi(
                updated as any,
            );
            expect(apiShaped.image.revision).toBe('aaaaaaa');
            expect(apiShaped.result?.revision).toBe('ccccccc');
        });
    });
});
