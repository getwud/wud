import {
    HttpError,
    type HttpRequestOptions,
    httpRequest,
} from '../../../http/client';
import Docker from './Docker';
import Swarm from '../swarm/Swarm';
import Kubernetes from '../kubernetes/Kubernetes';
import Nomad from '../nomad/Nomad';
import Hub from '../../../registries/providers/hub/Hub';
import { getState } from '../../../registry';
import * as store from '../../../store/container';
import { closeDatabase, initDatabase } from '../../../store/db';
import { validate } from '../../../model/container';
import { resolveLocalManifestDigest } from '../../localManifestDigest';

jest.mock('../../../http/client', () => ({
    ...jest.requireActual('../../../http/client'),
    httpRequest: jest.fn(),
}));
jest.mock('@kubernetes/client-node', () => ({
    KubeConfig: jest.fn(),
    AppsV1Api: jest.fn(),
    CoreV1Api: jest.fn(),
    BatchV1Api: jest.fn(),
}));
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
jest.mock('../../../runtime/mode', () => ({ isOneshot: () => false }));
jest.mock('../../../event');
jest.mock('../../../prometheus/registry', () => ({
    getSummaryTags: () => ({ observe: () => {} }),
}));

const endpoint = 'https://registry-1.docker.io/v2';
const imageType = 'application/vnd.oci.image.manifest.v1+json';
const indexType = 'application/vnd.oci.image.index.v1+json';
const sha = (digit: string) => 'sha256:' + digit.repeat(64);
const localIndex = sha('1');
const remoteIndex = sha('2');
const localLeaf = sha('3');
const remoteLeaf = sha('4');
const nextLeaf = sha('9');
const configDigest = sha('5');
const legacyDigest = sha('6');
const currentDate = '2026-01-01T00:00:00.000Z';
const newerDate = '2026-02-01T00:00:00.000Z';
const id = 'local-digest-test';

type Failure = '503' | '404' | 'head-404' | 'auth-404' | 'v1';
function mockRegistry({
    failure,
    newLeaf = localLeaf,
    newIndex = remoteIndex,
    semver = false,
    remoteV1 = false,
}: {
    failure?: Failure;
    newLeaf?: string;
    newIndex?: string;
    semver?: boolean;
    remoteV1?: boolean;
} = {}) {
    const requests: string[] = [];
    let authentications = 0;
    jest.mocked(httpRequest).mockImplementation(
        async (options: HttpRequestOptions) => {
            const method = (options.method ?? 'GET').toLowerCase();
            const { url } = options;
            function response(
                status: number,
                data?: object,
                headers: Record<string, string> = {},
            ) {
                if (options.responseType === 'buffer' && data)
                    data = Buffer.from(JSON.stringify(data));
                return {
                    status,
                    data,
                    headers: new Headers(headers),
                    url,
                };
            }
            function fail(status: number): never {
                throw new HttpError({
                    status,
                    statusText: 'Error',
                    headers: new Headers(),
                    data: undefined,
                    url,
                    method: options.method ?? 'GET',
                });
            }
            const schema1 = {
                schemaVersion: 1,
                history: [
                    {
                        v1Compatibility: JSON.stringify({
                            config: { Image: legacyDigest },
                            created: newerDate,
                        }),
                    },
                ],
            };
            if (url?.startsWith('https://auth.docker.io/token?')) {
                if (++authentications === 3 && failure === 'auth-404')
                    fail(404);
                return response(200, { token: 'test-only' });
            }
            const [part, ref] =
                url
                    ?.slice((endpoint + '/library/example/').length)
                    .split('/') ?? [];
            expect(url).toMatch(
                /^https:\/\/registry-1\.docker\.io\/v2\/library\/example\//,
            );
            requests.push(method + ' ' + part + '/' + ref);
            if (part === 'tags' && semver) {
                return response(200, { tags: ['1.0.0', '1.1.0'] });
            }
            if (part === 'blobs' && method === 'get' && ref === configDigest) {
                return response(200, { created: newerDate });
            }
            if (part === 'manifests' && method === 'get') {
                if (ref === 'stable' && remoteV1) return response(200, schema1);
                if (ref === localIndex) {
                    if (failure === '503') fail(503);
                    if (failure === '404') fail(404);
                    if (failure === 'v1') return response(200, schema1);
                }
                if (ref === 'stable' || ref === '1.1.0' || ref === localIndex) {
                    const local = ref === localIndex;
                    return response(
                        200,
                        {
                            schemaVersion: 2,
                            mediaType: indexType,
                            manifests: [
                                {
                                    digest: local ? localLeaf : newLeaf,
                                    mediaType: imageType,
                                    platform: {
                                        os: 'linux',
                                        architecture: 'amd64',
                                    },
                                },
                                {
                                    digest: sha(local ? '7' : '8'),
                                    mediaType: imageType,
                                    platform: {
                                        os: 'linux',
                                        architecture: 'arm64',
                                    },
                                },
                            ],
                        },
                        {
                            'docker-content-digest': local
                                ? localIndex
                                : newIndex,
                        },
                    );
                }
                if (ref === newLeaf) {
                    return response(200, {
                        schemaVersion: 2,
                        mediaType: imageType,
                        config: {
                            digest: configDigest,
                            mediaType:
                                'application/vnd.oci.image.config.v1+json',
                        },
                        layers: [],
                    });
                }
            }
            if (
                part === 'manifests' &&
                method === 'head' &&
                (ref === localLeaf || ref === newLeaf)
            ) {
                if (
                    failure === 'head-404' &&
                    requests.includes('get manifests/' + localIndex)
                )
                    fail(404);
                return response(200, undefined, {
                    'docker-content-digest': ref,
                });
            }
            throw new Error('Unplanned request: ' + method + ' ' + url);
        },
    );
    return requests;
}

