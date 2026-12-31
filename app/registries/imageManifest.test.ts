import { createHash } from 'node:crypto';
import { httpRequest } from '../http/client';
import { ContainerImage, ContainerResult, validate } from '../model/container';
import { getImageVersion } from '../model/versionSource';
import Trigger from '../triggers/providers/Trigger';
import { getState } from '../registry';
import { Docker } from '../watchers/providers/docker/Docker';
import { resolveLocalManifestDigest } from '../watchers/localManifestDigest';
import { Kubernetes } from '../watchers/providers/kubernetes/Kubernetes';
import { Nomad } from '../watchers/providers/nomad/Nomad';
import { Swarm } from '../watchers/providers/swarm/Swarm';
import {
    resolveCandidateConfig,
    resolveDigestConfig,
} from '../watchers/imageConfig';
import * as store from '../store/container';
import Registry, { resolveCandidateTag } from './Registry';
import {
    CONFIG_LIMIT,
    MANIFEST_LIMIT,
    readRegistryJson,
} from './imageManifest';

jest.mock('../http/client', () => {
    const actual = jest.requireActual('../http/client');
    return { ...actual, httpRequest: jest.fn() };
});
jest.mock('@kubernetes/client-node', () => ({}));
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
jest.mock('../store/container');
jest.mock('../prometheus/registry', () => ({
    getSummaryTags: () => ({ observe: jest.fn() }),
}));

const registry = new Registry();
const request = jest.mocked(httpRequest);
const platform = { os: 'linux', architecture: 'amd64' };
const image: ContainerImage = {
    ...platform,
    registry: { name: 'hub', url: 'https://registry.example/v2' },
    name: 'library/example',
    id: 'example',
    tag: { value: 'latest', semver: false },
    digest: { watch: true, value: 'old', repo: 'old' },
};
const source = 'env:APP_VERSION';
const created = '2026-01-01T00:00:00.000Z';
const config = {
    Labels: { 'org.opencontainers.image.version': '7.0.0', build: '3.0.0' },
    Env: ['APP_VERSION=2.1.0', 'PRIVATE=hidden-data'],
};
const blob = json({ ...platform, created, config });
const mediaType = 'application/vnd.oci.image.manifest.v1+json';
const descriptor = {
    mediaType: 'application/vnd.oci.image.config.v1+json',
    digest: digest(blob),
    size: blob.length,
};
const manifest = {
    schemaVersion: 2,
    mediaType,
    config: descriptor,
    layers: [],
};
const raw = json(manifest);
const child = { mediaType, platform, size: raw.length, digest: digest(raw) };
const index = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [child],
};

function json(value: unknown) {
    return Buffer.from(JSON.stringify(value));
}
function digest(data: Buffer) {
    return 'sha256:' + createHash('sha256').update(data).digest('hex');
}
function response(data: Buffer, hash = digest(data)) {
    request.mockResolvedValueOnce({
        status: 200,
        data,
        headers: { 'docker-content-digest': hash },
    });
}
function current(selector = source) {
    return validate({
        id: 'app',
        name: 'app',
        watcher: 'docker',
        image,
        labels: { 'wud.version.source': selector },
    });
}
async function candidate(
    selector = source,
    selectVersion: boolean | 'single-platform' = true,
) {
    const container = current(selector);
    container.image.digest.watch = false;
    const { tag, remoteDigest } = await resolveCandidateTag(
        registry,
        container.image,
        ['2.0'],
        undefined,
        selectVersion,
    );
    const result: ContainerResult = { tag, digest: remoteDigest.digest };
    const logContainer = { debug: jest.fn() };
    await resolveCandidateConfig({
        registryProvider: registry,
        container,
        candidateTag: tag,
        candidateRemoteDigest: remoteDigest,
        result,
        logContainer,
    });
    expect(
        JSON.stringify([result, logContainer.debug.mock.calls]),
    ).not.toContain('hidden-data');
    return result;
}

beforeEach(() => {
    jest.restoreAllMocks();
    request.mockReset();
    jest.mocked(store.getContainer).mockReset();
});

test('bind the selected setting to GET and HEAD and reuse the single-platform config digest', async () => {
    response(raw);
    response(raw);
    response(blob);
    expect(await candidate()).toMatchObject({ version: '2.1.0', created });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
            url: `${image.registry.url}/${image.name}/blobs/${descriptor.digest}`,
            responseType: 'buffer',
            maxBytes: CONFIG_LIMIT,
        }),
    );
});

