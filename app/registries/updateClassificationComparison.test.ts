import { createHash } from 'node:crypto';
import { resolvePublisherComparison } from './updateClassificationComparison';
import type { PublisherComparisonCache } from './updateClassificationComparison';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';

const source = 'https://github.com/example/publisher';
const oldRevision = 'a'.repeat(40);
const newRevision = 'b'.repeat(40);
const sha = (value: string) => `sha256:${value.repeat(64)}`;
const signal = new AbortController().signal;
const policy = {
    sources: [source],
    component: {
        name: 'Example component',
        versionVariable: 'COMPONENT_VERSION',
    },
};

function fixture(
    manifest: string,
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
                    'org.opencontainers.image.revision': revision,
                    'org.opencontainers.image.created': '2026-01-01T00:00:00Z',
                },
                Env: ['COMPONENT_VERSION=1.2.3'],
            },
        }),
    );

    return {
        identity: {
            registry: 'https://registry-1.docker.io/v2',
            repository: 'example/publisher',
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

const installed = fixture(sha('1'), oldRevision);
const available = fixture(sha('2'), newRevision);
const pair = {
    installed,
    available,
    installedReference: sha('1'),
    availableReference: sha('2'),
    installedImageId: installed.identity.config,
};

function comparison() {
    return {
        status: 'ahead',
        base_commit: { sha: oldRevision },
        merge_base_commit: { sha: oldRevision },
        total_commits: 2,
        ahead_by: 2,
        behind_by: 0,
        commits: [
            {
                sha: 'c'.repeat(40),
                commit: { message: 'Improve routing\nAdditional context' },
            },
            {
                sha: newRevision,
                commit: { message: 'Merge pull request #123' },
            },
        ],
    };
}

describe('Verified publisher source comparisons', () => {
    test('binds generic source highlights and component versions to the pair', async () => {
        const lookup = jest.fn(async () => comparison());
        const cache: PublisherComparisonCache = new Map();

        const result = await resolvePublisherComparison(
            pair,
            policy,
            lookup,
            signal,
            cache,
        );

        expect(result).toEqual({
            installed: installed.identity,
            available: available.identity,
            commitCount: 2,
            highlights: ['Improve routing'],
            url: `${source}/compare/${oldRevision}...${newRevision}`,
            component: {
                name: 'Example component',
                before: '1.2.3',
                after: '1.2.3',
            },
        });

        await resolvePublisherComparison(pair, policy, lookup, signal, cache);
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(lookup).toHaveBeenCalledWith(
            `repos/example/publisher/compare/${oldRevision}...${newRevision}`,
            signal,
        );
    });

    test.each([
        { status: 'diverged' },
        { merge_base_commit: { sha: 'd'.repeat(40) } },
        { total_commits: 3 },
        { commits: [comparison().commits[0]] },
        { behind_by: 1 },
    ])(
        'withholds incomplete or incompatible comparisons: %p',
        async (change) => {
            expect(
                await resolvePublisherComparison(
                    pair,
                    policy,
                    async () => ({ ...comparison(), ...change }),
                    signal,
                ),
            ).toBeUndefined();
        },
    );

    test('does not query unsupported sources or tampered image configs', async () => {
        const lookup = jest.fn(async () => comparison());

        expect(
            await resolvePublisherComparison(
                pair,
                { sources: ['https://github.com/another/publisher'] },
                lookup,
                signal,
            ),
        ).toBeUndefined();

        expect(
            await resolvePublisherComparison(
                {
                    ...pair,
                    available: { ...available, configBytes: Buffer.from('{}') },
                },
                policy,
                lookup,
                signal,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });
});
