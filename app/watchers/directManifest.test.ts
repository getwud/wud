import pino from 'pino';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    HttpError,
    type HttpRequestOptions,
    httpRequest,
} from '../http/client';
import { validate } from '../model/container';
import { getState } from '../registry';
import Hub from '../registries/providers/hub/Hub';
import * as store from '../store/container';
import { closeDatabase, initDatabase } from '../store/db';
import Docker from './providers/docker/Docker';
import Swarm from './providers/swarm/Swarm';
import Nomad from './providers/nomad/Nomad';
import Kubernetes from './providers/kubernetes/Kubernetes';

jest.mock('@kubernetes/client-node', () => ({
    KubeConfig: jest.fn(),
    AppsV1Api: jest.fn(),
    CoreV1Api: jest.fn(),
    BatchV1Api: jest.fn(),
}));

jest.mock('../http/client', () => ({
    ...jest.requireActual('../http/client'),
    httpRequest: jest.fn(),
}));
jest.mock('../registry', () => {
    const { resolveRegistry, isRegistryRegistered } = jest.requireActual(
        '../registries/registryProvider',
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
jest.mock('../runtime/mode', () => ({ isOneshot: () => false }));
jest.mock('../event');
jest.mock('../prometheus/registry', () => ({
    getSummaryTags: () => ({ observe: () => {} }),
}));

const endpoint = 'https://registry-1.docker.io/v2';
const mediaType = 'application/vnd.oci.image.manifest.v1+json';
const imagePath = endpoint + '/library/example';
const id = 'manifest-acceptance';
const when = (time: string) => new Date('2026-02-02T' + time + ':00.000Z');
const hash = (bytes: Buffer, alg = 'sha256') =>
    alg + ':' + createHash(alg).update(bytes).digest('hex');

function manifest(
    version: string,
    created = '2026-01-02T00:00:00.000Z',
    architecture = 'amd64',
) {
    const config = {
        os: 'linux',
        architecture,
        created,
        config: {
            Labels: {
                'org.opencontainers.image.version': version,
                'fixture.build': version,
                'fixture.release': version + '-label',
            },
            Env: ['APP_VERSION=' + version, 'RELEASE=' + version + '-env'],
        },
    };
    const blob = hash(Buffer.from(JSON.stringify(config)));
    const document = {
        schemaVersion: 2,
        mediaType,
        config: {
            digest: blob,
            mediaType: 'application/vnd.oci.image.config.v1+json',
            size: Buffer.byteLength(JSON.stringify(config)),
        },
        layers: [],
    };
    const bytes = Buffer.from(JSON.stringify(document, null, 2) + '\n');
    return {
        document,
        bytes,
        blob,
        config,
        digest: hash(bytes),
        alternate: hash(bytes, 'sha512'),
    };
}

const installed = manifest('1.0.0');
const first = manifest('2.0.0');
const armLeaf = manifest('2.0.0', undefined, 'arm64');
const next = manifest('3.0.0', '2026-01-03T00:00:00.000Z');

type Scan = 'first' | 'conflict' | '503' | 'next' | 'installed' | 'index';
type Algorithm = 'sha256' | 'sha512';
type Manifest = ReturnType<typeof manifest>;
const digestFor = (item: Manifest, alg: Algorithm) =>
    alg === 'sha256' ? item.digest : item.alternate;

function transport({
    scan = 'first' as Scan,
    getAlgorithm = 'sha256' as Algorithm,
    headAlgorithm = 'sha256' as Algorithm,
    getHeaderless = false,
    headHeaderless = false,
    restricted = false,
    corruptConfig = false,
    semver = false,
    candidateIndex = false,
    aliasDigests = undefined as Record<string, string> | undefined,
    localManifestStatus = undefined as number | undefined,
    immutableHeadAlgorithm = undefined as Algorithm | undefined,
} = {}) {
    const remote =
        scan === 'next' ? next : scan === 'installed' ? installed : first;
    const calls: string[] = [];
    jest.mocked(httpRequest).mockImplementation(
        async (arg: HttpRequestOptions) => {
            const method = (arg.method ?? 'GET').toLowerCase();
            const { url } = arg;
            const reply = (data?: unknown, digest?: string) => ({
                status: 200,
                data,
                url,
                headers: new Headers(
                    digest ? { 'docker-content-digest': digest } : {},
                ),
            });
            const fail = (status: number): never => {
                throw new HttpError({
                    status,
                    statusText: 'Error',
                    headers: new Headers(),
                    data: undefined,
                    url,
                    method: arg.method ?? 'GET',
                });
            };
            if (url?.startsWith('https://auth.docker.io/token?'))
                return reply({ token: 'fixture-only' });
            if (!url?.startsWith(imagePath + '/'))
                throw new Error('Unexpected image request ' + url);
            const resource = url.slice(imagePath.length + 1);
            calls.push(method + ' ' + resource);
            if (aliasDigests && resource.startsWith('tags/list?')) {
                return reply({
                    name: 'library/example',
                    tags: [...Object.keys(aliasDigests), 'stable'],
                });
            }
            const aliasName = resource.replace(/^manifests\//, '');
            if (
                method === 'head' &&
                aliasDigests &&
                Object.hasOwn(aliasDigests, aliasName)
            ) {
                return reply(undefined, aliasDigests[aliasName]);
            }
            if (semver && resource.startsWith('tags/list?')) {
                return reply({ tags: ['1.0.0', '2.0.0'] });
            }
            if (
                method === 'get' &&
                ((scan === 'index' && resource === 'manifests/stable') ||
                    (candidateIndex && resource === 'manifests/2.0.0'))
            ) {
                const leaf = candidateIndex ? remote : installed;
                const index = {
                    schemaVersion: 2,
                    mediaType: 'application/vnd.oci.image.index.v1+json',
                    manifests: (candidateIndex ? [armLeaf, leaf] : [leaf]).map(
                        (child) => ({
                            digest: child.digest,
                            mediaType,
                            size: child.bytes.length,
                            platform: {
                                os: child.config.os,
                                architecture: child.config.architecture,
                            },
                        }),
                    ),
                };
                const raw = Buffer.from(JSON.stringify(index));
                return reply(
                    arg.responseType === 'buffer' ? raw : index,
                    hash(raw),
                );
            }
            for (const item of [installed, first, next, armLeaf]) {
                if (method === 'get' && resource === 'blobs/' + item.blob) {
                    const config = corruptConfig ? next.config : item.config;
                    return reply(
                        arg.responseType === 'buffer'
                            ? Buffer.from(JSON.stringify(config))
                            : config,
                    );
                }
            }
            if (!resource.startsWith('manifests/'))
                throw new Error('Unexpected request ' + resource);
            const reference = resource.slice('manifests/'.length);
            const target =
                reference === 'stable' || (semver && reference === '2.0.0');
            if (target && scan === '503') fail(503);
            if (
                localManifestStatus &&
                method === 'get' &&
                [installed.digest, installed.alternate].includes(reference)
            )
                fail(localManifestStatus);
            if (
                restricted &&
                reference === digestFor(remote, getAlgorithm) &&
                getAlgorithm !== headAlgorithm
            )
                fail(404);
            const item = target
                ? remote
                : [installed, first, next, armLeaf].find(
                      (value) =>
                          value.digest === reference ||
                          value.alternate === reference,
                  );
            if (!item) fail(404);
            if (method === 'head') {
                if (target && scan === 'conflict')
                    return reply(undefined, digestFor(next, headAlgorithm));
                return reply(
                    undefined,
                    headHeaderless
                        ? undefined
                        : digestFor(
                              item!,
                              target
                                  ? headAlgorithm
                                  : (immutableHeadAlgorithm ?? headAlgorithm),
                          ),
                );
            }
            return reply(
                arg.responseType === 'buffer' ? item!.bytes : item!.document,
                getHeaderless ? undefined : digestFor(item!, getAlgorithm),
            );
        },
    );
    return calls;
}

let folder: string;
let dbPath: string;
let hub: Hub;
let watcher: Docker;
function fixture(
    repo = installed.digest,
    cooldown = false,
    {
        source,
        imageId,
        imageVersion,
    }: {
        source?: string;
        imageId?: string;
        imageVersion?: string;
    } = {},
) {
    return validate({
        id,
        name: id,
        watcher: id,
        status: 'running',
        ...(cooldown ? { delay: '2h', delayFrom: 'detected' } : {}),
        labels: {
            'wud.watch.digest': 'true',
            'getwud.app/watch.digest': 'true',
            ...(source === undefined ? {} : { 'wud.version.source': source }),
        },
        image: {
            id: imageId ?? installed.blob,
            ...(imageVersion ? { version: imageVersion } : {}),
            registry: { name: 'hub.test', url: endpoint },
            name: 'library/example',
            tag: { value: 'stable', semver: false },
            digest: { watch: true, repo },
            os: 'linux',
            architecture: 'amd64',
        },
    });
}
function persisted() {
    closeDatabase();
    initDatabase(dbPath);
    return store.getContainer(id)!;
}

beforeEach(async () => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: when('10:00') });
    folder = mkdtempSync(join(tmpdir(), 'wud-direct-manifest-'));
    dbPath = join(folder, 'watcher.sqlite');
    initDatabase(dbPath);
    hub = (await new Hub().register('registry', 'hub', 'test', {})) as Hub;
    jest.mocked(getState).mockReturnValue({
        registry: { 'hub.test': hub },
        watcher: {},
        trigger: {},
        authentication: {},
    });
    watcher = new Docker();
    watcher.name = id;
});
afterEach(() => {
    closeDatabase();
    rmSync(folder, { recursive: true, force: true });
    jest.useRealTimers();
});

test.each([Docker, Swarm, Kubernetes, Nomad])(
    '%p keeps an ordinary registry confirmation failure visible without logging its authorization header',
    async (Provider) => {
        const records: string[] = [];
        const instance = new Provider();
        instance.name = id;
        instance.log = pino(
            { level: 'debug' },
            {
                write(line: string) {
                    records.push(line);
                },
            },
        );
        // The fixture advertises an alternate GET digest whose URL returns 404.
        const calls = transport({
            getAlgorithm: 'sha512',
            headAlgorithm: 'sha256',
            headHeaderless: true,
            restricted: true,
        });
        const report = await instance.watchContainer(fixture());
        expect(calls).toContain('get manifests/' + first.alternate);
        expect(report.container.error.message).toMatch(/404/);
        expect(report.container.updateAvailable).toBe(false);
        // Inspect Pino's serialized output, not just logger method arguments.
        expect(
            records.some((line) => line.includes('Bearer fixture-only')),
        ).toBe(false);
    },
);

describe.each([
    ['sha512', 'sha256'],
    ['sha256', 'sha512'],
] as const)('GET %s, HEAD %s', (getAlgorithm, headAlgorithm) => {
    const algorithms = { getAlgorithm, headAlgorithm, restricted: true };

    test('a verified GET matching the local digest remains visible; addressable mode still uses HEAD', async () => {
        const input = fixture(digestFor(installed, getAlgorithm));
        const calls = transport({ ...algorithms, scan: 'installed' });
        await watcher.watchContainer(input);
        const saved = persisted();
        expect(saved.error).toBeUndefined();
        expect(saved.updateAvailable).toBe(false);
        expect(saved.image.digest.value).toBe(
            digestFor(installed, getAlgorithm),
        );
        expect(saved.result?.digest).toBe(digestFor(installed, getAlgorithm));
        expect(calls).toEqual(['get manifests/stable']);

        const remote = await hub.getImageManifestDigest(input.image);
        expect(remote.digest).toBe(digestFor(installed, headAlgorithm));
        await expect(
            hub.getImageConfig(
                input.image,
                remote.digest!,
                remote.configDigest,
            ),
        ).resolves.toMatchObject({ version: '1.0.0' });
        await expect(
            hub.getImageConfig(input.image, remote.digest!),
        ).resolves.toMatchObject({ version: '1.0.0' });
        expect(calls).toContain(
            'get manifests/' + digestFor(installed, headAlgorithm),
        );
        expect(calls).not.toContain(
            'get manifests/' + digestFor(installed, getAlgorithm),
        );
        await expect(
            hub.getImageConfig(input.image, digestFor(installed, getAlgorithm)),
        ).rejects.toThrow(/404/);
    });

    test('new bytes keep the HEAD address with both config paths on a restricted registry', async () => {
        const input = fixture(digestFor(installed, getAlgorithm));
        const calls = transport(algorithms);
        const remote = await hub.getImageManifestDigest(input.image);
        expect(remote).toMatchObject({
            digest: digestFor(first, headAlgorithm),
            configDigest: first.blob,
            version: 2,
        });
        await expect(
            hub.getImageConfig(
                input.image,
                remote.digest!,
                remote.configDigest,
            ),
        ).resolves.toMatchObject({ version: '2.0.0' });
        expect(calls).not.toContain('get manifests/' + remote.digest);
        await expect(
            hub.getImageConfig(input.image, remote.digest!),
        ).resolves.toMatchObject({ version: '2.0.0' });
        expect(calls).toContain('get manifests/' + remote.digest);
        expect(calls).not.toContain(
            'get manifests/' + digestFor(first, getAlgorithm),
        );
        await expect(
            hub.getImageConfig(input.image, digestFor(first, getAlgorithm)),
        ).rejects.toThrow(/404/);
    });

    test('repeat and GET algorithm switch retain the same pending detection and deadline', async () => {
        const input = fixture(digestFor(installed, headAlgorithm), true);
        const watchTraces: string[][] = [];
        transport({ ...algorithms, getAlgorithm: headAlgorithm });
        await watcher.watchContainer(input);
        expect(persisted().result?.digest).toBe(
            digestFor(first, headAlgorithm),
        );
        for (const [time, algorithm] of [
            ['10:20', headAlgorithm],
            ['10:40', getAlgorithm],
            ['11:00', getAlgorithm],
        ] as const) {
            jest.setSystemTime(when(time));
            const calls = transport({ ...algorithms, getAlgorithm: algorithm });
            const report = await watcher.watchContainer(persisted());
            const saved = persisted();
            expect(saved.error).toBeUndefined();
            expect(saved.result?.digest).toBe(digestFor(first, headAlgorithm));
            expect(saved.result?.version).toBe('2.0.0');
            expect(saved.result?.detectedAt).toBe(when('10:00').toISOString());
            expect(saved.updateAvailable).toBe(false);
            expect(saved.coolingDownUntil).toBe(when('12:00').getTime());
            expect(report.changed).toBe(false);
            watchTraces.push(calls);
        }
        jest.setSystemTime(when('12:00'));
        transport(algorithms);
        const due = await watcher.watchContainer(persisted());
        expect(due.container.updateAvailable).toBe(true);
        expect(due.changed).toBe(true);
        for (const calls of watchTraces)
            expect(calls).toContain('head manifests/stable');
    });

    test('explicit immutable lookup verifies its requested bytes independently of either header', async () => {
        const input = fixture(digestFor(installed, getAlgorithm));
        const canonical = digestFor(first, headAlgorithm);
        const headers = { ...algorithms };
        const calls = transport(headers);
        const resolved = await hub.getImageManifestDigest(
            input.image,
            canonical,
        );
        expect(resolved).toEqual({
            digest: canonical,
            version: 2,
            configDigest: first.blob,
        });
        expect(calls).toEqual([
            'get manifests/' + canonical,
            'head manifests/' + canonical,
        ]);

        // HEAD without a digest does not replace the proven caller reference
        // with a valid but inaccessible GET-header alias.
        transport({ ...headers, headHeaderless: true });
        const headerless = await hub.getImageManifestDigest(
            input.image,
            canonical,
        );
        expect(headerless.digest).toBe(canonical);
        await expect(
            hub.getImageConfig(input.image, headerless.digest!),
        ).resolves.toMatchObject({ version: '2.0.0' });
    });

    test('valid GET plus another HEAD manifest cannot become a digest/config pair', async () => {
        const calls = transport({ ...algorithms, scan: 'conflict' });
        await watcher.watchContainer(fixture());
        const saved = persisted();
        expect(saved.error?.message).toMatch(/HEAD.*digest/i);
        expect(saved.result?.digest).toBeUndefined();
        expect(saved.updateAvailable).toBe(false);
        expect(calls).toEqual([
            'get manifests/stable',
            'head manifests/stable',
        ]);
    });
});

test.each([Docker, Swarm, Nomad, Kubernetes])(
    '%p publishes the installed digest verified by GET without a further registry lookup',
    async (Provider) => {
        const instance = new Provider();
        instance.name = id;
        const calls = transport({
            getAlgorithm: 'sha512',
            headAlgorithm: 'sha256',
            scan: 'installed',
            restricted: true,
        });
        const report = await instance.watchContainer(
            fixture(installed.alternate),
        );
        expect(report.container.error).toBeUndefined();
        expect(persisted().updateAvailable).toBe(false);
        expect(persisted().result?.digest).toBe(installed.alternate);
        expect(calls).toEqual(['get manifests/stable']);
    },
);

test('both headers absent: exact local proof may finish after HEAD, changed content raises a visible error', async () => {
    const calls = transport({
        getHeaderless: true,
        headHeaderless: true,
        scan: 'installed',
    });
    await watcher.watchContainer(fixture(installed.alternate));
    expect(persisted().result?.digest).toBeUndefined();
    expect(persisted().updateAvailable).toBe(false);
    expect(persisted().error).toBeUndefined();
    expect(calls).toEqual(['get manifests/stable', 'head manifests/stable']);
    transport({ getHeaderless: true, headHeaderless: true });
    await watcher.watchContainer(persisted());
    expect(persisted().error?.message).toMatch(/no verifiable digest/);
    expect(persisted().result?.digest).toBeUndefined();
});

test.each(['conflict', '503'] as const)(
    '%s preserves the last successful recommendation in SQLite during a registry error',
    async (scan) => {
        transport();
        await watcher.watchContainer(fixture());
        expect(persisted().updateAvailable).toBe(true);
        jest.setSystemTime(when('10:30'));
        transport({ scan });
        const failed = await watcher.watchContainer(persisted());
        expect(persisted().error?.message).toMatch(
            scan === '503' ? /503/ : /HEAD.*digest/i,
        );
        expect(persisted().result?.digest).toBe(first.digest);
        expect(persisted().updateAvailable).toBe(true);
        expect(failed.changed).toBe(false);
        jest.setSystemTime(when('11:00'));
        transport();
        await watcher.watchContainer(persisted());
        expect(persisted().error).toBeUndefined();
        expect(persisted().result?.digest).toBe(first.digest);
        expect(persisted().result?.detectedAt).toBe(
            when('10:00').toISOString(),
        );
    },
);

describe.each([
    { name: 'Docker', create: () => new Docker(), inspects: true },
    { name: 'Swarm', create: () => new Swarm(), inspects: false },
    { name: 'Nomad', create: () => new Nomad(), inspects: false },
    { name: 'Kubernetes', create: () => new Kubernetes(), inspects: false },
])('$name explicit image version', ({ create, inspects }) => {
    const source = 'env:APP_VERSION';

    test('keeps verified identity and required config lookup on unchanged bytes, then uses cache', async () => {
        const instance = create();
        instance.name = id;
        const input = fixture(installed.digest, false, {
            source,
            imageId: inspects
                ? installed.blob
                : 'docker.io/library/example@' + installed.digest,
            imageVersion: inspects ? '1.0.0' : undefined,
        });
        const cold = transport({ scan: 'installed' });
        await instance.watchContainer(input);
        const firstScan = persisted();
        expect(firstScan.error).toBeUndefined();
        expect(firstScan.updateAvailable).toBe(false);
        expect(firstScan.result).toMatchObject({
            digest: installed.digest,
            tag: 'stable',
            version: '1.0.0',
        });
        expect(firstScan.image.version).toBe('1.0.0');
        expect(cold).toEqual([
            'get manifests/stable',
            'head manifests/stable',
            ...(inspects ? [] : ['get blobs/' + installed.blob]),
        ]);

        const warm = transport({ scan: 'installed' });
        await instance.watchContainer(firstScan);
        const secondScan = persisted();
        expect(secondScan.result?.version).toBe('1.0.0');
        expect(secondScan.updateAvailable).toBe(false);
        expect(warm).toEqual(['get manifests/stable', 'head manifests/stable']);
    });

    test.each([
        ['sha512', 'sha256'],
        ['sha256', 'sha512'],
    ] as const)(
        'proven equality with GET %s and routable HEAD %s is not an update',
        async (getAlgorithm, headAlgorithm) => {
            const instance = create();
            instance.name = id;
            const local = digestFor(installed, getAlgorithm);
            const calls = transport({
                scan: 'installed',
                getAlgorithm,
                headAlgorithm,
                restricted: true,
            });
            await instance.watchContainer(
                fixture(local, false, {
                    source: 'label:fixture.build',
                    imageId: inspects
                        ? installed.blob
                        : 'docker.io/library/example@' + local,
                    imageVersion: inspects ? '1.0.0' : undefined,
                }),
            );
            const saved = persisted();
            const canonical = digestFor(installed, headAlgorithm);
            expect(saved.error).toBeUndefined();
            expect(saved.updateAvailable).toBe(false);
            expect(saved.image.digest.repo).toBe(local);
            expect(saved.image.digest.value).toBe(canonical);
            expect(saved.result?.digest).toBe(canonical);
            expect(calls.slice(0, 2)).toEqual([
                'get manifests/stable',
                'head manifests/stable',
            ]);
            // The SHA-256 pinned source may still need local config on orchestrators.
            const localLookup = 'get manifests/' + local;
            if (!inspects && getAlgorithm === 'sha256') {
                expect(calls).toContain(localLookup);
            } else {
                expect(calls).not.toContain(localLookup);
            }
        },
    );
});

test.each(['label:fixture.build', 'env:APP_VERSION'])(
    'a selected %s cannot publish metadata or an update for contradictory direct HEAD',
    async (source) => {
        const input = fixture(installed.digest, false, {
            source,
            imageVersion: '1.0.0',
        });
        const calls = transport({ scan: 'conflict' });
        await watcher.watchContainer(input);
        const saved = persisted();
        expect(saved.error?.message).toMatch(/HEAD.*digest/i);
        expect(saved.result?.digest).toBeUndefined();
        expect(saved.result?.version).toBeUndefined();
        expect(saved.updateAvailable).toBe(false);
        expect(calls).toEqual([
            'get manifests/stable',
            'head manifests/stable',
        ]);
    },
);

test('a corrupt selected config cannot provide version or build date but retains the verified digest', async () => {
    const calls = transport({ corruptConfig: true });
    const input = fixture(installed.digest, false, {
        source: 'env:APP_VERSION',
        imageVersion: '1.0.0',
    });
    await watcher.watchContainer(input);
    const saved = persisted();
    expect(saved.result?.digest).toBe(first.digest);
    expect(saved.result?.version).toBeUndefined();
    expect(saved.result?.created).toBeUndefined();
    expect(saved.updateAvailable).toBe(true);
    expect(calls).toContain('get blobs/' + first.blob);
});

test('missing RepoDigest retains the upstream no-digest guard for a mutable tag', async () => {
    const calls = transport();
    const input = fixture(installed.digest, false, {
        source: 'env:APP_VERSION',
    });
    delete input.image.digest.repo;
    await watcher.watchContainer(input);
    const saved = persisted();
    expect(saved.error).toBeUndefined();
    expect(saved.result?.digest).toBeUndefined();
    expect(saved.updateAvailable).toBe(false);
    expect(calls).toEqual([]);
});

test('local immutable manifest lookup distinguishes transient errors from absence (#1666)', async () => {
    const calls = transport({ localManifestStatus: 503 });
    await watcher.watchContainer(fixture());
    let saved = persisted();
    expect(saved.error?.message).toMatch(
        /Failed to resolve local manifest digest.*503/,
    );
    expect(saved.result?.digest).toBeUndefined();
    expect(saved.updateAvailable).toBe(false);
    expect(calls).toContain('get manifests/' + installed.digest);

    transport({ localManifestStatus: 404 });
    await watcher.watchContainer(saved);
    saved = persisted();
    expect(saved.error).toBeUndefined();
    expect(saved.result?.digest).toBe(first.digest);
    expect(saved.updateAvailable).toBe(true);
});

test.each([undefined, 'env:APP_VERSION'])(
    'the same SemVer candidate must refresh its version if its verified digest moves (source %s)',
    async (source) => {
        const input = fixture(installed.digest, false, {
            source,
            imageVersion: '1.0.0',
        });
        input.image.tag = { value: '1.0.0', semver: true };

        const firstCalls = transport({ semver: true });
        await watcher.watchContainer(input);
        let saved = persisted();
        expect(saved.updateAvailable).toBe(true);
        expect(saved.updateKind).toMatchObject({
            kind: 'tag',
            semverDiff: 'major',
        });
        expect(saved.result).toMatchObject({
            tag: '2.0.0',
            digest: first.digest,
            version: '2.0.0',
        });
        expect(firstCalls).toContain('head manifests/2.0.0');

        const nextCalls = transport({ semver: true, scan: 'next' });
        await watcher.watchContainer(saved);
        saved = persisted();
        expect(saved.updateAvailable).toBe(true);
        expect(saved.result).toMatchObject({
            tag: '2.0.0',
            digest: next.digest,
            version: '3.0.0',
        });
        expect(nextCalls).toContain('head manifests/2.0.0');
        expect(nextCalls).toContain('get blobs/' + next.blob);
    },
);

test('a selected pending update keeps its detection deadline across cached config and a rejected HEAD', async () => {
    const input = fixture(installed.digest, true, {
        source: 'label:fixture.build',
        imageVersion: '1.0.0',
    });
    transport();
    await watcher.watchContainer(input);
    let saved = persisted();
    expect(saved.result?.detectedAt).toBe(when('10:00').toISOString());
    expect(saved.result?.version).toBe('2.0.0');

    jest.setSystemTime(when('10:20'));
    const conflict = transport({ scan: 'conflict' });
    const report = await watcher.watchContainer(saved);
    saved = persisted();
    expect(saved.error?.message).toMatch(/HEAD.*digest/i);
    expect(saved.result).toMatchObject({
        digest: first.digest,
        version: '2.0.0',
        detectedAt: when('10:00').toISOString(),
    });
    expect(saved.updateAvailable).toBe(false);
    expect(report.changed).toBe(false);
    expect(conflict).toEqual(['get manifests/stable', 'head manifests/stable']);

    jest.setSystemTime(when('11:00'));
    const recovery = transport();
    await watcher.watchContainer(saved);
    saved = persisted();
    expect(saved.error).toBeUndefined();
    expect(saved.result?.digest).toBe(first.digest);
    expect(saved.result?.detectedAt).toBe(when('10:00').toISOString());
    expect(saved.coolingDownUntil).toBe(when('12:00').getTime());
    expect(recovery).not.toContain('get blobs/' + first.blob);
});

test('same installed leaf stays unchanged when the tag becomes an index and the installed digest is an alternate route', async () => {
    const input = fixture(installed.alternate);
    const calls = transport({ scan: 'index' });
    await watcher.watchContainer(input);
    const saved = persisted();
    expect(saved.error).toBeUndefined();
    expect(saved.updateAvailable).toBe(false);
    expect(saved.image.digest.repo).toBe(installed.alternate);
    expect(saved.image.digest.value).toBe(installed.digest);
    expect(saved.result?.digest).toBe(installed.digest);
    expect(calls).toEqual([
        'get manifests/stable',
        'head manifests/' + installed.digest,
        'get manifests/' + installed.alternate,
        'head manifests/' + installed.alternate,
    ]);
});

test.each([
    { name: 'Swarm', create: () => new Swarm() },
    { name: 'Kubernetes', create: () => new Kubernetes() },
    { name: 'Nomad', create: () => new Nomad() },
])(
    '$name preserves selected deployed version when equal remote bytes have no trusted target',
    async ({ create }) => {
        const instance = create();
        instance.name = id;
        const input = fixture(installed.digest, false, {
            source: 'env:APP_VERSION',
            imageId: 'docker.io/library/example@' + installed.digest,
        });
        const calls = transport({
            scan: 'installed',
            getAlgorithm: 'sha256',
            headAlgorithm: 'sha512',
            immutableHeadAlgorithm: 'sha256',
        });
        await instance.watchContainer(input);
        const saved = persisted();
        expect(saved.error).toBeUndefined();
        expect(saved.updateAvailable).toBe(false);
        expect(saved.result?.digest).toBe(installed.alternate);
        expect(saved.result?.version).toBeUndefined();
        expect(saved.image.version).toBe('1.0.0');
        expect(calls).toEqual([
            'get manifests/stable',
            'head manifests/stable',
            'get manifests/' + installed.digest,
            'head manifests/' + installed.digest,
            'get blobs/' + installed.blob,
        ]);
    },
);

describe.each([Docker, Swarm, Kubernetes, Nomad])(
    '%p SemVer candidate cache',
    (Provider) => {
        test.each([
            [undefined, ''],
            ['label:fixture.release', '-label'],
            ['env:RELEASE', '-env'],
        ] as const)(
            'refreshes build metadata when the platform manifest of a SemVer candidate changes (source %s)',
            async (source, suffix) => {
                const instance = new Provider();
                instance.name = id;
                const input = fixture();
                input.image.tag = { value: '1.0.0', semver: true };
                input.image.digest.watch = false;
                input.labels = source ? { 'wud.version.source': source } : {};
                // Cluster watchers cannot infer their deployed platform from an index.
                // With an explicit selector they may use the date, but not the version.
                const expectedVersion = (version: string) =>
                    !source || Provider === Docker
                        ? version + suffix
                        : undefined;
                const index = { semver: true, candidateIndex: true };

                const cold = transport(index);
                await instance.watchContainer(input);
                const initial = persisted();
                expect(initial.error).toBeUndefined();
                expect(initial.result).toMatchObject({
                    tag: '2.0.0',
                    digest: first.digest,
                    created: first.config.created,
                    version: expectedVersion('2.0.0'),
                });
                expect(cold).toContain('get blobs/' + first.blob);

                const moved = transport({ ...index, scan: 'next' });
                await instance.watchContainer(initial);
                const changed = persisted();
                expect(changed.error).toBeUndefined();
                expect(changed.updateAvailable).toBe(true);
                expect(changed.result).toMatchObject({
                    tag: '2.0.0',
                    digest: next.digest,
                    created: next.config.created,
                    version: expectedVersion('3.0.0'),
                });
                expect(moved).toContain('get blobs/' + next.blob);

                const warm = transport({ ...index, scan: 'next' });
                await instance.watchContainer(changed);
                expect(persisted().result).toMatchObject({
                    digest: next.digest,
                    created: next.config.created,
                    version: expectedVersion('3.0.0'),
                });
                expect(
                    warm.filter((call) => call.startsWith('get blobs/')),
                ).toEqual([]);
            },
        );
    },
);

describe('resolving an installed direct manifest with existing SQLite history', () => {
    const linkPrefix = 'https://example.test/manifest/';

    beforeEach(async () => {
        // Shape written before the direct-manifest optimization: a concrete
        // remote digest is present, even when the image is already up to date.
        const input = fixture();
        input.image.digest.value = installed.digest;
        store.insertContainer({
            ...input,
            linkTemplate: linkPrefix + '${result.digest}',
            result: { tag: 'stable', digest: installed.digest },
        });
        expect(store.getContainerHistory(id)).toHaveLength(1);
        jest.setSystemTime(when('10:15'));
        transport({ scan: 'installed' });
        await watcher.watchContainer(persisted());
    });

    test('preserves the digest in the container list JSON', async () => {
        const { getContainers } = await import('../api/container');
        const json = jest.fn();
        getContainers({ query: {} }, { status: () => ({ json }) });
        const [item] = JSON.parse(JSON.stringify(json.mock.calls[0][0]));
        expect(item.result.digest).toBe(installed.digest);
    });

    test('does not append a NULL-digest history entry or restart detection', () => {
        persisted();
        expect(store.getContainerHistory(id)).toMatchObject([
            {
                digest: installed.digest,
                detectedAt: when('10:00').toISOString(),
            },
        ]);
    });

    test('keeps the digest available to link templates after reopening the database', () => {
        expect(persisted().result?.link).toBe(linkPrefix + installed.digest);
    });

    test('still prefers proven digest equality over tag fallback in the model', () => {
        const saved = persisted();
        // Make the two model branches observably different without altering
        // the database: a tag-only comparison would report a candidate here.
        saved.result!.tag = 'different-tag';
        expect(saved.updateAvailable).toBe(false);
    });
});

const aliasDigests: Record<string, string> = {
    'v1.7.0': installed.digest,
    '1.8.0': first.digest,
    '2.0.0': next.digest,
};
describe.each([Docker, Swarm, Kubernetes, Nomad])(
    '%p digest-verified SemVer aliases',
    (Provider) => {
        const build = () => {
            const instance = new Provider();
            instance.name = id;
            const input = fixture(installed.digest, false, {
                source: 'tag:semver',
                imageId:
                    Provider === Docker
                        ? installed.blob
                        : 'docker.io/library/example@' + installed.digest,
                imageVersion: 'stale',
            });
            return { instance, input };
        };
        test('verified tag versions select the proper by-kind cooldown on the persisted digest, including repeat and maturity', async () => {
            const { instance, input } = build();
            Object.assign(input, {
                delay: '5h',
                delayMinor: '30m',
                delayMajor: '90m',
                delayFrom: 'detected',
            });
            const cold = transport({ aliasDigests });
            await instance.watchContainer(input);
            let saved = persisted();
            expect(saved.error).toBeUndefined();
            expect(saved.image.version).toBe('1.7.0');
            expect(saved.result).toMatchObject({
                tag: 'stable',
                digest: first.digest,
                version: '1.8.0',
                detectedAt: when('10:00').toISOString(),
            });
            expect(saved.delayMinor).toBe('30m');
            expect(saved.delayMajor).toBe('90m');
            expect(saved.coolingDownUntil).toBe(when('10:30').getTime());
            expect(saved.updateAvailable).toBe(false);
            expect(cold.filter((v) => v.includes('tags/list?'))).toHaveLength(
                1,
            );
            for (const tag of Object.keys(aliasDigests))
                expect(cold).toContain('head manifests/' + tag);
            jest.setSystemTime(when('10:10'));
            const repeated = transport({ aliasDigests });
            await instance.watchContainer(saved);
            saved = persisted();
            expect(saved.result?.detectedAt).toBe(when('10:00').toISOString());
            expect(saved.coolingDownUntil).toBe(when('10:30').getTime());
            expect(repeated.some((v) => v.includes('tags/list?'))).toBe(false);
            jest.setSystemTime(when('10:30'));
            transport({ aliasDigests });
            await instance.watchContainer(saved);
            saved = persisted();
            expect(saved.updateAvailable).toBe(true);
            expect(saved.updateKind).toMatchObject({
                kind: 'digest',
                semverDiff: 'minor',
            });
            jest.setSystemTime(when('10:40'));
            transport({ scan: 'next', aliasDigests });
            await instance.watchContainer(saved);
            saved = persisted();
            expect(saved.result).toMatchObject({
                tag: 'stable',
                digest: next.digest,
                version: '2.0.0',
                detectedAt: when('10:40').toISOString(),
            });
            expect(saved.coolingDownUntil).toBe(when('12:10').getTime());
            expect(saved.updateAvailable).toBe(false);
        });
        test('preserves verified installed tag version if the same remote bytes publish an unqualified alternate digest', async () => {
            const { instance, input } = build();
            const calls = transport({
                scan: 'installed',
                getAlgorithm: 'sha256',
                headAlgorithm: 'sha512',
                immutableHeadAlgorithm: 'sha256',
                aliasDigests,
            });
            await instance.watchContainer(input);
            const saved = persisted();
            expect(saved.error).toBeUndefined();
            expect(saved.image.version).toBe('1.7.0');
            expect(saved.result?.version).toBeUndefined();
            expect(saved.result?.digest).toBe(installed.alternate);
            expect(saved.updateAvailable).toBe(false);
            expect(calls).toContain('get manifests/' + installed.digest);
        });
    },
);