test('use the HTTP manifest type when omitted from the body', async () => {
    const data = json({ ...manifest, mediaType: undefined });
    request.mockResolvedValueOnce({
        status: 200,
        data,
        headers: {
            'content-type': mediaType,
            'docker-content-digest': digest(data),
        },
    });
    response(data);
    response(blob);
    expect(await candidate()).toMatchObject({ version: '2.1.0', created });
});

test('keep the build date without inferring a cluster platform from an index', async () => {
    response(json(index));
    response(raw);
    response(raw);
    response(blob);
    const result = await candidate(source, 'single-platform');
    expect(result.created).toBe(created);
    expect(result.version).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(4);
});

test('fetch an exact child once and read a static label', async () => {
    response(json(index));
    response(raw);
    response(raw);
    response(blob);
    expect(await candidate('label:build')).toMatchObject({
        version: '3.0.0',
        created,
    });
    expect(request).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
            url: `${image.registry.url}/${image.name}/manifests/${digest(raw)}`,
            maxBytes: MANIFEST_LIMIT,
        }),
    );
});

test.each(['env:MISSING', 'label:missing', 'env:'])(
    'no default version fallback for %p, keep build date',
    async (selector) => {
        response(raw);
        response(raw);
        response(blob);
        expect(await candidate(selector)).toEqual({
            tag: '2.0',
            digest: digest(raw),
            created,
        });
    },
);

test.each([
    [json({ ...index, manifests: [child, child] }), raw],
    [
        json({
            ...index,
            manifests: [{ ...child, platform: { ...platform, variant: 'v8' } }],
        }),
        raw,
    ],
    [json({ ...index, manifests: [{ ...child, size: 1 }] }), raw],
    [json(index), json({ ...manifest, layers: [{}] })],
    [json({ ...manifest, subject: {} }), raw],
    [json({ ...manifest, config: { ...descriptor, size: 1 } }), blob],
    [raw, json({ config: { Env: ['APP_VERSION=8.0'] } })],
])('reject invalid image metadata %#', async (root, body) => {
    response(root);
    response(
        index.mediaType === JSON.parse(root.toString()).mediaType ? raw : root,
    );
    response(body);
    response(blob);
    expect((await candidate()).version).toBeUndefined();
});

test('reject a tag race or changed pinned root without fetching a blob', async () => {
    response(raw);
    response(blob);
    await expect(candidate()).rejects.toThrow(/HEAD digest does not match/);
    expect(request).toHaveBeenCalledTimes(2);

    response(raw);
    await expect(
        registry.getImageManifestDigest(image, digest(blob), true),
    ).rejects.toThrow(/requested digest does not match/);
    expect(request).toHaveBeenCalledTimes(3);
});

test.each(['sha256', 'sha512'] as const)(
    'selected digest comparisons keep the verifiable HEAD route (%s)',
    async (headAlgorithm) => {
        const other = headAlgorithm === 'sha256' ? 'sha512' : 'sha256';
        const hash = (algorithm: 'sha256' | 'sha512') =>
            algorithm + ':' + createHash(algorithm).update(raw).digest('hex');
        response(raw, hash(other));
        response(raw, hash(headAlgorithm));
        const result = await registry.getImageManifestDigest(
            { ...image, digest: { watch: true, repo: hash(other) } },
            undefined,
            true,
            { compareInstalled: true },
        );
        expect(result).toMatchObject({
            digest: hash(headAlgorithm),
            configDigest: descriptor.digest,
            installedManifestMatch: true,
        });
        expect(request).toHaveBeenCalledTimes(2);
        // Keep the existing stricter SHA256-only versionTarget checks unchanged.
        expect(result.versionTarget).toBeUndefined();
    },
);

test('reject a wrong platform even when all bytes match', async () => {
    const data = json({ ...platform, architecture: 'arm64', config });
    const body = json({
        ...manifest,
        config: { ...descriptor, digest: digest(data), size: data.length },
    });
    response(body);
    response(body);
    response(data);
    expect((await candidate()).version).toBeUndefined();
});

test.each([true, false])(
    'redact invalid schema-1 history (selection %p)',
    async (selected) => {
        const legacy = {
            schemaVersion: 1,
            history: [{ v1Compatibility: '{"Env":[hidden-data]}' }],
        };
        request.mockResolvedValueOnce({
            data: selected ? json(legacy) : legacy,
            headers: {},
        });
        await expect(
            registry.getImageManifestDigest(image, undefined, selected),
        ).rejects.toThrow('Invalid image metadata');
    },
);

