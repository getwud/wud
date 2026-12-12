import axios from 'axios';
import { createHash } from 'node:crypto';
import Registry from './Registry';
import { ContainerImage } from '../model/container';
import { resolveVerifiedImageEvidence } from './versionEvidenceRegistry';

jest.mock('axios');

jest.mock('../prometheus/registry', () => ({
    getSummaryTags: () => ({ observe: () => {} }),
}));

const manifestType = 'application/vnd.oci.image.manifest.v1+json';
const configType = 'application/vnd.oci.image.config.v1+json';

const digest = (raw: Buffer) =>
    `sha256:${createHash('sha256').update(raw).digest('hex')}`;

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

const image: ContainerImage = {
    id: 'image-id',
    registry: {
        name: 'hub.test',
        url: 'https://registry.example/v2',
    },
    name: 'example/application',
    tag: { value: 'latest', semver: false },
    digest: { watch: true },
    os: 'linux',
    architecture: 'amd64',
};

function fixture() {
    const config = bytes({
        os: 'linux',
        architecture: 'amd64',
    });

    const manifest = bytes({
        schemaVersion: 2,
        mediaType: manifestType,
        config: {
            mediaType: configType,
            digest: digest(config),
            size: config.length,
        },
        layers: [],
    });

    const descriptor = {
        mediaType: manifestType,
        digest: digest(manifest),
        size: manifest.length,
        platform: {
            os: 'linux',
            architecture: 'amd64',
        },
    };

    const index = bytes({
        schemaVersion: 2,
        mediaType: 'application/vnd.oci.image.index.v1+json',
        manifests: [descriptor],
    });

    return { config, manifest, descriptor, index };
}

describe('Strict registry version evidence', () => {
    test('resolves a single platform manifest', async () => {
        const { manifest, config } = fixture();

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(manifest)
            .mockResolvedValueOnce(config);

        const evidence = await resolveVerifiedImageEvidence(
            image,
            '1.2.3',
            lookup,
        );

        expect(evidence.identity.manifest).toBe(digest(manifest));
        expect(evidence.manifestBytes).toEqual(manifest);
        expect(evidence.identity.config).toBe(digest(config));
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    test('resolves an index using an immutable child digest', async () => {
        const { index, manifest, config } = fixture();

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(index)
            .mockResolvedValueOnce(manifest)
            .mockResolvedValueOnce(config);

        const evidence = await resolveVerifiedImageEvidence(
            image,
            digest(index),
            lookup,
        );

        expect(evidence.identity.manifest).toBe(digest(manifest));
        expect(evidence.manifestBytes).toEqual(manifest);

        expect(lookup.mock.calls[1][0]).toBe(`manifests/${digest(manifest)}`);
    });

    test('rejects duplicate matching platforms', async () => {
        const { descriptor } = fixture();

        const index = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: [descriptor, descriptor],
        });

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', async () => index),
        ).rejects.toThrow('ambiguous');
    });

    test('rejects a mismatched immutable root digest', async () => {
        const { manifest } = fixture();

        await expect(
            resolveVerifiedImageEvidence(
                image,
                `sha256:${'a'.repeat(64)}`,
                async () => manifest,
            ),
        ).rejects.toThrow('digest mismatch');
    });

    test('rejects a tampered child manifest', async () => {
        const { index, manifest } = fixture();

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(index)
            .mockResolvedValueOnce(Buffer.concat([manifest, Buffer.from(' ')]));

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('digest mismatch');
    });

    test('rejects tampered image configuration', async () => {
        const { manifest, config } = fixture();

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(manifest)
            .mockResolvedValueOnce(Buffer.concat([config, Buffer.from(' ')]));

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('digest mismatch');
    });

    test('rejects invalid reference paths before any request', async () => {
        const lookup = jest.fn();

        await expect(
            resolveVerifiedImageEvidence(image, '../../other', lookup),
        ).rejects.toThrow('Invalid image reference');

        expect(lookup).not.toHaveBeenCalled();
    });

    test('reuses the native registry client with bounded raw requests', async () => {
        const registry = new Registry();
        registry.register('registry', 'hub', 'test', {});

        const { manifest, config } = fixture();

        jest.mocked(axios)
            .mockResolvedValueOnce({ data: manifest })
            .mockResolvedValueOnce({ data: config });

        const evidence = await registry.getVerifiedImageEvidence(
            image,
            'latest',
        );

        expect(evidence.identity.manifest).toBe(digest(manifest));

        expect(axios).toHaveBeenCalledWith(
            expect.objectContaining({
                responseType: 'arraybuffer',
                timeout: 12000,
                maxContentLength: 4 * 1024 * 1024,
            }),
        );
    });

    test('does not retry optional evidence after rate limiting', async () => {
        const registry = new Registry();
        registry.register('registry', 'hub', 'test', {});

        jest.mocked(axios).mockClear();

        jest.mocked(axios).mockRejectedValueOnce({
            response: { status: 429 },
        });

        await expect(
            registry.getVerifiedImageEvidence(image, 'latest'),
        ).rejects.toEqual({
            response: { status: 429 },
        });

        expect(axios).toHaveBeenCalledTimes(1);
    });
});

