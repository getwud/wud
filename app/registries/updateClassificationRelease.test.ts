import { createHash } from 'node:crypto';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import {
    publisherReleaseVersion,
    publisherReleaseHighlights,
    resolvePublisherRelease,
} from './updateClassificationRelease';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const source = 'https://github.com/henrygd/beszel';
const oldRevision = 'a'.repeat(40);
const newRevision = 'b'.repeat(40);
const annotation = 'c'.repeat(40);

function fixture(
    manifest: string,
    version: string,
    revision: string,
    publisher = source,
): VerifiedImageEvidence {
    const configBytes = Buffer.from(
        JSON.stringify({
            os: 'linux',
            architecture: 'amd64',
            config: {
                Labels: {
                    'org.opencontainers.image.source': publisher,
                    'org.opencontainers.image.version': version,
                    'org.opencontainers.image.revision': revision,
                },
            },
        }),
    );

    return {
        identity: {
            registry: 'https://registry-1.docker.io/v2',
            repository: 'henrygd/beszel',
            os: 'linux',
            architecture: 'amd64',
            manifest,
            config: `sha256:${createHash('sha256')
                .update(configBytes)
                .digest('hex')}`,
        },
        configBytes,
    };
}

const installed = fixture(sha('1'), '1.2.3', oldRevision);
const available = fixture(sha('2'), '1.2.4', newRevision);

const pair = {
    installed,
    available,
    installedReference: sha('1'),
    availableReference: sha('2'),
    installedImageId: installed.identity.config,
};

const versions = {
    installed: '1.2.3',
    available: '1.2.4',
};

function publisher(
    options: {
        prerelease?: boolean;
        wrongCommit?: boolean;
        annotated?: boolean;
        wrongAnnotation?: boolean;
        cycle?: boolean;
        prefixOnly?: boolean;
    } = {},
) {
    return jest.fn(async (path: string): Promise<unknown> => {
        const tag = path.split('/').at(-1) ?? '';
        const old = tag.endsWith('1.2.3');

        if (path.includes('/releases/tags/')) {
            if (options.prefixOnly && !tag.startsWith('v')) {
                return undefined;
            }

            return {
                draft: false,
                prerelease: options.prerelease ?? false,
                tag_name: tag,
                body: old
                    ? '- Older release'
                    : '- Improved search\n- Fixed authentication',
            };
        }

        if (path.includes('/git/ref/tags/')) {
            return {
                ref: `refs/tags/${tag}`,
                object: {
                    type: options.annotated && !old ? 'tag' : 'commit',
                    sha: options.wrongCommit
                        ? 'd'.repeat(40)
                        : old
                          ? oldRevision
                          : options.annotated
                            ? annotation
                            : newRevision,
                },
            };
        }

        if (path.includes('/git/tags/')) {
            return {
                sha: options.wrongAnnotation ? 'e'.repeat(40) : annotation,
                object: {
                    type: options.cycle ? 'tag' : 'commit',
                    sha: options.cycle ? annotation : newRevision,
                },
            };
        }

        return undefined;
    });
}

describe('Publisher release version parsing', () => {
    test.each(['1.2.3', 'v1.2.3'])('accepts stable version %s', (version) => {
        expect(publisherReleaseVersion(version)).toEqual([1, 2, 3]);
    });

    test.each([
        'latest',
        '1.2.3-rc1',
        '1.2.3.4',
        '1.02.3',
        '1.2.3+build',
        '9999999.2.3',
        null,
    ])('rejects unsupported version %s', (version) => {
        expect(publisherReleaseVersion(version)).toBeUndefined();
    });
});