test('preserve the legacy build date without reading an environment from history', async () => {
    const legacy = json({
        schemaVersion: 1,
        history: [
            {
                v1Compatibility: JSON.stringify({
                    created,
                    config: { ...config, Image: 'legacy' },
                }),
            },
        ],
    });
    response(legacy);
    expect(await candidate()).toEqual({
        tag: '2.0',
        digest: 'legacy',
        created,
    });
    expect(request).toHaveBeenCalledTimes(1);
});

test('do not expose response bytes or error details', async () => {
    expect(() =>
        readRegistryJson(Buffer.from('hidden-data'), MANIFEST_LIMIT),
    ).toThrow('Invalid image metadata');
    expect(() => readRegistryJson(Buffer.alloc(5), 4)).toThrow(
        'Invalid image metadata',
    );
    response(raw);
    response(raw);
    request.mockRejectedValueOnce({
        message: 'hidden-data',
        response: { status: 401, data: { Env: ['TOKEN=hidden-data'] } },
        config: { headers: { Authorization: 'Bearer hidden-data' } },
    });
    expect((await candidate()).version).toBeUndefined();
    request.mockRejectedValueOnce({
        message: 'hidden-data',
        response: { status: 429, headers: { 'retry-after': '120' } },
    });
    await expect(candidate()).rejects.toThrow(
        'Registry image metadata unavailable',
    );
});

test('a failed local lookup preserves a tag candidate, its build date and cooldown', async () => {
    const provider = new Registry();
    const container = current('tag:semver');
    container.image.digest.repo = digest(blob);
    container.delay = '1d';
    container.delayFrom = 'created';
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(created));
    response(raw);
    response(raw);
    const remote = await provider.getImageManifestDigest(
        image,
        undefined,
        true,
    );
    container.result = { tag: '2.1.0', digest: remote.digest };
    request.mockRejectedValueOnce({ response: { status: 503 } });
    response(blob);
    request.mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: { name: image.name, tags: ['2.1.0'] },
    });
    request.mockResolvedValueOnce({
        status: 200,
        headers: { 'docker-content-digest': digest(raw) },
    });
    const local = await resolveLocalManifestDigest(
        provider,
        container,
        image,
        remote,
        container.result,
        container.result.tag,
        provider.log,
        true,
    );
    expect(local.resolved).toBe(false);
    expect(container.image.version).toBeUndefined();
    expect(container.result).toMatchObject({
        tag: '2.1.0',
        version: '2.1.0',
        created,
    });
    expect(container.isCoolingDown).toBe(true);
    expect(request).toHaveBeenCalledTimes(6);
});

test.each([Docker, Kubernetes, Nomad, Swarm])(
    '%p resolves both aliases in one scan and uses the native update threshold',
    async (Watcher) => {
        const watcher = new Watcher();
        const provider = new Registry();
        jest.spyOn(provider, 'getId').mockReturnValue('hub');
        jest.spyOn(provider, 'match').mockReturnValue(true);
        jest.spyOn(provider, 'normalizeImage').mockImplementation((input) => ({
            ...input,
            registry: image.registry,
        }));
        jest.spyOn(provider, 'shouldWatchDigest').mockReturnValue(true);
        jest.mocked(getState).mockReturnValue({
            registry: { hub: provider },
            trigger: {},
            watcher: {},
            authentication: {},
        });
        const localConfig = digest(json({ ...platform, config: {} }));
        const pinned = json({
            ...manifest,
            config: { ...descriptor, digest: localConfig },
        });
        const container = current('tag:semver');
        container.image.id =
            watcher instanceof Docker
                ? digest(pinned)
                : 'registry.example/library/example@' + digest(pinned);
        container.image.digest = {
            watch: true,
            repo: digest(pinned),
            value: digest(pinned),
        };
        container.image.version = '9.9.9';
        container.excludeTags = '^v?2';
        response(raw);
        response(raw);
        response(pinned);
        response(pinned);
        response(blob);
        request.mockResolvedValueOnce({
            status: 200,
            headers: {},
            data: { name: image.name, tags: ['2.0.0', 'v2.1.0'] },
        });
        for (const bytes of [raw, pinned]) {
            request.mockResolvedValueOnce({
                status: 200,
                headers: { 'docker-content-digest': digest(bytes) },
            });
        }
        container.result = await watcher.findNewVersion(container, watcher.log);
        expect(request).toHaveBeenCalledTimes(8);
        expect(container.image.version).toBe('2.0.0');
        expect(container.result).toMatchObject({
            tag: 'latest',
            digest: digest(raw),
            version: '2.1.0',
            created,
        });
        expect(container.updateAvailable).toBe(true);
        expect(container.updateKind.semverDiff).toBe('minor');
        expect(Trigger.isThresholdReached(container, 'minor-only')).toBe(true);
        expect(Trigger.isThresholdReached(container, 'patch-only')).toBe(false);
        expect(
            container.resultChanged({
                ...container,
                result: { ...container.result, version: '3.0.0' },
            }),
        ).toBe(false);
        container.image.digest = { watch: true };
        await watcher.findNewVersion(container, watcher.log);
        expect(container.image.version).toBeUndefined();
        expect(request).toHaveBeenCalledTimes(8);
    },
);

