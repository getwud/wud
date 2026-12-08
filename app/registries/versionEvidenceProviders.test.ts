import * as finalProviderGuards from './versionEvidenceProviders';
import type { ContainerImage as GuardImage } from '../model/container';
import { createHash } from 'node:crypto';
import type { ContainerImage } from '../model/container';
import type { BuildMetadata } from './versionEvidence';
import {
    developmentTarget,
    resolveDevelopmentVersion,
    resolveVersions,
} from './versionEvidenceProviders';

const sha = (value: string) => `sha256:${value.repeat(64)}`;
const now = Date.parse('2026-01-10T00:00:00Z');

const source = 'https://github.com/passteque/gluetun';
const revision = 'a'.repeat(40);

const image: ContainerImage = {
    id: sha('b'),
    registry: {
        name: 'example.public',
        url: 'https://registry.example/v2',
    },
    name: 'example/application',
    tag: { value: 'latest', semver: false },
    digest: { watch: true, value: sha('a') },
    os: 'linux',
    architecture: 'amd64',
};

const metadata: BuildMetadata = {
    provider: 'immutable_image_config',
    source,
    revision,
    created: '2026-01-05T00:00:00Z',
    manifest: sha('a'),
    config: sha('b'),
};

const release = (tag: string) => ({
    tag_name: tag,
    draft: false,
    prerelease: false,
});

const declaration = {
    tag_name: 'v3.41.4-rc2',
    draft: false,
    prerelease: true,
    published_at: '2026-01-01T00:00:00Z',
    body: 'master branch (aka v3.42.0)',
};

const comparison = {
    status: 'ahead',
    behind_by: 0,
    base_commit: { sha: revision },
    merge_base_commit: { sha: revision },
};

function fixture(manifest = sha('a'), config = sha('b')) {
    return {
        identity: {
            registry: image.registry.url,
            repository: image.name,
            os: image.os,
            architecture: image.architecture,
            manifest,
            config,
        },
        configBytes: Buffer.alloc(0),
    };
}

describe('Native version providers', () => {
    test('matches installed and available numbered releases', async () => {
        const installed = fixture();
        const available = fixture(sha('c'), sha('d'));

        const lookup = jest.fn(async (_image: ContainerImage, ref: string) => {
            return ref === sha('a') || ref === '1.2.3' ? installed : available;
        });

        const result = await resolveVersions({
            image,
            installedReference: sha('a'),
            availableReference: sha('c'),
            lookup,
            release: {
                policy: { components: 3 },
                releases: [release('1.2.3'), release('1.2.4')],
            },
            now,
        });

        expect(result.installed).toMatchObject({
            kind: 'release_alias',
            version: '1.2.3',
        });

        expect(result.available).toMatchObject({
            kind: 'release_alias',
            version: '1.2.4',
        });

        expect(lookup).toHaveBeenCalledTimes(4);
    });

    test('supports four-part publisher versions', async () => {
        const result = await resolveVersions({
            image,
            installedReference: sha('a'),
            lookup: async () => fixture(),
            release: {
                policy: { components: 4 },
                releases: [release('4.1.12.1122')],
            },
        });

        expect(result.installed).toMatchObject({
            version: '4.1.12.1122',
        });
    });

    test('rejects an unrelated installed image identity', async () => {
        const result = await resolveVersions({
            image: { ...image, id: sha('f') },
            installedReference: sha('a'),
            lookup: async (_image, reference) =>
                reference === sha('f')
                    ? fixture(sha('f'), sha('e'))
                    : fixture(),
            release: {
                policy: { components: 3 },
                releases: [release('1.2.3')],
            },
        });

        expect(result).toEqual({});
    });

    test('never resolves mutable installed references', async () => {
        const lookup = jest.fn();

        const result = await resolveVersions({
            image,
            installedReference: 'latest',
            lookup,
            build: { sources: [source] },
        });

        expect(result).toEqual({});
        expect(lookup).not.toHaveBeenCalled();
    });

    test('returns unknown when optional registry requests fail', async () => {
        const result = await resolveVersions({
            image,
            installedReference: sha('a'),
            lookup: async () => {
                throw new Error('Unavailable');
            },
            build: { sources: [source] },
        });

        expect(result).toEqual({});
    });

    test('does not perform extra requests without a policy', async () => {
        const lookup = jest.fn();

        expect(
            await resolveVersions({
                image,
                installedReference: sha('a'),
                lookup,
            }),
        ).toEqual({});

        expect(lookup).not.toHaveBeenCalled();
    });

    test('extracts verified component metadata without exporting environment', async () => {
        const raw = Buffer.from(
            JSON.stringify({
                os: image.os,
                architecture: image.architecture,
                config: {
                    Labels: {
                        'org.opencontainers.image.source': source,
                        'org.opencontainers.image.revision': revision,
                        'org.opencontainers.image.created': metadata.created,
                    },
                    Env: [
                        'HAPROXY_VERSION=3.4.9',
                        'PRIVATE_VALUE=not-exported',
                    ],
                },
            }),
        );

        const config = `sha256:${createHash('sha256')
            .update(raw)
            .digest('hex')}`;

        const result = await resolveVersions({
            image: { ...image, id: config },
            installedReference: sha('a'),
            lookup: async () => ({
                ...fixture(sha('a'), config),
                configBytes: raw,
            }),
            build: {
                sources: [source],
                component: {
                    name: 'HAProxy',
                    versionVariable: 'HAPROXY_VERSION',
                },
            },
        });

        expect(result.installed).toMatchObject({
            kind: 'build',
            metadata: {
                component: 'HAProxy',
                componentVersion: '3.4.9',
            },
        });

        expect(JSON.stringify(result)).not.toContain('not-exported');
    });
});