function fixture({ repo = localIndex, semver = false } = {}) {
    return validate({
        id,
        name: id,
        watcher: id,
        status: 'running',
        labels: {
            'wud.watch.digest': 'true',
            'getwud.app/watch.digest': 'true',
        },
        image: {
            id: legacyDigest,
            registry: { name: 'hub.test', url: endpoint },
            name: 'library/example',
            tag: { value: semver ? '1.0.0' : 'stable', semver },
            digest: { watch: true, repo },
            created: currentDate,
            os: 'linux',
            architecture: 'amd64',
        },
    });
}

let hub: Hub;

beforeEach(async () => {
    jest.resetAllMocks();
    initDatabase(':memory:');
    hub = await new Hub().register('registry', 'hub', 'test', {});
    jest.mocked(getState).mockReturnValue({
        registry: { 'hub.test': hub },
        authentication: {},
        trigger: {},
        watcher: {},
    });
});
afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    closeDatabase();
});

describe.each([Docker, Swarm, Kubernetes, Nomad])('%p', (Provider) => {
    const watcher = () => {
        const instance = new Provider();
        instance.name = id;
        return instance;
    };

    test('a 503 on the local index is a visible error, not a digest or date update', async () => {
        const requests = mockRegistry({ failure: '503' });
        const report = await watcher().watchContainer(fixture());
        expect(report.container.updateAvailable).toBe(false);
        expect(report.container.updateKind.kind).toBe('unknown');
        expect(report.container.error?.message).toContain('HTTP 503');
        expect(store.getContainer(id)?.error).toEqual(report.container.error);
        expect(requests).toEqual([
            'get manifests/stable',
            'head manifests/' + localLeaf,
            'get manifests/' + localIndex,
        ]);
    });

    test('discard a stale saved recommendation and recover a real update on the next watch', async () => {
        const instance = watcher();
        mockRegistry({ newLeaf: remoteLeaf });
        expect(
            (await instance.watchContainer(fixture())).container
                .updateAvailable,
        ).toBe(true);
        const previous = store.getContainer(id)!;
        expect(previous.image.digest.value).toBe(localLeaf);
        expect(previous.result?.digest).toBe(remoteLeaf);

        mockRegistry({ failure: '503', newLeaf: remoteLeaf });
        const failed = await instance.watchContainer(previous);
        expect(failed.changed).toBe(false);
        expect(failed.container.error?.message).toContain('HTTP 503');
        const persisted = store.getContainer(id)!;
        expect(persisted.error).toEqual(failed.container.error);
        expect(persisted.updateAvailable).toBe(false);
        expect(persisted.updateKind.kind).toBe('unknown');
        expect(persisted.image.digest).toMatchObject({ repo: localIndex });
        expect(persisted.image.digest.value).toBeUndefined();
        expect(persisted.result?.digest).toBeUndefined();
        expect(persisted.result?.created).toBeUndefined();
        expect(store.getContainerHistory(id).map((row) => row.digest)).toEqual([
            null,
            remoteLeaf,
        ]);

        mockRegistry({ newLeaf: remoteLeaf });
        const recovered = await instance.watchContainer(persisted);
        expect(recovered.changed).toBe(true);
        expect(recovered.container.error).toBeUndefined();
        expect(recovered.container.updateKind).toMatchObject({
            kind: 'digest',
            localValue: localLeaf,
            remoteValue: remoteLeaf,
        });
        expect(store.getContainer(id)?.updateAvailable).toBe(true);
    });

    describe('cooldown from detection across a failed local comparison', () => {
        const firstSeen = '2026-02-02T10:00:00.000Z';
        const firstFailure = '2026-02-02T10:30:00.000Z';
        const recoveryTime = '2026-02-02T11:00:00.000Z';
        const originalDeadline = '2026-02-02T12:00:00.000Z';

        async function start() {
            jest.useFakeTimers();
            jest.setSystemTime(new Date(firstSeen));
            const instance = watcher();
            const image = fixture();
            image.delay = '2h';
            image.delayFrom = 'detected';
            mockRegistry({ newLeaf: remoteLeaf });
            const { container } = await instance.watchContainer(image);
            expect(container.result?.detectedAt).toBe(firstSeen);
            expect(container.isCoolingDown).toBe(true);
            expect(container.updateAvailable).toBe(false);
            expect(store.getContainer(id)?.result?.detectedAt).toBe(firstSeen);
            return () => instance.watchContainer(store.getContainer(id)!);
        }

        test.each(['503', 'missing'] as const)(
            'preserves the first detection for the same digest after %s',
            async (failure) => {
                const watchStored = await start();
                jest.setSystemTime(new Date(firstFailure));
                mockRegistry({
                    newLeaf: remoteLeaf,
                    failure: failure === '503' ? '503' : undefined,
                });
                if (failure === 'missing') {
                    const getManifest = hub.getImageManifestDigest.bind(hub);
                    jest.spyOn(
                        hub,
                        'getImageManifestDigest',
                    ).mockImplementation((image, digest) =>
                        digest === localIndex
                            ? Promise.resolve({ version: 2 })
                            : getManifest(image, digest),
                    );
                }

                for (let n = 0; n < 2; n++) {
                    const { container, changed } = await watchStored();
                    const expectedError =
                        failure === '503'
                            ? 'HTTP 503'
                            : 'missing platform manifest digest';
                    expect(changed).toBe(false);
                    expect(container.error?.message).toContain(expectedError);
                    const stored = store.getContainer(id)!;
                    expect(stored.error?.message).toContain(expectedError);
                    expect(stored.image.digest.value).toBeUndefined();
                    expect(stored.updateAvailable).toBe(false);
                    expect(stored.isCoolingDown).toBe(false);
                    expect(stored.updateKind.kind).toBe('unknown');
                }

                jest.restoreAllMocks();
                jest.setSystemTime(new Date(recoveryTime));
                mockRegistry({ newLeaf: remoteLeaf });
                const recovered = await watchStored();
                expect(recovered.container.error).toBeUndefined();
                expect(recovered.container.result?.detectedAt).toBe(firstSeen);
                expect(recovered.container.coolingDownUntil).toBe(
                    Date.parse(originalDeadline),
                );
                expect(recovered.container.isCoolingDown).toBe(true);
                expect(recovered.changed).toBe(false);
                expect(store.getContainer(id)?.result?.detectedAt).toBe(
                    firstSeen,
                );

                jest.setSystemTime(new Date(originalDeadline));
                const due = await watchStored();
                expect(due.container.updateAvailable).toBe(true);
                expect(due.container.updateKind.kind).toBe('digest');
                expect(store.getContainer(id)?.updateAvailable).toBe(true);
            },
        );

        test('starts a new cooldown only when a different digest can be compared', async () => {
            const watchStored = await start();
            jest.setSystemTime(new Date(firstFailure));
            mockRegistry({ newLeaf: nextLeaf, failure: '503' });
            const failed = await watchStored();
            expect(failed.container.error?.message).toContain('HTTP 503');
            expect(failed.container.updateAvailable).toBe(false);
            expect(failed.changed).toBe(false);

            jest.setSystemTime(new Date(recoveryTime));
            mockRegistry({ newLeaf: nextLeaf });
            const recovered = await watchStored();
            expect(recovered.container.error).toBeUndefined();
            expect(recovered.container.result?.digest).toBe(nextLeaf);
            expect(recovered.container.result?.detectedAt).toBe(recoveryTime);
            expect(store.getContainer(id)?.result?.detectedAt).toBe(
                recoveryTime,
            );
            jest.setSystemTime(new Date(originalDeadline));
            const atOldDeadline = await watchStored();
            expect(atOldDeadline.container.isCoolingDown).toBe(true);
            expect(atOldDeadline.container.updateAvailable).toBe(false);
        });

        test('does not recover a stale update if the remote platform matches the local one', async () => {
            const watchStored = await start();
            jest.setSystemTime(new Date(firstFailure));
            mockRegistry({ failure: '503' });
            const failed = await watchStored();
            expect(failed.container.error?.message).toContain('HTTP 503');
            expect(failed.container.updateAvailable).toBe(false);

            jest.setSystemTime(new Date(originalDeadline));
            mockRegistry();
            const recovered = await watchStored();
            expect(recovered.container.error).toBeUndefined();
            expect(recovered.container.image.digest.value).toBe(localLeaf);
            expect(recovered.container.result?.digest).toBe(localLeaf);
            expect(recovered.container.isCoolingDown).toBe(false);
            expect(recovered.container.updateAvailable).toBe(false);
            expect(recovered.changed).toBe(false);
            expect(store.getContainer(id)?.updateAvailable).toBe(false);
        });
    });

    test.each(['404', 'auth-404', 'head-404'] as const)(
        'only the immutable manifest GET can use a 404 fallback for tag aliases (%s)',
        async (failure) => {
            mockRegistry({ failure, newLeaf: remoteLeaf });
            const input = fixture();
            input.labels['wud.version.source'] = 'tag:semver';
            const { container } = await watcher().watchContainer(input);
            expect(container.updateAvailable).toBe(failure === '404');
            expect(container.image.version).toBeUndefined();
            if (failure === '404') {
                expect(container.image.digest.value).toBe(localIndex);
                expect(container.error).toBeUndefined();
            } else {
                expect(container.error?.message).toContain(
                    'Registry image metadata unavailable',
                );
            }
        },
    );

    test('a failed check clears saved aliases but preserves the prior detection and build dates', async () => {
        const input = fixture();
        input.labels['wud.version.source'] = 'tag:semver';
        input.image.version = '1.0.0';
        input.result = {
            tag: 'stable',
            digest: remoteLeaf,
            created: newerDate,
            version: '2.0.0',
        };
        store.insertContainer(input);
        const previous = store.getContainer(id)!;
        const { detectedAt } = previous.result;
        expect(previous.result.version).toBe('2.0.0');
        jest.spyOn(hub, 'getImageManifestDigest').mockRejectedValue(
            new Error('unavailable'),
        );
        const { container } = await watcher().watchContainer(previous);
        expect(container.error).toBeDefined();
        const stored = store.getContainer(id)!;
        expect(stored.image.version).toBeUndefined();
        expect(stored.result.version).toBeUndefined();
        expect(stored.result).toMatchObject({
            digest: remoteLeaf,
            created: newerDate,
            detectedAt,
        });
    });

    test('keep repo digest fallback for a 404 on the immutable manifest GET', async () => {
        mockRegistry({ failure: '404', newLeaf: remoteLeaf });
        const { container } = await watcher().watchContainer(fixture());
        expect(container.error).toBeUndefined();
        expect(container.updateAvailable).toBe(true);
        expect(container.updateKind).toMatchObject({
            kind: 'digest',
            localValue: localIndex,
            remoteValue: remoteLeaf,
        });
    });

    test.each(['head-404', 'auth-404', 'v1'] as const)(
        'do not mistake %s for a missing immutable manifest',
        async (failure) => {
            mockRegistry({
                failure,
                newLeaf: failure === 'head-404' ? remoteLeaf : localLeaf,
            });
            const { container } = await watcher().watchContainer(fixture());
            expect(container.updateAvailable).toBe(false);
            expect(container.error?.message).toMatch(
                /HTTP 404|incompatible manifest/,
            );
        },
    );

    test.each([localIndex, localLeaf])(
        'keeps the existing digest equality proof for %s without a local lookup',
        async (repo) => {
            const requests = mockRegistry({ newIndex: localIndex });
            const { container } = await watcher().watchContainer(
                fixture({ repo }),
            );
            expect(container.error).toBeUndefined();
            expect(container.updateAvailable).toBe(false);
            expect(requests).toEqual([
                'get manifests/stable',
                'head manifests/' + localLeaf,
            ]);
        },
    );

    test('an independently found SemVer candidate survives the digest lookup failure', async () => {
        mockRegistry({ failure: '503', semver: true, newLeaf: remoteLeaf });
        const { container } = await watcher().watchContainer(
            fixture({ semver: true }),
        );
        expect(container.error).toBeUndefined();
        expect(container.image.digest.value).toBeUndefined();
        expect(container.updateKind).toMatchObject({
            kind: 'tag',
            semverDiff: 'minor',
        });
        expect(container.updateAvailable).toBe(true);
    });

    test('a SemVer candidate keeps its creation-based cooldown after local resolution fails', async () => {
        mockRegistry({ failure: '503', semver: true, newLeaf: remoteLeaf });
        const now = jest
            .spyOn(Date, 'now')
            .mockReturnValue(Date.parse(newerDate));
        try {
            const image = fixture({ semver: true });
            image.delay = '1d';
            image.delayFrom = 'created';
            const { container } = await watcher().watchContainer(image);
            expect(container.error).toBeUndefined();
            expect(container.result?.created).toBe(newerDate);
            expect(container.isCoolingDown).toBe(true);
            expect(container.updateAvailable).toBe(false);
        } finally {
            now.mockRestore();
        }
    });

    test('preserves the legacy schema-1 comparison path', async () => {
        const requests = mockRegistry({ remoteV1: true });
        const { container } = await watcher().watchContainer(
            fixture({ repo: Provider === Docker ? localIndex : legacyDigest }),
        );
        expect(container.error).toBeUndefined();
        expect(container.image.digest.value).toBe(legacyDigest);
        expect(container.updateAvailable).toBe(false);
        expect(requests).toEqual(['get manifests/stable']);
    });
});

describe('resolveLocalManifestDigest', () => {
    test('returns resolved: false without calling registry when local repo digest is missing', async () => {
        const container = fixture();
        delete container.image.digest.repo;
        const getManifestSpy = jest.spyOn(hub, 'getImageManifestDigest');
        const log = {
            warn: jest.fn(),
        } as unknown as Parameters<typeof resolveLocalManifestDigest>[6];

        const resolution = await resolveLocalManifestDigest(
            hub,
            container,
            container.image,
            { digest: remoteLeaf, version: 2 },
            { tag: 'stable', digest: remoteLeaf },
            undefined,
            log,
        );

        expect(resolution).toEqual({ resolved: false });
        expect(container.image.digest.value).toBeUndefined();
        expect(getManifestSpy).not.toHaveBeenCalled();
        expect(log.warn).not.toHaveBeenCalled();
    });
});
