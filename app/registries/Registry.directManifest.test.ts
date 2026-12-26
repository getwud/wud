import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { type HttpRequestOptions, httpRequest } from '../http/client';
import type { ContainerImage } from '../model/container';
import log from '../log';
import Registry, { resolveCandidateTag } from './Registry';
import Hub from './providers/hub/Hub';
import Gcr from './providers/gcr/Gcr';
import Ghcr from './providers/ghcr/Ghcr';
import Custom from './providers/custom/Custom';

jest.mock('../http/client', () => {
    const actual = jest.requireActual('../http/client');
    return { ...actual, httpRequest: jest.fn() };
});
jest.mock('../prometheus/registry', () => ({
    getSummaryTags: () => ({ observe: () => {} }),
}));

const media = 'application/vnd.oci.image.manifest.v1+json';
const indexMedia = 'application/vnd.oci.image.index.v1+json';
const configMedia = 'application/vnd.oci.image.config.v1+json';
const hash = (bytes: Buffer, algorithm = 'sha256') =>
    algorithm + ':' + createHash(algorithm).update(bytes).digest('hex');
const image = {
    name: 'library/example',
    os: 'linux',
    architecture: 'amd64',
    tag: { value: 'stable', semver: false },
    registry: { name: 'hub.test', url: 'https://registry-1.docker.io/v2' },
} as ContainerImage;

function build(label: string, indent = 0) {
    const config = {
        created: '2026-01-01T00:00:00.000Z',
        config: { Labels: { 'org.opencontainers.image.version': label } },
    };
    const blob = hash(Buffer.from(JSON.stringify(config)));
    const document = {
        schemaVersion: 2,
        mediaType: media,
        config: { digest: blob, mediaType: configMedia },
        layers: [],
    };
    const bytes = Buffer.from(JSON.stringify(document, null, indent));
    return { bytes, digest: hash(bytes), blob, config };
}

const a = build('1.0.0', 2);
const b = build('2.0.0');
const docker = (() => {
    const document = JSON.parse(a.bytes.toString());
    document.mediaType = 'application/vnd.docker.distribution.manifest.v2+json';
    document.config.mediaType =
        'application/vnd.docker.container.image.v1+json';
    const bytes = Buffer.from(JSON.stringify(document));
    return { ...a, bytes, digest: hash(bytes) };
})();
type Options = {
    getHeader?: string | null;
    headHeader?: string | null;
    get?: { bytes: Buffer; digest: string };
    headError?: boolean;
    headStatus?: number;
    expectedAuth?: string;
    contentType?: string;
    status?: number;
    addressed?: Buffer | Error;
    binary?: (bytes: Buffer) => Buffer | ArrayBuffer | ArrayBufferView;
};
function transport({
    get = a,
    getHeader = get.digest,
    headHeader = get.digest,
    headError = false,
    headStatus = 200,
    expectedAuth = 'Bearer fixture-only',
    contentType = media,
    status = 200,
    addressed,
    binary = (bytes) => bytes,
}: Options = {}) {
    const counts = { manifestGet: 0, head: 0, configGet: 0, auth: 0, other: 0 };
    const answer = (
        request: HttpRequestOptions,
        body: Buffer,
        headers = {},
    ) => ({
        status,
        headers: new Headers(headers),
        url: request.url,
        data:
            request.responseType === 'buffer'
                ? binary(body)
                : JSON.parse(body.toString()),
    });
    jest.mocked(httpRequest).mockImplementation(
        async (arg: HttpRequestOptions) => {
            const method = (arg.method ?? 'GET').toLowerCase();
            const { url, headers } = arg;
            if (
                url?.startsWith('https://auth.docker.io/token?') ||
                url?.startsWith('https://gcr.io/v2/token?')
            ) {
                counts.auth++;
                expect(arg.responseType).not.toBe('buffer');
                return {
                    status: 200,
                    headers: new Headers(),
                    url,
                    data: { token: 'fixture-only' },
                };
            }
            if (
                url === 'https://registry.example.test/v2/' &&
                method === 'get'
            ) {
                counts.other++;
                return { status: 200, headers: new Headers(), url, data: {} };
            }
            expect(headers?.Authorization).toBe(expectedAuth);
            if (method === 'head' && url?.includes('/manifests/')) {
                counts.head++;
                if (headError) throw new Error('HTTP 503 during HEAD');
                return {
                    status: headStatus,
                    headers:
                        headHeader === null
                            ? {}
                            : { 'docker-content-digest': headHeader },
                };
            }
            if (method === 'get' && url?.includes('/manifests/')) {
                counts.manifestGet++;
                const exact = url.endsWith('/' + get.digest)
                    ? addressed
                    : undefined;
                if (exact instanceof Error) throw exact;
                return answer(arg, exact ?? get.bytes, {
                    ...(getHeader === null
                        ? {}
                        : { 'docker-content-digest': getHeader }),
                    'content-type': contentType,
                });
            }
            if (method === 'get' && url?.includes('/blobs/')) {
                counts.configGet++;
                const entry = [a, b].find(({ blob }) =>
                    url.endsWith('/' + blob),
                );
                if (!entry) throw new Error('Unplanned blob');
                expect(arg.responseType).toBe('json');
                return { status: 200, data: entry.config };
            }
            counts.other++;
            throw new Error('Unplanned request');
        },
    );
    return counts;
}