describe('Publisher development lineage', () => {
    test('recognizes a valid publisher declaration', () => {
        expect(developmentTarget([declaration], metadata.created, now)).toEqual(
            {
                version: '3.42.0-dev',
                releaseTag: 'v3.41.4-rc2',
            },
        );
    });

    test('supports future declarations without hardcoded versions', () => {
        expect(
            developmentTarget(
                [
                    {
                        ...declaration,
                        body: 'master branch (aka v3.43.0)',
                    },
                ],
                metadata.created,
                now,
            )?.version,
        ).toBe('3.43.0-dev');
    });

    test('rejects a declaration newer than the build', () => {
        expect(
            developmentTarget([declaration], '2025-12-31T00:00:00Z', now),
        ).toBeUndefined();
    });

    test('rejects expired release declarations', () => {
        expect(
            developmentTarget(
                [declaration],
                metadata.created,
                now + 100 * 86400000,
            ),
        ).toBeUndefined();
    });

    test('rejects ambiguous development declarations', () => {
        expect(
            developmentTarget(
                [
                    {
                        ...declaration,
                        body: declaration.body + ' master branch (aka v3.43.0)',
                    },
                ],
                metadata.created,
                now,
            ),
        ).toBeUndefined();
    });

    test('rejects a stable release already at the target', () => {
        expect(
            developmentTarget(
                [
                    declaration,
                    {
                        ...release('v3.42.0'),
                        published_at: '2025-12-31T00:00:00Z',
                    },
                ],
                metadata.created,
                now,
            ),
        ).toBeUndefined();
    });

    test('requires corroborated source ancestry', async () => {
        const result = await resolveDevelopmentVersion(
            metadata,
            [declaration],
            async () => comparison,
            now,
        );

        expect(result).toMatchObject({
            version: '3.42.0-dev',
            revision,
            branch: 'master',
        });
    });

    test.each([
        { status: 'diverged' },
        { behind_by: 1 },
        { base_commit: { sha: 'b'.repeat(40) } },
        { merge_base_commit: { sha: 'b'.repeat(40) } },
    ])('rejects uncorroborated lineage %j', async (change) => {
        const result = await resolveDevelopmentVersion(
            metadata,
            [declaration],
            async () => ({ ...comparison, ...change }),
            now,
        );

        expect(result).toBeUndefined();
    });

    test('does not infer development versions from unknown sources', async () => {
        const compare = jest.fn();

        const result = await resolveDevelopmentVersion(
            { ...metadata, source: 'https://example.com' },
            [declaration],
            compare,
            now,
        );

        expect(result).toBeUndefined();
        expect(compare).not.toHaveBeenCalled();
    });

    test('falls back to source build when comparison is unavailable', async () => {
        expect(
            await resolveDevelopmentVersion(
                metadata,
                [declaration],
                async () => {
                    throw new Error('Unavailable');
                },
                now,
            ),
        ).toBeUndefined();
    });
});