describe('Registry evidence rejection boundaries', () => {
    test.each([null, [], 'not an object'])(
        'rejects non-object manifest: %p',
        async (value) => {
            await expect(
                resolveVerifiedImageEvidence(image, 'latest', async () =>
                    bytes(value),
                ),
            ).rejects.toThrow('Invalid image evidence object');
        },
    );

    test.each([0, 4 * 1024 * 1024 + 1])(
        'rejects invalid manifest size: %i bytes',
        async (size) => {
            const raw = Buffer.alloc(size);
            await expect(
                resolveVerifiedImageEvidence(image, 'latest', async () => raw),
            ).rejects.toThrow('Invalid image evidence size');
        },
    );

    test('rejects a non-buffer registry response', async () => {
        const lookup = jest.fn().mockResolvedValue('{}');

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('Invalid image evidence size');
    });

    test.each([
        { name: '' },
        { architecture: '' },
        { os: '' },
        { registry: { ...image.registry, url: '' } },
    ])('rejects incomplete image identity: %p', async (overrides) => {
        const lookup = jest.fn();

        await expect(
            resolveVerifiedImageEvidence(
                { ...image, ...overrides },
                'latest',
                lookup,
            ),
        ).rejects.toThrow('Unsupported image evidence target');

        expect(lookup).not.toHaveBeenCalled();
    });

    test.each([
        { schemaVersion: 1 },
        { artifactType: 'application/example' },
        { subject: { digest: `sha256:${'a'.repeat(64)}` } },
    ])('rejects unsupported root manifest: %p', async (overrides) => {
        const { manifest } = fixture();

        const raw = bytes({
            ...JSON.parse(manifest.toString()),
            ...overrides,
        });

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', async () => raw),
        ).rejects.toThrow('Unsupported image manifest');
    });

    test('rejects an index without a manifest array', async () => {
        const raw = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: {},
        });

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', async () => raw),
        ).rejects.toThrow('Invalid image index');
    });

    test('rejects an index without the requested platform', async () => {
        const { descriptor } = fixture();

        const raw = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: [
                {
                    ...descriptor,
                    platform: {
                        os: 'linux',
                        architecture: 'arm64',
                    },
                },
            ],
        });

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', async () => raw),
        ).rejects.toThrow('Image platform missing or ambiguous');
    });

    test('rejects a malformed child digest before requesting it', async () => {
        const { descriptor } = fixture();

        const raw = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: [{ ...descriptor, digest: 'not-a-digest' }],
        });

        const lookup = jest.fn().mockResolvedValueOnce(raw);

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('Invalid platform digest');

        expect(lookup).toHaveBeenCalledTimes(1);
    });

    test('rejects an incorrect child descriptor size', async () => {
        const { descriptor, manifest } = fixture();

        const raw = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: [{ ...descriptor, size: manifest.length + 1 }],
        });

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(raw)
            .mockResolvedValueOnce(manifest);

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('Platform descriptor mismatch');
    });

    test('rejects an incorrect child descriptor media type', async () => {
        const { descriptor, manifest } = fixture();

        const raw = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.index.v1+json',
            manifests: [
                {
                    ...descriptor,
                    mediaType:
                        'application/vnd.docker.distribution.manifest.v2+json',
                },
            ],
        });

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(raw)
            .mockResolvedValueOnce(manifest);

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('Platform descriptor mismatch');
    });

    test.each([{ layers: null }, { mediaType: 'application/example' }])(
        'rejects unsupported platform manifest: %p',
        async (overrides) => {
            const { manifest } = fixture();

            const raw = bytes({
                ...JSON.parse(manifest.toString()),
                ...overrides,
            });

            await expect(
                resolveVerifiedImageEvidence(image, 'latest', async () => raw),
            ).rejects.toThrow('Unsupported platform manifest');
        },
    );

    test.each([{ digest: 'invalid' }, { mediaType: 'application/example' }])(
        'rejects invalid configuration descriptor: %p',
        async (overrides) => {
            const { manifest } = fixture();

            const parsed = JSON.parse(manifest.toString());

            const raw = bytes({
                ...parsed,
                config: { ...parsed.config, ...overrides },
            });

            const lookup = jest.fn().mockResolvedValueOnce(raw);

            await expect(
                resolveVerifiedImageEvidence(image, 'latest', lookup),
            ).rejects.toThrow('Invalid image configuration descriptor');

            expect(lookup).toHaveBeenCalledTimes(1);
        },
    );

    test('rejects a configuration with the wrong platform', async () => {
        const config = bytes({
            os: 'linux',
            architecture: 'arm64',
        });

        const manifest = bytes({
            schemaVersion: 2,
            mediaType: manifestType,
            config: {
                mediaType: configType,
                digest: digest(config),
                size: config.length,
            },
            layers: [],
        });

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(manifest)
            .mockResolvedValueOnce(config);

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('Image configuration platform mismatch');
    });

    test('rejects a configuration with the wrong descriptor size', async () => {
        const { config, manifest } = fixture();

        const parsed = JSON.parse(manifest.toString());

        const raw = bytes({
            ...parsed,
            config: {
                ...parsed.config,
                size: config.length + 1,
            },
        });

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(raw)
            .mockResolvedValueOnce(config);

        await expect(
            resolveVerifiedImageEvidence(image, 'latest', lookup),
        ).rejects.toThrow('Image configuration platform mismatch');
    });

    test('accepts verified Docker schema-2 media types', async () => {
        const { config } = fixture();

        const manifest = bytes({
            schemaVersion: 2,
            mediaType: 'application/vnd.docker.distribution.manifest.v2+json',
            config: {
                mediaType: 'application/vnd.docker.container.image.v1+json',
                digest: digest(config),
                size: config.length,
            },
            layers: [],
        });

        const lookup = jest
            .fn()
            .mockResolvedValueOnce(manifest)
            .mockResolvedValueOnce(config);

        const result = await resolveVerifiedImageEvidence(
            image,
            digest(manifest),
            lookup,
        );

        expect(result.identity.manifest).toBe(digest(manifest));
        expect(result.identity.config).toBe(digest(config));
    });
});