let hub: Hub;
beforeEach(async () => {
    jest.resetAllMocks();
    hub = await new Hub().register('registry', 'hub', 'test', {});
});

async function expectVersionA(
    registry: Registry = hub,
    source = image,
    expectedDigest = a.digest,
) {
    const result = await registry.getImageManifestDigest(source);
    expect(result).toMatchObject({
        version: 2,
        digest: expectedDigest,
        configDigest: a.blob,
    });
    expect(
        await registry.getImageConfig(
            source,
            result.digest,
            result.configDigest,
        ),
    ).toEqual({ version: '1.0.0', created: a.config.created });
}

function compareInstalled(provider: Registry, source: ContainerImage) {
    return provider.getImageManifestDigest(source, undefined, false, {
        compareInstalled: true,
    });
}

test.each(['sha256', 'sha512'])(
    'the installed %s identity is published when also advertised by GET',
    async (algorithm) => {
        const repo = hash(a.bytes, algorithm);
        const requests = transport({ getHeader: repo, headError: true });
        const result = await compareInstalled(hub, {
            ...image,
            digest: { watch: true, repo },
        });
        expect(result).toMatchObject({
            digest: repo,
            installedManifestMatch: true,
            configDigest: a.blob,
        });
        expect(requests.head).toBe(0);
    },
);

test.each([
    ['sha256', 'sha512'],
    ['sha512', 'sha256'],
])(
    'installed %s with alternate GET %s still uses the canonical HEAD route',
    async (localAlgorithm, getAlgorithm) => {
        const repo = hash(a.bytes, localAlgorithm);
        const requests = transport({
            getHeader: hash(a.bytes, getAlgorithm),
            headHeader: repo,
        });
        expect(
            await compareInstalled(hub, {
                ...image,
                digest: { watch: true, repo },
            }),
        ).toMatchObject({ digest: repo, installedManifestMatch: true });
        expect(requests).toMatchObject({ manifestGet: 1, head: 1 });
    },
);