describe('Installed parent image index identity', () => {
    const indexId = sha('e');

    const indexedImage = {
        ...image,
        id: indexId,
        digest: {
            ...image.digest,
            value: sha('a'),
            repo: indexId,
        },
    };

    const releaseOptions = {
        policy: { components: 3 as const },
        releases: [release('1.2.3')],
    };

    test('accepts an index resolving to the same platform image', async () => {
        const lookup = jest.fn(async () => fixture());

        const result = await resolveVersions({
            image: indexedImage,
            installedReference: sha('a'),
            lookup,
            release: releaseOptions,
            now,
        });

        expect(result.installed).toMatchObject({
            kind: 'release_alias',
            version: '1.2.3',
            installedImageId: indexId,
            reference: sha('a'),
        });

        expect(lookup).toHaveBeenCalledWith(indexedImage, indexId);

        expect(lookup).toHaveBeenCalledTimes(3);
    });

    test.each([
        fixture(sha('c'), sha('b')),
        fixture(sha('a'), sha('d')),
        fixture(sha('c'), sha('d')),
    ])(
        'rejects different alternate immutable identities',
        async (alternate) => {
            const result = await resolveVersions({
                image: indexedImage,
                installedReference: sha('a'),
                lookup: async (_image, reference) =>
                    reference === indexId ? alternate : fixture(),
                release: releaseOptions,
                now,
            });

            expect(result.installed).toBeUndefined();
        },
    );

    test('rejects an unavailable alternate identity', async () => {
        const result = await resolveVersions({
            image: indexedImage,
            installedReference: sha('a'),
            lookup: async (_image, reference) => {
                if (reference === indexId) {
                    throw new Error('Unavailable index');
                }

                return fixture();
            },
            release: releaseOptions,
            now,
        });

        expect(result.installed).toBeUndefined();
    });

    test('rejects a different platform from the alternate index', async () => {
        const result = await resolveVersions({
            image: indexedImage,
            installedReference: sha('a'),
            lookup: async (_image, reference) => {
                const evidence = fixture();

                if (reference === indexId) {
                    evidence.identity.architecture = 'arm64';
                }

                return evidence;
            },
            release: releaseOptions,
            now,
        });

        expect(result.installed).toBeUndefined();
    });

    test('does not add an alternate lookup for directly matching IDs', async () => {
        const lookup = jest.fn(async () => fixture());

        const result = await resolveVersions({
            image,
            installedReference: sha('a'),
            lookup,
            release: releaseOptions,
            now,
        });

        expect(result.installed).toMatchObject({
            installedImageId: image.id,
        });

        expect(lookup).toHaveBeenCalledTimes(2);
    });

    test('retains candidate proof if installed index cannot be verified', async () => {
        const candidate = fixture(sha('c'), sha('d'));

        const result = await resolveVersions({
            image: indexedImage,
            installedReference: sha('a'),
            availableReference: sha('c'),
            lookup: async (_image, reference) => {
                if (reference === indexId) {
                    throw new Error('Unavailable index');
                }

                return reference === sha('a') ? fixture() : candidate;
            },
            release: releaseOptions,
            now,
        });

        expect(result.installed).toBeUndefined();

        expect(result.available).toMatchObject({
            version: '1.2.3',
            reference: sha('c'),
        });

        expect(result.available).not.toHaveProperty('installedImageId');
    });
});