test.each([Kubernetes, Nomad, Swarm])(
    '%p verifies a pinned platform manifest and never resolves an installed tag',
    async (Watcher) => {
        const watcher = new Watcher();
        jest.spyOn(registry, 'getId').mockReturnValue('hub');
        jest.spyOn(registry, 'match').mockReturnValue(true);
        jest.spyOn(registry, 'normalizeImage').mockImplementation((input) => ({
            ...input,
            registry: image.registry,
        }));
        jest.spyOn(registry, 'shouldWatchDigest').mockReturnValue(true);
        jest.mocked(getState).mockReturnValue({
            registry: { hub: registry },
            trigger: {},
            watcher: {},
            authentication: {},
        });
        const data = json({
            ...platform,
            config: { Env: ['APP_VERSION=2.0.0'] },
        });
        const pinned = json({
            ...manifest,
            mediaType: 'application/vnd.docker.distribution.manifest.v2+json',
            config: {
                mediaType: 'application/vnd.docker.container.image.v1+json',
                digest: digest(data),
            },
        });
        const container = current();
        container.image.id =
            'registry.example/library/example@' + digest(pinned);
        container.image.digest = {
            watch: true,
            repo: digest(pinned),
            value: digest(pinned),
        };
        response(raw);
        response(raw);
        response(pinned);
        response(pinned);
        response(blob);
        response(data);
        container.result = await watcher.findNewVersion(container, watcher.log);
        expect(request).toHaveBeenCalledTimes(6);
        expect(request).toHaveBeenNthCalledWith(
            3,
            expect.objectContaining({
                url: `${image.registry.url}/${image.name}/manifests/${digest(pinned)}`,
            }),
        );
        expect(container.image.version).toBe('2.0.0');
        expect(container.result.version).toBe('2.1.0');
        expect(container.updateKind.semverDiff).toBe('minor');
        const unpinned = current();
        unpinned.image.digest = { watch: true };
        await watcher.findNewVersion(unpinned, watcher.log);
        expect(unpinned.image.version).toBeUndefined();
        expect(request).toHaveBeenCalledTimes(6);
        if (watcher instanceof Kubernetes) {
            // The first Pod may still serve the previous repository during a rollout.
            container.image.id =
                'registry.example/other/example@' + digest(pinned);
            response(raw);
            response(raw);
            response(pinned);
            response(pinned);
            response(blob);
            await watcher.findNewVersion(container, watcher.log);
            expect(container.image.version).toBeUndefined();
            expect(request).toHaveBeenCalledTimes(11);
        }
    },
);

test.each([
    ['2.1.0', 'rebuild', false],
    ['2.0.0', 'minor', true],
    ['1.0.0', 'major', false],
    [undefined, undefined, true],
])(
    'native digest thresholds and detection with installed version %p',
    async (version, change, minorOnly) => {
        response(raw);
        response(raw);
        response(blob);
        const container = current();
        const remoteDigest = await registry.getImageManifestDigest(
            image,
            undefined,
            true,
        );
        const result: ContainerResult = {
            tag: 'latest',
            digest: remoteDigest.digest,
        };
        await resolveDigestConfig({
            registryProvider: registry,
            container,
            imageToGetDigestFrom: image,
            remoteDigest,
            result,
        });
        container.image.version = getImageVersion(source, {
            Env: ['APP_VERSION=' + version],
        });
        container.result = result;
        expect(container.updateAvailable).toBe(true);
        expect(container.updateKind.semverDiff).toBe(change);
        expect(Trigger.isThresholdReached(container, 'minor-only')).toBe(
            minorOnly,
        );
        expect(
            container.resultChanged({
                ...container,
                result: { ...result, version: '9.0.0' },
            }),
        ).toBe(false);
    },
);
