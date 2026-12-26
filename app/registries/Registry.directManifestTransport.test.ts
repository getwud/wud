import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
    HttpError,
    type HttpMethod,
    type HttpRequestOptions,
    httpHead,
    httpRequest,
} from '../http/client';
import type { ContainerImage, ContainerResult } from '../model/container';
import { validate } from '../model/container';
import { resolveLocalManifestDigest } from '../watchers/localManifestDigest';
import {
    CONFIG_LIMIT,
    MANIFEST_LIMIT,
    MissingManifestError,
} from './imageManifest';
import Custom from './providers/custom/Custom';

jest.mock('../http/client', () => {
    const actual = jest.requireActual('../http/client');
    return { ...actual, httpRequest: jest.fn() };
});
jest.mock('../store/container');

const request = jest.mocked(httpRequest);
const digest = (raw: Buffer) =>
    'sha256:' + createHash('sha256').update(raw).digest('hex');
const config = Buffer.from(
    JSON.stringify({
        os: 'linux',
        architecture: 'amd64',
        config: { Env: ['APP_VERSION=2.1.0'] },
    }),
);
const manifest = Buffer.from(
    JSON.stringify(
        {
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.manifest.v1+json',
            config: {
                mediaType: 'application/vnd.oci.image.config.v1+json',
                digest: digest(config),
                size: config.length,
            },
            layers: [],
        },
        null,
        2,
    ) + '\n',
);
const repo = digest(manifest);
const image: ContainerImage = {
    id: 'example',
    name: 'library/example',
    registry: { name: 'custom', url: 'https://registry.example/v2' },
    tag: { value: 'latest', semver: false },
    digest: { watch: true, repo },
    os: 'linux',
    architecture: 'amd64',
};
const registry = new Custom();
registry.configuration = { token: 'fixture' };
const manifestUrl = `${image.registry.url}/${image.name}/manifests/`;

beforeEach(() => {
    request.mockReset();
});

function manifestResponse() {
    const headers = new Headers({ 'docker-content-digest': repo });
    request.mockImplementationOnce(async (input: HttpRequestOptions) => ({
        status: 200,
        data:
            input.responseType === 'buffer'
                ? manifest
                : JSON.parse(manifest.toString()),
        headers,
        url: input.url,
    }));
}

test.each([false, true])(
    'direct manifest GET preserves provider auth and explicit transport bounds (selected: %p)',
    async (selected) => {
        manifestResponse();
        request.mockResolvedValueOnce({
            status: 200,
            data: Buffer.alloc(0),
            headers: { 'docker-content-digest': repo },
        });
        const result = await registry.getImageManifestDigest(
            image,
            undefined,
            selected,
        );
        expect(result.digest).toBe(repo);
        expect(request).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                url: manifestUrl + 'latest',
                responseType: 'buffer',
                headers: expect.objectContaining({
                    Authorization: 'Bearer fixture',
                }),
                ...(selected
                    ? { maxBytes: MANIFEST_LIMIT, timeout: 12000 }
                    : {}),
            }),
        );
        if (selected) {
            request.mockResolvedValueOnce({ data: config, status: 200 });
            const metadata = await registry.getImageConfig(
                image,
                result.digest,
                result.configDigest,
                { source: 'env:APP_VERSION', target: result.versionTarget },
            );
            expect(metadata.version).toBe('2.1.0');
            expect(request).toHaveBeenNthCalledWith(
                3,
                expect.objectContaining({
                    url: `${image.registry.url}/${image.name}/blobs/${digest(config)}`,
                    maxBytes: CONFIG_LIMIT,
                    timeout: 12000,
                    headers: expect.objectContaining({
                        Authorization: 'Bearer fixture',
                    }),
                }),
            );
        }
    },
);

test.each([
    [404, 'get', true],
    [503, 'get', false],
    [404, 'head', false],
] as const)(
    'ordinary local manifest resolution preserves digest-addressed GET error provenance (%i during %s)',
    async (status, method, useFallback) => {
        const current = validate({
            id: 'example',
            name: 'example',
            watcher: 'docker',
            image: { ...image, digest: { ...image.digest, value: repo } },
        });
        if (method === 'head') manifestResponse();
        request.mockRejectedValueOnce(
            new HttpError({
                status,
                statusText: 'Error',
                headers: new Headers(),
                data: undefined,
                url: manifestUrl + repo,
                method: method.toUpperCase() as HttpMethod,
            }),
        );
        const remote = { version: 2, digest: digest(config) };
        const result: ContainerResult = {
            tag: 'latest',
            digest: remote.digest,
        };
        const local = await resolveLocalManifestDigest(
            registry,
            current,
            image,
            remote,
            result,
            undefined,
            registry.log,
        );
        expect(local.resolved).toBe(useFallback);
        expect(current.image.digest.value).toBe(useFallback ? repo : undefined);
        if (!useFallback) {
            expect(current.error.message).toMatch(
                /Failed to resolve local manifest digest/,
            );
            expect(result.digest).toBeUndefined();
        }
        expect(request).toHaveBeenCalledTimes(method === 'head' ? 2 : 1);
    },
);

test.each(['get', 'head'] as const)(
    'explicit manifest lookup returns a sanitized error for %s',
    async (method) => {
        if (method === 'head') manifestResponse();
        request.mockRejectedValueOnce({
            message: 'private-test-value',
            config: { headers: { Authorization: 'private-test-value' } },
            response: { status: 503, data: 'private-test-value' },
        });
        try {
            await registry.getImageManifestDigest(image, repo, true);
            throw new Error('Expected the metadata lookup to fail');
        } catch (error: unknown) {
            expect(error).toEqual(
                new Error('Registry image metadata unavailable'),
            );
            expect(JSON.stringify(error)).not.toContain('private-test-value');
        }
    },
);

