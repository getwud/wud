import { createHash } from 'node:crypto';
import {
    aliasVersion,
    aliasReleaseCandidates,
    compareVersions,
    extractBuildMetadata,
    matchReleaseAliases,
    sameIdentity,
    ImageIdentity,
    ReleasePolicy,
} from './versionEvidence';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const identity: ImageIdentity = {
    registry: 'registry.example',
    repository: 'example/application',
    os: 'linux',
    architecture: 'amd64',
    manifest: sha('a'),
    config: sha('b'),
};

const policy: ReleasePolicy = {
    components: 3,
    stripVPrefix: true,
};

const release = (tag: string) => ({
    tag_name: tag,
    draft: false,
    prerelease: false,
});

describe('Verified release aliases', () => {
    test('supports stable three-part and four-part versions', () => {
        expect(aliasVersion('v2.5.13', policy)).toEqual([2, 5, 13]);

        expect(aliasVersion('4.1.12.1122', { components: 4 })).toEqual([
            4, 1, 12, 1122,
        ]);
    });

    test('enforces the configured major release channel', () => {
        expect(
            aliasVersion('3.0.0', { components: 3, major: 2 }),
        ).toBeUndefined();
    });

    test.each([
        'latest',
        'nightly',
        '24.04',
        '01.2.3',
        '1.2.3-rc1',
        '1.2.3.4',
        '',
        null,
    ])('rejects unsupported release version %s', (tag) => {
        expect(aliasVersion(tag, policy)).toBeUndefined();
    });

    test('sorts releases numerically and limits candidate requests', () => {
        const releases = Array.from({ length: 20 }, (_, index) =>
            release(`v1.0.${index}`),
        );

        const candidates = aliasReleaseCandidates(releases, policy);

        expect(candidates).toHaveLength(6);
        expect(candidates[0].version).toBe('1.0.19');
        expect(candidates[0].imageTag).toBe('1.0.19');
    });

    test('excludes draft and prerelease records', () => {
        expect(
            aliasReleaseCandidates(
                [
                    { ...release('3.0.0'), draft: true },
                    { ...release('2.0.0'), prerelease: true },
                    release('1.2.3'),
                ],
                policy,
            ),
        ).toHaveLength(1);
    });

    test('rejects conflicting normalized release records', () => {
        expect(
            aliasReleaseCandidates(
                [release('v1.2.3'), release('1.2.3')],
                policy,
            ),
        ).toEqual([]);
    });

    test('compares versions numerically', () => {
        expect(compareVersions([1, 10, 0], [1, 9, 0])).toBe(1);
        expect(compareVersions([1, 0, 0], [2, 0, 0])).toBe(-1);
        expect(compareVersions([1, 2, 3], [1, 2, 3])).toBe(0);
    });

    test('matches installed and candidate versions independently', async () => {
        const candidate = { ...identity, manifest: sha('c') };
        const lookup = jest.fn(async (tag: string) =>
            tag === '1.2.4' ? candidate : identity,
        );

        const matches = await matchReleaseAliases(
            [identity, candidate],
            [release('1.2.3'), release('1.2.4')],
            policy,
            lookup,
        );

        expect(matches?.[0]?.version).toBe('1.2.3');
        expect(matches?.[1]?.version).toBe('1.2.4');
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    test('rejects multiple aliases for the same immutable identity', async () => {
        const matches = await matchReleaseAliases(
            [identity],
            [release('1.2.3'), release('1.2.4')],
            policy,
            async () => identity,
        );

        expect(matches).toEqual([undefined]);
    });

    test('rejects incomplete registry lookups', async () => {
        const matches = await matchReleaseAliases(
            [identity],
            [release('1.2.3'), release('1.2.4')],
            policy,
            async (tag) => {
                if (tag === '1.2.3') throw new Error('Unavailable');
                return identity;
            },
        );

        expect(matches).toBeUndefined();
    });

    test.each([
        { registry: 'other.example' },
        { repository: 'example/other' },
        { architecture: 'arm64' },
        { os: 'windows' },
        { variant: 'v8' },
        { manifest: sha('d') },
        { config: sha('d') },
        { manifest: 'latest' },
    ])('rejects mismatched image identity %j', (change) => {
        expect(sameIdentity(identity, { ...identity, ...change })).toBe(false);
    });
});

describe('Immutable build metadata', () => {
    const source = 'https://github.com/example/application';

    function fixture(env: string[] = []) {
        const raw = Buffer.from(
            JSON.stringify({
                os: 'linux',
                architecture: 'amd64',
                config: {
                    Labels: {
                        'org.opencontainers.image.source': source,
                        'org.opencontainers.image.revision': 'a'.repeat(40),
                        'org.opencontainers.image.created':
                            '2026-01-01T00:00:00Z',
                    },
                    Env: env,
                },
            }),
        );

        return {
            raw,
            target: {
                ...identity,
                config: `sha256:${createHash('sha256').update(raw).digest('hex')}`,
            },
        };
    }

    test('extracts source revision from verified config bytes', () => {
        const { raw, target } = fixture();

        expect(
            extractBuildMetadata(raw, target, { sources: [source] }),
        ).toMatchObject({
            provider: 'immutable_image_config',
            source,
            revision: 'a'.repeat(40),
        });
    });

    test('rejects tampered config bytes', () => {
        const { raw, target } = fixture();

        expect(
            extractBuildMetadata(
                Buffer.concat([raw, Buffer.from(' ')]),
                target,
                { sources: [source] },
            ),
        ).toBeUndefined();
    });

    test('rejects an unexpected publisher source', () => {
        const { raw, target } = fixture();

        expect(
            extractBuildMetadata(raw, target, {
                sources: ['https://example.com'],
            }),
        ).toBeUndefined();
    });

    test('rejects the wrong platform', () => {
        const { raw, target } = fixture();

        expect(
            extractBuildMetadata(
                raw,
                { ...target, architecture: 'arm64' },
                { sources: [source] },
            ),
        ).toBeUndefined();
    });

    test('exposes only the explicitly supported component version', () => {
        const { raw, target } = fixture([
            'HAPROXY_VERSION=3.4.9',
            'UNRELATED_VALUE=not-exported',
        ]);

        const metadata = extractBuildMetadata(raw, target, {
            sources: [source],
            component: {
                name: 'HAProxy',
                versionVariable: 'HAPROXY_VERSION',
            },
        });

        expect(metadata).toMatchObject({
            component: 'HAProxy',
            componentVersion: '3.4.9',
        });

        expect(JSON.stringify(metadata)).not.toContain('not-exported');
    });

    test('rejects ambiguous component metadata', () => {
        const { raw, target } = fixture([
            'HAPROXY_VERSION=3.4.9',
            'HAPROXY_VERSION=3.4.8',
        ]);

        expect(
            extractBuildMetadata(raw, target, {
                sources: [source],
                component: {
                    name: 'HAProxy',
                    versionVariable: 'HAPROXY_VERSION',
                },
            }),
        ).toBeUndefined();
    });
});