// Exercise the adapter boundary, including the fallback confirmation request.
const padded = (bytes: Buffer) => {
    const data = new Uint8Array(bytes.length + 6).fill(0xff);
    data.set(bytes, 3);
    return data;
};
test.each([
    ['Buffer', (b: Buffer) => b],
    ['ArrayBuffer', (b: Buffer) => Uint8Array.from(b).buffer],
    ['Uint8Array slice', (b: Buffer) => padded(b).subarray(3, 3 + b.length)],
    [
        'DataView slice',
        (b: Buffer) => new DataView(padded(b).buffer, 3, b.length),
    ],
] as const)(
    'reads exactly the payload bytes of an adapter %s',
    async (_name, binary) => {
        for (const selectVersion of [false, true]) {
            const counts = transport({ binary, headHeader: null });
            const result = await hub.getImageManifestDigest(
                image,
                undefined,
                selectVersion,
            );
            expect(result).toMatchObject({
                digest: a.digest,
                configDigest: a.blob,
            });
            if (selectVersion)
                expect(result.versionTarget?.config.digest).toBe(a.blob);
            expect(counts).toMatchObject({ manifestGet: 2, head: 1 });
        }
    },
);

test('debug logs identify the resolved direct manifest without dumping its contents', async () => {
    const componentDebug = jest
        .spyOn(hub.log, 'debug')
        .mockImplementation(() => {});
    const globalDebug = jest.spyOn(log, 'debug').mockImplementation(() => {});
    try {
        const bytes = Buffer.from(
            JSON.stringify({
                ...JSON.parse(a.bytes.toString()),
                annotations: { note: 'fixture-private-value' },
            }),
        );
        const digest = hash(bytes);
        transport({ get: { bytes, digest } });
        await compareInstalled(hub, {
            ...image,
            digest: { watch: true, repo: digest },
        });
        expect(componentDebug).toHaveBeenCalledWith(
            expect.stringContaining(
                `Direct manifest resolved [digest=${digest}`,
            ),
        );
        expect(
            JSON.stringify([
                ...componentDebug.mock.calls,
                ...globalDebug.mock.calls,
            ]),
        ).not.toContain('fixture-private-value');
    } finally {
        componentDebug.mockRestore();
        globalDebug.mockRestore();
    }
});

test('retag A -> B rejects a conflicting HEAD even with a valid GET digest', async () => {
    const requests = transport({ headHeader: b.digest });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow(
        /HEAD digest does not match/,
    );
    expect(requests).toEqual({
        manifestGet: 1,
        head: 1,
        configGet: 0,
        auth: 2,
        other: 0,
    });
});

test('direct Docker distribution schema 2 uses the verified representation', async () => {
    const requests = transport({
        get: docker,
        contentType: 'application/vnd.docker.distribution.manifest.v2+json',
    });
    await expectVersionA(hub, image, docker.digest);
    expect(requests.head).toBe(1);
});

test.each([0, 2, 4])(
    'hashes stable GET bytes with JSON indentation %d',
    async (indent) => {
        const doc = build('1.0.0', indent);
        expect(JSON.parse(doc.bytes.toString())).toEqual(
            JSON.parse(a.bytes.toString()),
        );
        const requests = transport({ get: doc });
        await expectVersionA(hub, image, doc.digest);
        expect(requests.head).toBe(1);
    },
);

test.each([null, 'not-a-digest', b.digest, hash(build('1.0.0').bytes)])(
    'missing, malformed or wrong GET digest (%s) uses a matching HEAD and keeps metadata',
    async (getHeader) => {
        const requests = transport({ getHeader });
        await expectVersionA();
        expect(requests).toEqual({
            manifestGet: 1,
            head: 1,
            configGet: 1,
            auth: 3,
            other: 0,
        });
    },
);

test('rejects a conflicting HEAD during an unverified retag without fetching config', async () => {
    const requests = transport({ getHeader: null, headHeader: b.digest });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow(
        /HEAD digest does not match/,
    );
    expect(requests).toEqual({
        manifestGet: 1,
        head: 1,
        configGet: 0,
        auth: 2,
        other: 0,
    });
});

test('propagates a HEAD registry error only on the fallback path', async () => {
    transport({ getHeader: null, headError: true });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow('HTTP 503');
    transport({ headError: true });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow('HTTP 503');
});

test('two absent headers without local proof do not manufacture a remote address', async () => {
    const requests = transport({ getHeader: null, headHeader: null });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow(
        /no verifiable digest/,
    );
    expect(requests.head).toBe(1);
});