type DigestRoute =
    | 404
    | 429
    | 503
    | 'timeout'
    | 'different bytes'
    | 'same bytes'
    | 'missing digest header'
    | 'alternate digest header'
    | 'conflicting digest header';

async function withDigestRoute(
    route: DigestRoute,
    run: (
        source: ContainerImage,
        actual: typeof httpRequest,
        calls: string[],
    ) => Promise<void>,
) {
    const calls: string[] = [];
    const mediaType = 'application/vnd.oci.image.manifest.v1+json';
    const server = createServer((req, res) => {
        const ref = req.url?.split('/').pop();
        calls.push(`${req.method} ${ref}`);
        res.setHeader('content-type', mediaType);
        if (ref === 'latest' && req.method === 'HEAD') return res.end();
        if (ref !== 'latest' && ref !== repo) {
            res.writeHead(404).end();
            return;
        }
        res.setHeader('docker-content-digest', repo);
        if (ref === 'latest' || req.method === 'HEAD') {
            res.end(req.method === 'HEAD' ? undefined : manifest);
        } else if (typeof route === 'number') {
            // Defer 429 immediately rather than sleeping or retrying in this fixture.
            res.writeHead(route, { 'retry-after': '120' }).end();
        } else if (route !== 'timeout') {
            if (route === 'missing digest header') {
                res.removeHeader('docker-content-digest');
            } else if (route === 'alternate digest header') {
                res.setHeader(
                    'docker-content-digest',
                    'sha512:' +
                        createHash('sha512').update(manifest).digest('hex'),
                );
            } else if (route === 'conflicting digest header') {
                res.setHeader(
                    'docker-content-digest',
                    digest(Buffer.from('{}')),
                );
            }
            res.end(route === 'different bytes' ? Buffer.from('{}') : manifest);
        }
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const { port } = server.address() as AddressInfo;
        const source = {
            ...image,
            registry: { name: 'custom', url: `http://127.0.0.1:${port}/v2` },
        };
        const actual =
            jest.requireActual<typeof import('../http/client')>(
                '../http/client',
            ).httpRequest;
        request.mockImplementation((options: HttpRequestOptions) => {
            return actual({
                ...options,
                proxy: false,
                // Exercise the real transport timeout, without a 12s test.
                ...(route === 'timeout' && options.url?.endsWith(repo)
                    ? { timeout: 50 }
                    : {}),
            });
        });
        await run(source, actual, calls);
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

describe.each([false, true])(
    'digest address HTTP errors (explicit version: %p)',
    (explicit) => {
        test.each([404, 429, 503, 'timeout'] as const)('%s', async (route) => {
            await withDigestRoute(route, async (source, _actual, calls) => {
                const url = `${source.registry.url}/${source.name}/manifests/${repo}`;
                const pending = registry.getImageManifestDigest(
                    source,
                    undefined,
                    explicit,
                );
                if (explicit) {
                    // The selected-version route keeps the typed exact digest
                    // miss introduced by the matching-tag version source.
                    if (route === 404) {
                        await expect(pending).rejects.toBeInstanceOf(
                            MissingManifestError,
                        );
                        await expect(pending).rejects.toMatchObject({
                            digest: repo,
                        });
                    } else {
                        await expect(pending).rejects.toEqual(
                            new Error('Registry image metadata unavailable'),
                        );
                    }
                } else {
                    if (route === 'timeout') {
                        await expect(pending).rejects.toThrow();
                    } else {
                        await expect(pending).rejects.toMatchObject({
                            name: 'HttpError',
                            status: route,
                            method: 'GET',
                            url,
                        });
                    }
                }
                expect(calls).toEqual([
                    'GET latest',
                    'HEAD latest',
                    `GET ${repo}`,
                ]);
            });
        });
    },
);

test.each([404, 'different bytes', 'same bytes'] as const)(
    'a successful digest HEAD does not establish which bytes its GET serves (%s)',
    async (route) => {
        await withDigestRoute(route, async (source, _actual, calls) => {
            const url = `${source.registry.url}/${source.name}/manifests/${repo}`;
            const head = await httpHead(url, { proxy: false });
            expect(head.status).toBe(200);
            expect(head.headers.get('docker-content-digest')).toBe(repo);
            const pending = registry.getImageManifestDigest(source);
            if (route === 'same bytes') {
                await expect(pending).resolves.toMatchObject({
                    digest: repo,
                    configDigest: digest(config),
                });
            } else if (route === 404) {
                await expect(pending).rejects.toMatchObject({
                    status: 404,
                });
            } else {
                await expect(pending).rejects.toThrow(
                    'fallback digest address does not match',
                );
            }
            expect(calls).toEqual([
                `HEAD ${repo}`,
                'GET latest',
                'HEAD latest',
                `GET ${repo}`,
            ]);
        });
    },
);

test.each([
    'missing digest header',
    'alternate digest header',
    'conflicting digest header',
] as const)(
    'the verified digest GET route uses its bytes, not its optional canonical header (%s)',
    async (route) => {
        await withDigestRoute(route, async (source, _actual, calls) => {
            await expect(
                registry.getImageManifestDigest(source),
            ).resolves.toMatchObject({
                digest: repo,
                configDigest: digest(config),
            });
            expect(calls).toEqual(['GET latest', 'HEAD latest', `GET ${repo}`]);
        });
    },
);