describe('Final publisher identity rejection boundaries', () => {
    const guardDigest = (character: string) => `sha256:${character.repeat(64)}`;

    const installedReference = guardDigest('a');
    const availableReference = guardDigest('b');

    const guardImage: GuardImage = {
        id: installedReference,
        registry: {
            name: 'hub.test',
            url: 'https://registry.example/v2',
        },
        name: 'example/application',
        os: 'linux',
        architecture: 'amd64',
        tag: { value: 'latest', semver: false },
        digest: {
            watch: true,
            value: installedReference,
        },
    };

    const guardNow = Date.parse('2026-12-08T00:00:00Z');
    const guardCreated = '2026-12-07T00:00:00Z';

    function guardRelease(overrides = {}) {
        return {
            tag_name: 'v3.41.0-rc1',
            draft: false,
            prerelease: true,
            published_at: '2026-12-01T00:00:00Z',
            body: 'master branch (aka v3.42.0)',
            ...overrides,
        };
    }

    function guardEvidence(overrides = {}) {
        return {
            identity: {
                registry: guardImage.registry.url,
                repository: guardImage.name,
                os: guardImage.os,
                architecture: guardImage.architecture,
                manifest: installedReference,
                config: guardDigest('c'),
                ...overrides,
            },
            configBytes: Buffer.from('{}'),
        };
    }

    test('rejects empty development release history', () => {
        expect(
            finalProviderGuards.developmentTarget([], guardCreated, guardNow),
        ).toBeUndefined();
    });

    test('rejects a stable latest release as development lineage', () => {
        expect(
            finalProviderGuards.developmentTarget(
                [guardRelease({ prerelease: false })],
                guardCreated,
                guardNow,
            ),
        ).toBeUndefined();
    });

    test('rejects a development declaration attached to an invalid release tag', () => {
        expect(
            finalProviderGuards.developmentTarget(
                [guardRelease({ tag_name: 'v3.41.0-beta1' })],
                guardCreated,
                guardNow,
            ),
        ).toBeUndefined();
    });

    test('rejects an installed image with a non-immutable ID', async () => {
        const lookup = jest.fn();

        const result = await finalProviderGuards.resolveVersions({
            image: {
                ...guardImage,
                id: 'invalid-image-id',
            },
            installedReference,
            lookup,
            release: {
                policy: { components: 3 },
                releases: [],
            },
        });

        expect(result).toEqual({});
        expect(lookup).not.toHaveBeenCalled();
    });

    test.each([
        { registry: 'https://other.example/v2' },
        { repository: 'other/application' },
        { architecture: 'arm64' },
        { os: 'windows' },
        { variant: 'v8' },
    ])('rejects incompatible registry evidence: %p', async (overrides) => {
        const lookup = jest.fn().mockResolvedValue(guardEvidence(overrides));

        const result = await finalProviderGuards.resolveVersions({
            image: guardImage,
            installedReference,
            availableReference,
            lookup,
            release: {
                policy: { components: 3 },
                releases: [],
            },
        });

        expect(result).toEqual({});
    });

    test('rejects a numbered release alias from an incompatible repository', async () => {
        const lookup = jest
            .fn()
            .mockResolvedValueOnce(guardEvidence())
            .mockResolvedValue(
                guardEvidence({
                    repository: 'other/application',
                }),
            );

        const result = await finalProviderGuards.resolveVersions({
            image: guardImage,
            installedReference,
            lookup,
            release: {
                policy: { components: 3 },
                releases: [
                    {
                        tag_name: '1.2.3',
                        draft: false,
                        prerelease: false,
                        published_at: '2026-12-01T00:00:00Z',
                    },
                ],
            },
        });

        expect(lookup).toHaveBeenCalledTimes(2);
        expect(result).toEqual({});
    });
});