test('verify the advertised immutable route when HEAD omits its digest', async () => {
    const requests = transport({ headHeader: null, addressed: a.bytes });
    await expectVersionA();
    expect(requests.manifestGet).toBe(2);
    expect(httpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
            url: `${image.registry.url}/${image.name}/manifests/${a.digest}`,
            responseType: 'buffer',
        }),
    );
});

test.each([b.bytes, new Error('HTTP 404 during digest-addressed GET')])(
    'do not publish an unavailable or inconsistent GET digest address %#',
    async (addressed) => {
        const requests = transport({ headHeader: null, addressed });
        await expect(hub.getImageManifestDigest(image)).rejects.toThrow(
            addressed instanceof Error
                ? addressed.message
                : /fallback digest address/,
        );
        expect(requests).toMatchObject({
            manifestGet: 2,
            head: 1,
            configGet: 0,
        });
    },
);

test('verifies digest-addressed direct GETs independently of the GET header', async () => {
    const requests = transport({ getHeader: null, headHeader: null });
    await expect(
        hub.getImageManifestDigest(image, a.digest),
    ).resolves.toMatchObject({ digest: a.digest, configDigest: a.blob });
    expect(requests.head).toBe(1);
    transport({ headHeader: hash(a.bytes, 'sha512') });
    await expect(
        hub.getImageManifestDigest(image, a.digest),
    ).resolves.toMatchObject({
        digest: a.digest,
        comparisonDigest: hash(a.bytes, 'sha512'),
        configDigest: a.blob,
    });
    transport();
    await expect(hub.getImageManifestDigest(image, b.digest)).rejects.toThrow(
        /requested digest does not match/,
    );
});

test('does not accept an HTTP 206 response as a complete direct manifest', async () => {
    transport({ status: 206 });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow(/HTTP 200/);
});

test('does not accept an HTTP 204 response from fallback HEAD', async () => {
    transport({ getHeader: null, headStatus: 204 });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow(/HTTP 200/);
});

test('a different supported canonical algorithm still binds to the same bytes', async () => {
    const digest = hash(a.bytes, 'sha512');
    const requests = transport({ headHeader: digest });
    await expectVersionA(hub, image, digest);
    expect(requests.head).toBe(1);
});

test('unsupported GET digest algorithm does not bypass the fallback', async () => {
    const requests = transport({ getHeader: 'other:abcdef' });
    await expectVersionA();
    expect(requests.head).toBe(1);
});

test('a bad HEAD digest cannot be used even with a malformed GET header', async () => {
    transport({ getHeader: 'wrong', headHeader: 'not-a-digest' });
    await expect(hub.getImageManifestDigest(image)).rejects.toThrow(
        /HEAD digest does not match/,
    );
});

test('index path selects the same child and keeps the existing HEAD and root identity', async () => {
    const bytes = Buffer.from(
        JSON.stringify({
            schemaVersion: 2,
            mediaType: indexMedia,
            manifests: [
                {
                    digest: b.digest,
                    platform: { os: 'linux', architecture: 'arm64' },
                    mediaType: media,
                },
                {
                    digest: a.digest,
                    platform: { os: 'linux', architecture: 'amd64' },
                    mediaType: media,
                },
            ],
        }),
    );
    const digest = hash(bytes);
    const requests = transport({
        get: { bytes, digest },
        headHeader: a.digest,
        contentType: indexMedia,
    });
    expect(await hub.getImageManifestDigest(image)).toEqual({
        digest: a.digest,
        indexDigest: digest,
        version: 2,
    });
    expect(requests.head).toBe(1);
    expect(httpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
            method: 'HEAD',
            url:
                image.registry.url +
                '/' +
                image.name +
                '/manifests/' +
                a.digest,
        }),
    );
});

