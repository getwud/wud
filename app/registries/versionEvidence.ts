import { createHash } from 'node:crypto';

export interface ImageIdentity {
    registry: string;
    repository: string;
    os: string;
    architecture: string;
    variant?: string;
    manifest: string;
    config: string;
}

export interface ReleasePolicy {
    components: 3 | 4;
    major?: number;
    stripVPrefix?: boolean;
}

export interface ReleaseAlias {
    tag: string;
    imageTag: string;
    version: string;
}

export interface BuildPolicy {
    sources: readonly string[];
    component?: {
        name: string;
        versionVariable: string;
    };
}

export interface BuildMetadata {
    provider: 'immutable_image_config';
    source: string;
    revision: string;
    created: string;
    manifest: string;
    config: string;
    component?: string;
    componentVersion?: string;
}

const MAX_RELEASES = 30;
const MAX_CANDIDATES = 6;
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

export function isDigest(value: unknown): value is string {
    return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

export function validIdentity(value: ImageIdentity): boolean {
    return Boolean(
        value.registry &&
        value.repository &&
        value.os &&
        value.architecture &&
        isDigest(value.manifest) &&
        isDigest(value.config),
    );
}

export function sameIdentity(
    left: ImageIdentity,
    right: ImageIdentity,
): boolean {
    return (
        validIdentity(left) &&
        validIdentity(right) &&
        left.registry === right.registry &&
        left.repository === right.repository &&
        left.os === right.os &&
        left.architecture === right.architecture &&
        (left.variant ?? '') === (right.variant ?? '') &&
        left.manifest === right.manifest &&
        left.config === right.config
    );
}

export function aliasVersion(
    tag: unknown,
    policy: ReleasePolicy,
): number[] | undefined {
    if (typeof tag !== 'string') return undefined;

    const parts = tag.replace(/^v/, '').split('.');

    if (
        parts.length !== policy.components ||
        !parts.every((part) => /^(?:0|[1-9][0-9]{0,5})$/.test(part))
    ) {
        return undefined;
    }

    const version = parts.map(Number);

    if (policy.major !== undefined && version[0] !== policy.major) {
        return undefined;
    }

    return version;
}

export function compareVersions(
    left: readonly number[],
    right: readonly number[],
): number {
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
        const difference = (left[index] ?? 0) - (right[index] ?? 0);

        if (difference !== 0) return Math.sign(difference);
    }

    return 0;
}

export function aliasReleaseCandidates(
    releases: unknown,
    policy: ReleasePolicy,
): ReleaseAlias[] {
    if (!Array.isArray(releases)) return [];

    const candidates = new Map<
        string,
        { alias: ReleaseAlias; parts: number[] }
    >();

    for (const value of releases.slice(0, MAX_RELEASES)) {
        const release = record(value);

        if (
            !release ||
            release.draft !== false ||
            release.prerelease !== false
        ) {
            continue;
        }

        const tag = release.tag_name;
        const parts = aliasVersion(tag, policy);

        if (typeof tag !== 'string' || !parts) continue;

        const version = parts.join('.');

        // Conflicting normalized release records are ambiguous.
        if (candidates.has(version)) return [];

        candidates.set(version, {
            parts,
            alias: {
                tag,
                version,
                imageTag: policy.stripVPrefix ? tag.replace(/^v/, '') : tag,
            },
        });
    }

    return [...candidates.values()]
        .sort((left, right) => compareVersions(right.parts, left.parts))
        .slice(0, MAX_CANDIDATES)
        .map((candidate) => candidate.alias);
}

/**
 * Resolve matching numbered release aliases for immutable image identities.
 *
 * Lookup is provided by the registry integration. All selected aliases
 * must be checked successfully before a match is accepted.
 */
export async function matchReleaseAliases(
    targets: readonly ImageIdentity[],
    releases: unknown,
    policy: ReleasePolicy,
    lookup: (tag: string) => Promise<ImageIdentity>,
): Promise<(ReleaseAlias | undefined)[] | undefined> {
    if (
        targets.length === 0 ||
        targets.length > 2 ||
        !targets.every(validIdentity)
    ) {
        return undefined;
    }

    const candidates = aliasReleaseCandidates(releases, policy);
    const matches: ReleaseAlias[][] = targets.map(() => []);

    for (const candidate of candidates) {
        let identity: ImageIdentity;

        try {
            identity = await lookup(candidate.imageTag);
        } catch {
            // An incomplete selected release window cannot establish
            // an unambiguous match.
            return undefined;
        }

        if (!validIdentity(identity)) return undefined;

        for (let index = 0; index < targets.length; index++) {
            if (sameIdentity(targets[index], identity)) {
                matches[index].push(candidate);
            }
        }
    }

    return matches.map((matching) =>
        matching.length === 1 ? matching[0] : undefined,
    );
}

/**
 * Extract only explicitly supported publisher build metadata.
 *
 * The supplied bytes must match the immutable config digest.
 * Arbitrary environment variables are never returned.
 */
export function extractBuildMetadata(
    raw: Buffer,
    identity: ImageIdentity,
    policy: BuildPolicy,
): BuildMetadata | undefined {
    if (
        !validIdentity(identity) ||
        raw.length === 0 ||
        raw.length > MAX_CONFIG_BYTES ||
        `sha256:${createHash('sha256').update(raw).digest('hex')}` !==
            identity.config
    ) {
        return undefined;
    }

    let data: Record<string, unknown> | undefined;

    try {
        data = record(JSON.parse(raw.toString('utf8')));
    } catch {
        return undefined;
    }

    if (
        !data ||
        data.os !== identity.os ||
        data.architecture !== identity.architecture ||
        (data.variant ?? '') !== (identity.variant ?? '')
    ) {
        return undefined;
    }

    const config = record(data.config);
    const labels = record(config?.Labels);

    const source = labels?.['org.opencontainers.image.source'];
    const revision = labels?.['org.opencontainers.image.revision'];
    const created = labels?.['org.opencontainers.image.created'];

    if (
        typeof source !== 'string' ||
        !policy.sources.includes(source) ||
        typeof revision !== 'string' ||
        !/^[0-9a-f]{40}$/.test(revision) ||
        typeof created !== 'string' ||
        created.length > 40 ||
        !created.endsWith('Z') ||
        !Number.isFinite(Date.parse(created))
    ) {
        return undefined;
    }

    const result: BuildMetadata = {
        provider: 'immutable_image_config',
        source,
        revision,
        created,
        manifest: identity.manifest,
        config: identity.config,
    };

    if (policy.component) {
        const prefix = `${policy.component.versionVariable}=`;

        const values = Array.isArray(config?.Env)
            ? config.Env.filter(
                  (value): value is string =>
                      typeof value === 'string' && value.startsWith(prefix),
              ).map((value) => value.slice(prefix.length))
            : [];

        if (
            values.length !== 1 ||
            !/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/.test(values[0])
        ) {
            return undefined;
        }

        result.component = policy.component.name;
        result.componentVersion = values[0];
    }

    return result;
}
