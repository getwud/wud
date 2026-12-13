import { createHash } from 'node:crypto';
import { compareVersions, isDigest, validIdentity } from './versionEvidence';
import type { ImageIdentity } from './versionEvidence';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import type { VerifiedImagePair } from './updateClassificationProviders';

type PublisherLookup = (path: string, signal: AbortSignal) => Promise<unknown>;

interface ReleaseRole {
    identity: ImageIdentity;
    reference: string;
    version: string;
    revision: string;
    releaseTag: string;
}

export interface VerifiedPublisherRelease {
    provider: 'publisher_release_commit';
    source: string;
    installedImageId: string;
    installed: ReleaseRole;
    available: ReleaseRole;
    evidenceUrl: string;
    releaseUrl: string;
    releaseHighlights?: string[];
}

const HUB = 'https://registry-1.docker.io/v2';
const GHCR = 'https://ghcr.io/v2';

const SOURCES: Readonly<Record<string, string>> = {
    [`${HUB}/henrygd/beszel`]: 'henrygd/beszel',
    [`${HUB}/henrygd/beszel-agent`]: 'henrygd/beszel',
    [`${GHCR}/gethomepage/homepage`]: 'gethomepage/homepage',
    [`${GHCR}/immich-app/immich-server`]: 'immich-app/immich',
    [`${GHCR}/immich-app/immich-machine-learning`]: 'immich-app/immich',
    [`${HUB}/getwud/wud`]: 'getwud/wud',
    [`${GHCR}/flaresolverr/flaresolverr`]: 'FlareSolverr/FlareSolverr',
    [`${GHCR}/seerr-team/seerr`]: 'seerr-team/seerr',
};

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_REQUESTS = 24;

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function revision(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

export function publisherReleaseVersion(
    version: unknown,
): number[] | undefined {
    if (typeof version !== 'string') return undefined;

    const match = version.match(
        /^v?(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/,
    );

    return match ? match.slice(1).map(Number) : undefined;
}

function verifiedLabels(
    evidence: VerifiedImageEvidence,
    source: string,
    observedVersion: string,
): { version: string; revision: string } | undefined {
    const raw = evidence.configBytes;

    if (
        !validIdentity(evidence.identity) ||
        !Buffer.isBuffer(raw) ||
        raw.length === 0 ||
        raw.length > MAX_CONFIG_BYTES ||
        `sha256:${createHash('sha256').update(raw).digest('hex')}` !==
            evidence.identity.config
    ) {
        return undefined;
    }

    try {
        const config = record(JSON.parse(raw.toString('utf8')));

        if (
            config?.os !== evidence.identity.os ||
            config?.architecture !== evidence.identity.architecture ||
            (config?.variant ?? '') !== (evidence.identity.variant ?? '')
        ) {
            return undefined;
        }

        const labels = record(record(config.config)?.Labels);
        const actualSource = labels?.['org.opencontainers.image.source'];
        const version = labels?.['org.opencontainers.image.version'];
        const commit = labels?.['org.opencontainers.image.revision'];

        if (
            typeof actualSource !== 'string' ||
            actualSource.toLowerCase() !== source.toLowerCase() ||
            typeof version !== 'string' ||
            version !== observedVersion ||
            !publisherReleaseVersion(version) ||
            !revision(commit)
        ) {
            return undefined;
        }

        return { version, revision: commit };
    } catch {
        return undefined;
    }
}

async function releaseCommit(
    repository: string,
    tag: string,
    request: (path: string) => Promise<unknown>,
): Promise<string | undefined> {
    const response = record(
        await request(
            `repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`,
        ),
    );

    if (response?.ref !== `refs/tags/${tag}`) {
        return undefined;
    }

    let object = record(response.object);

    const visited = new Set<string>();

    for (let depth = 0; depth < 4; depth++) {
        const sha = object?.sha;

        if (!revision(sha) || visited.has(sha)) {
            return undefined;
        }

        visited.add(sha);

        if (object?.type === 'commit') return sha;

        if (object?.type !== 'tag') return undefined;

        const annotated = record(
            await request(`repos/${repository}/git/tags/${sha}`),
        );

        if (annotated?.sha !== sha) return undefined;

        object = record(annotated.object);
    }

    return undefined;
}

export function publisherReleaseHighlights(body: unknown): string[] {
    if (typeof body !== 'string') return [];
    const highlights = new Set<string>();
    let skip = false;
    for (const raw of body.slice(0, 65536).split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('#')) {
            skip = /contributors|full changelog/i.test(line);
            continue;
        }
        if (skip || !/^[-*+]\s/.test(line)) continue;
        const text = line
            .slice(2)
            .replace(/\s+by\s+@\S+.*$/i, '')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/https?:\/\/\S+/gi, '')
            .replace(/[`*]/g, '')
            .trim();
        if (
            !text ||
            /[<>]/.test(text) ||
            [...text].some((ch) => {
                const cp = ch.codePointAt(0) ?? 0;
                return (
                    cp < 32 ||
                    (cp >= 127 && cp <= 159) ||
                    (cp >= 8234 && cp <= 8238) ||
                    (cp >= 8294 && cp <= 8297)
                );
            })
        )
            continue;
        highlights.add(
            text.length <= 140 ? text : `${text.slice(0, 137).trimEnd()}...`,
        );
        if (highlights.size === 4) break;
    }
    return [...highlights];
}

async function verifyRelease(
    repository: string,
    version: string,
    commit: string,
    request: (path: string) => Promise<unknown>,
): Promise<{ tag: string; highlights: string[] } | undefined> {
    const plain = version.replace(/^v/, '');

    for (const tag of new Set([version, `v${plain}`, plain])) {
        const release = record(
            await request(
                `repos/${repository}/releases/tags/${encodeURIComponent(tag)}`,
            ),
        );

        if (
            release?.tag_name !== tag ||
            release.draft !== false ||
            release.prerelease !== false
        ) {
            continue;
        }

        if ((await releaseCommit(repository, tag, request)) === commit) {
            return {
                tag,
                highlights: publisherReleaseHighlights(release.body),
            };
        }
    }

    return undefined;
}

/**
 * Verify increasing published releases against immutable
 * image configurations and exact Git tag commit identities.
 *
 * The caller supplies the shared bounded publisher transport.
 * Publisher metadata alone is never sufficient proof.
 */
export async function resolvePublisherRelease(
    pair: VerifiedImagePair,
    versions: { installed: string; available: string },
    lookup: PublisherLookup,
): Promise<VerifiedPublisherRelease | undefined> {
    const before = pair.installed.identity;
    const after = pair.available.identity;

    const repository = SOURCES[`${before.registry}/${before.repository}`];

    if (
        !repository ||
        before.registry !== after.registry ||
        before.repository !== after.repository ||
        before.os !== after.os ||
        before.architecture !== after.architecture ||
        (before.variant ?? '') !== (after.variant ?? '') ||
        !isDigest(pair.installedReference) ||
        !isDigest(pair.availableReference) ||
        !isDigest(pair.installedImageId)
    ) {
        return undefined;
    }

    const oldVersion = publisherReleaseVersion(versions.installed);
    const newVersion = publisherReleaseVersion(versions.available);

    if (
        !oldVersion ||
        !newVersion ||
        compareVersions(newVersion, oldVersion) <= 0
    ) {
        return undefined;
    }

    const source = `https://github.com/${repository}`;

    const installed = verifiedLabels(
        pair.installed,
        source,
        versions.installed,
    );

    const available = verifiedLabels(
        pair.available,
        source,
        versions.available,
    );

    if (!installed || !available || installed.revision === available.revision) {
        return undefined;
    }

    const signal = AbortSignal.timeout(40000);

    let requests = 0;

    const request = async (path: string) => {
        signal.throwIfAborted();

        if (++requests > MAX_REQUESTS) {
            throw new Error('Release lookup budget exhausted');
        }

        const response = await lookup(path, signal);

        signal.throwIfAborted();

        return response;
    };

    try {
        const installedTag = await verifyRelease(
            repository,
            installed.version,
            installed.revision,
            request,
        );

        if (!installedTag) return undefined;

        const availableTag = await verifyRelease(
            repository,
            available.version,
            available.revision,
            request,
        );

        if (!availableTag) return undefined;

        return {
            provider: 'publisher_release_commit',
            source,
            installedImageId: pair.installedImageId,
            installed: {
                ...installed,
                identity: before,
                reference: pair.installedReference,
                releaseTag: installedTag.tag,
            },
            available: {
                ...available,
                identity: after,
                reference: pair.availableReference,
                releaseTag: availableTag.tag,
            },
            evidenceUrl: `${source}/compare/${installed.revision}...${available.revision}`,
            releaseUrl: `${source}/releases/tag/${availableTag.tag}`,
            releaseHighlights: availableTag.highlights,
        };
    } catch {
        return undefined;
    }
}