describe('Immutable publisher release evidence', () => {
    test('verifies exact installed and available release commits', async () => {
        const lookup = publisher();

        const proof = await resolvePublisherRelease(pair, versions, lookup);

        expect(proof?.provider).toBe('publisher_release_commit');
        expect(proof?.installed.revision).toBe(oldRevision);
        expect(proof?.available.revision).toBe(newRevision);
        expect(proof?.installedImageId).toBe(pair.installedImageId);
        expect(proof?.available.reference).toBe(sha('2'));
        expect(proof?.releaseUrl).toBe(`${source}/releases/tag/1.2.4`);

        expect(proof?.releaseHighlights).toEqual([
            'Improved search',
            'Fixed authentication',
        ]);
        expect(lookup).toHaveBeenCalledTimes(4);
    });

    test('resolves publisher v-prefixed tags', async () => {
        const proof = await resolvePublisherRelease(
            pair,
            versions,
            publisher({ prefixOnly: true }),
        );

        expect(proof?.available.releaseTag).toBe('v1.2.4');
    });

    test('dereferences an annotated tag', async () => {
        const lookup = publisher({ annotated: true });

        const proof = await resolvePublisherRelease(pair, versions, lookup);

        expect(proof?.available.revision).toBe(newRevision);
        expect(lookup).toHaveBeenCalledTimes(5);
    });

    test.each([
        { prerelease: true },
        { wrongCommit: true },
        { annotated: true, wrongAnnotation: true },
        { annotated: true, cycle: true },
    ])('rejects invalid publisher evidence %j', async (options) => {
        expect(
            await resolvePublisherRelease(pair, versions, publisher(options)),
        ).toBeUndefined();
    });

    test.each(['1.2.3', '1.2.2', 'latest'])(
        'rejects non-increasing or unknown version %s',
        async (version) => {
            const lookup = publisher();

            expect(
                await resolvePublisherRelease(
                    pair,
                    { ...versions, available: version },
                    lookup,
                ),
            ).toBeUndefined();

            expect(lookup).not.toHaveBeenCalled();
        },
    );

    test('rejects an unsupported repository', async () => {
        const lookup = publisher();

        expect(
            await resolvePublisherRelease(
                {
                    ...pair,
                    installed: {
                        ...installed,
                        identity: {
                            ...installed.identity,
                            repository: 'another/application',
                        },
                    },
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects mismatched source metadata', async () => {
        const lookup = publisher();

        expect(
            await resolvePublisherRelease(
                {
                    ...pair,
                    available: fixture(
                        sha('2'),
                        versions.available,
                        newRevision,
                        'https://github.com/another/application',
                    ),
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects tampered configuration bytes', async () => {
        const lookup = publisher();

        expect(
            await resolvePublisherRelease(
                {
                    ...pair,
                    available: {
                        ...available,
                        configBytes: Buffer.from('{}'),
                    },
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects an observed version mismatch', async () => {
        const lookup = publisher();

        expect(
            await resolvePublisherRelease(
                pair,
                { ...versions, available: '1.2.5' },
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects identical source revisions', async () => {
        const lookup = publisher();

        expect(
            await resolvePublisherRelease(
                {
                    ...pair,
                    available: fixture(
                        sha('2'),
                        versions.available,
                        oldRevision,
                    ),
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('publisher failure is optional evidence failure', async () => {
        expect(
            await resolvePublisherRelease(pair, versions, async () => {
                throw new Error('Rate limited');
            }),
        ).toBeUndefined();
    });
});

describe('Publisher release highlights', () => {
    test('bounds and cleans publisher text', () => {
        expect(
            publisherReleaseHighlights(
                '## Features\n- First\n- First\n- Second\n- Third\n- Fourth\n- Fifth\n## New Contributors\n- Contributor',
            ),
        ).toEqual(['First', 'Second', 'Third', 'Fourth']);
        expect(
            publisherReleaseHighlights('## New Contributors\n- Contributor'),
        ).toEqual([]);
        expect(publisherReleaseHighlights(null)).toEqual([]);
        expect(
            publisherReleaseHighlights('- ' + 'a'.repeat(1000))[0],
        ).toHaveLength(140);
    });
});
