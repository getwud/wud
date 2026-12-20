import { createHash } from 'node:crypto';
import axios, { type AxiosRequestConfig, isAxiosError } from 'axios';
import type { ContainerImage, ContainerResult } from '../model/container';
import { validate } from '../model/container';
import { resolveLocalManifestDigest } from '../watchers/localManifestDigest';
import { CONFIG_LIMIT, MANIFEST_LIMIT } from './imageManifest';
import Custom from './providers/custom/Custom';

jest.mock('axios');
jest.mock('../store/container');

const request = jest.mocked(axios);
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
    jest.mocked(isAxiosError).mockImplementation(
        jest.requireActual<typeof import('axios')>('axios').isAxiosError,
    );
});

function manifestResponse() {
    const headers = { 'docker-content-digest': repo };
    request.mockImplementationOnce(
        async (input: AxiosRequestConfig | string) => ({
            status: 200,
            data:
                typeof input === 'object' &&
                input.responseType === 'arraybuffer'
                    ? manifest
                    : JSON.parse(manifest.toString()),
            headers,
        }),
    );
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
                responseType: 'arraybuffer',
                headers: expect.objectContaining({
                    Authorization: 'Bearer fixture',
                }),
                ...(selected
                    ? { maxContentLength: MANIFEST_LIMIT, timeout: 12000 }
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
                    maxContentLength: CONFIG_LIMIT,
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
    'ordinary local manifest resolution preserves Contribution 1 provenance (%i during %s)',
    async (status, method, useFallback) => {
        const current = validate({
            id: 'example',
            name: 'example',
            watcher: 'docker',
            image: { ...image, digest: { ...image.digest, value: repo } },
        });
        if (method === 'head') manifestResponse();
        request.mockRejectedValueOnce(
            Object.assign(new Error('Registry request failed'), {
                isAxiosError: true,
                config: { method, url: manifestUrl + repo },
                response: { status },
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
