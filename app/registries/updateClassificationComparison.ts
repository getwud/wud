import { isDigest, extractBuildMetadata } from './versionEvidence';
import type { BuildPolicy, ImageIdentity } from './versionEvidence';
import type { VerifiedImagePair } from './updateClassificationProviders';

interface ComparisonDetails {
    url: string;
    commitCount: number;
    highlights: string[];
}

export interface PublisherComparison extends ComparisonDetails {
    installed: ImageIdentity;
    available: ImageIdentity;
    component?: {
        name: string;
        before: string;
        after: string;
    };
}

export type PublisherComparisonCache = Map<
    string,
    { checked: number; details: ComparisonDetails }
>;

type PublisherLookup = (path: string, signal: AbortSignal) => Promise<unknown>;

const MAX_COMMITS = 100;
const CACHE_TTL = 7 * 86400000;
const MAX_CACHE_ENTRIES = 128;

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function title(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;

    const first = value.split(/\r?\n/, 1)[0].trim();

    if (
        !first ||
        first.length > 140 ||
        /^merge\b/i.test(first) ||
        /https?:\/\//i.test(first) ||
        [...first].some((character) => {
            const code = character.codePointAt(0)!;
            return code < 32 || (code >= 127 && code <= 159);
        })
    ) {
        return undefined;
    }

    return first;
}

/**
 * Optional source context, not evidence that an application changed or that
 * a vulnerability was fixed. Only complete forward comparisons from verified
 * immutable image configs and a configured publisher source are accepted.
 */
export async function resolvePublisherComparison(
    pair: VerifiedImagePair,
    policy: BuildPolicy,
    lookup: PublisherLookup,
    signal: AbortSignal,
    cache?: PublisherComparisonCache,
): Promise<PublisherComparison | undefined> {
    const installed = pair.installed.identity;
    const available = pair.available.identity;

    if (
        installed.registry !== available.registry ||
        installed.repository !== available.repository ||
        installed.os !== available.os ||
        installed.architecture !== available.architecture ||
        (installed.variant ?? '') !== (available.variant ?? '') ||
        !isDigest(pair.installedReference) ||
        !isDigest(pair.availableReference) ||
        !isDigest(pair.installedImageId) ||
        signal.aborted
    ) {
        return undefined;
    }

    const before = extractBuildMetadata(
        pair.installed.configBytes,
        installed,
        policy,
    );
    const after = extractBuildMetadata(
        pair.available.configBytes,
        available,
        policy,
    );

    if (
        !before ||
        !after ||
        before.source !== after.source ||
        before.revision === after.revision ||
        !/^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(
            before.source,
        )
    ) {
        return undefined;
    }

    const range = `${before.revision}...${after.revision}`;
    const url = `${before.source}/compare/${range}`;
    const cached = cache?.get(url);
    const now = Date.now();
    let details: ComparisonDetails | undefined;

    if (
        cached &&
        now >= cached.checked &&
        now - cached.checked < CACHE_TTL
    ) {
        details = cached.details;
    } else {
        const repository = before.source.slice('https://github.com/'.length);
        const data = record(
            await lookup(`repos/${repository}/compare/${range}`, signal),
        );
        signal.throwIfAborted();

        const count = data?.total_commits;
        const commits = data?.commits;

        if (
            data?.status !== 'ahead' ||
            record(data.base_commit)?.sha !== before.revision ||
            record(data.merge_base_commit)?.sha !== before.revision ||
            data.behind_by !== 0 ||
            typeof count !== 'number' ||
            !Number.isInteger(count) ||
            count < 1 ||
            count > MAX_COMMITS ||
            data.ahead_by !== count ||
            !Array.isArray(commits) ||
            commits.length !== count ||
            record(commits.at(-1))?.sha !== after.revision
        ) {
            return undefined;
        }

        const seen = new Set<string>();
        const highlights = new Set<string>();

        for (const item of commits) {
            const commit = record(item);
            const sha = commit?.sha;

            if (
                typeof sha !== 'string' ||
                !/^[0-9a-f]{40}$/.test(sha) ||
                sha === before.revision ||
                seen.has(sha)
            ) {
                return undefined;
            }

            seen.add(sha);

            const headline = title(record(commit?.commit)?.message);

            if (headline) highlights.add(headline);
        }

        details = {
            url,
            commitCount: count,
            highlights: [...highlights].slice(0, 4),
        };

        if (cache) {
            cache.delete(url);
            cache.set(url, { checked: now, details });

            while (cache.size > MAX_CACHE_ENTRIES) {
                const key = cache.keys().next().value;

                if (key === undefined) break;

                cache.delete(key);
            }
        }
    }

    const component =
        before.component &&
        before.component === after.component &&
        before.componentVersion &&
        after.componentVersion
            ? {
                  name: before.component,
                  before: before.componentVersion,
                  after: after.componentVersion,
              }
            : undefined;

    return {
        ...details,
        installed,
        available,
        ...(component ? { component } : {}),
    };
}