test('legacy schema v1 still reads history and does not issue HEAD', async () => {
    const bytes = Buffer.from(
        JSON.stringify({
            schemaVersion: 1,
            history: [
                {
                    v1Compatibility: JSON.stringify({
                        config: { Image: a.blob },
                        created: a.config.created,
                    }),
                },
            ],
        }),
    );
    const requests = transport({ get: { bytes, digest: hash(bytes) } });
    expect(await hub.getImageManifestDigest(image)).toEqual({
        version: 1,
        digest: a.blob,
        created: a.config.created,
    });
    expect(requests.head).toBe(0);
});

test('SemVer selection receives the coherent manifest result without changing the selected tag', async () => {
    transport();
    const target = { ...image, tag: { value: '0.9.0', semver: true } };
    expect(await resolveCandidateTag(hub, target, ['1.0.0'])).toEqual({
        tag: '1.0.0',
        remoteDigest: { version: 2, digest: a.digest, configDigest: a.blob },
    });
});

test('GHCR static Bearer, custom Basic and GCR token preserve transport and metadata', async () => {
    const ghcr = await new Ghcr().register('registry', 'ghcr', 'test', {
        username: 'test',
        token: 'sample',
    });
    const custom = await new Custom().register('registry', 'custom', 'test', {
        url: 'https://registry.example.test',
        login: 'test',
        password: 'pass',
    });
    const gcr = await new Gcr().register('registry', 'gcr', 'test', {
        clientemail: 'fixture@example.test',
        privatekey: 'unused-fixture',
    });
    const cases = [
        [ghcr, 'https://ghcr.io/v2', 'Bearer c2FtcGxl', 0, 0],
        [
            custom,
            'https://registry.example.test/v2',
            'Basic dGVzdDpwYXNz',
            0,
            2,
        ],
        [gcr, 'https://gcr.io/v2', 'Bearer fixture-only', 2, 0],
    ] as const;
    for (const [provider, url, expectedAuth, auth, other] of cases) {
        const source = { ...image, registry: { name: provider.getId(), url } };
        const fast = transport({ expectedAuth });
        const sourceWithProof = {
            ...source,
            digest: { watch: true, repo: a.digest },
        };
        expect(await compareInstalled(provider, sourceWithProof)).toEqual({
            version: 2,
            digest: a.digest,
            configDigest: a.blob,
            installedManifestMatch: true,
        });
        expect(
            (await provider.getImageConfig(source, a.digest, a.blob)).version,
        ).toBe('1.0.0');
        expect(fast).toEqual({
            manifestGet: 1,
            head: 0,
            configGet: 1,
            auth,
            other,
        });

        const fallback = transport({ expectedAuth, getHeader: null });
        await expectVersionA(provider, source);
        expect(fallback).toEqual({
            manifestGet: 1,
            head: 1,
            configGet: 1,
            auth: auth === 0 ? 0 : 3,
            other: other === 0 ? 0 : 3,
        });
    }
});

test('actual Node undici transport verifies the decompressed bytes, without reserializing JSON', async () => {
    const server = createServer((request, response) => {
        const body = gzipSync(a.bytes);
        response.writeHead(200, {
            'Content-Type': media,
            'Content-Encoding': 'gzip',
            'Content-Length': body.length,
            'Docker-Content-Digest': a.digest,
        });
        response.end(request.method === 'HEAD' ? undefined : body);
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    try {
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('No local listener');
        const url = `http://127.0.0.1:${address.port}/v2`;
        const actualHttpRequest =
            jest.requireActual<typeof import('../http/client')>(
                '../http/client',
            ).httpRequest;
        jest.mocked(httpRequest).mockImplementation((request) =>
            actualHttpRequest({
                ...request,
                proxy: false,
            }),
        );
        const registry = await new Registry().register(
            'registry',
            'test',
            'test',
            {},
        );
        expect(
            await registry.getImageManifestDigest({
                ...image,
                registry: { name: 'test.test', url },
            }),
        ).toMatchObject({ version: 2, digest: a.digest, configDigest: a.blob });
        expect(httpRequest).toHaveBeenCalledTimes(2);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});
