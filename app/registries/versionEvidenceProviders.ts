import type { ContainerImage } from '../model/container';
import {
    BuildMetadata,
    BuildPolicy,
    ImageIdentity,
    ReleasePolicy,
    compareVersions,
    extractBuildMetadata,
    isDigest,
    matchReleaseAliases,
    sameIdentity,
    validIdentity,
} from './versionEvidence';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';

type ImageLookup = (
    image: ContainerImage,
    reference: string,
) => Promise<VerifiedImageEvidence>;

export interface DevelopmentVersion {
    version: string;
    releaseTag: string;
    branch: string;
    source: string;
    revision: string;
    verifiedAt: number;
}

interface EvidenceBase {
    installedImageId?: string;
    reference: string;
    identity: ImageIdentity;
    verifiedAt: number;
}

export type ResolvedVersion =
    | (EvidenceBase & {
          kind: 'release_alias';
          version: string;
          releaseTag: string;
          imageTag: string;
      })
    | (EvidenceBase & {
          kind: 'build';
          metadata: BuildMetadata;
          development?: DevelopmentVersion;
      });

export interface VersionEvidenceOptions {
    image: ContainerImage;
    installedReference?: string;
    availableReference?: string;
    lookup: ImageLookup;
    release?: {
        policy: ReleasePolicy;
        releases: unknown;
    };
    build?: BuildPolicy;
    development?: {
        releases: unknown;
        compare: (revision: string) => Promise<unknown>;
    };
    now?: number;
}

export interface ResolvedVersions {
    installed?: ResolvedVersion;
    available?: ResolvedVersion;
}

const DEVELOPMENT_SOURCE = 'https://github.com/passteque/gluetun';

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function matchesImage(identity: ImageIdentity, image: ContainerImage): boolean {
    return (
        validIdentity(identity) &&
        identity.registry === image.registry.url &&
        identity.repository === image.name &&
        identity.os === image.os &&
        identity.architecture === image.architecture &&
        (identity.variant ?? '') === (image.variant ?? '')
    );
}

/**
 * Port of the existing publisher-declared development lineage logic.
 * A source revision alone never establishes a development version.
 */
export function developmentTarget(
    releases: unknown,
    created: string,
    now: number,
): { version: string; releaseTag: string } | undefined {
    if (!Array.isArray(releases)) return undefined;

    const published = releases
        .slice(0, 30)
        .map(record)
        .filter(
            (release): release is Record<string, unknown> =>
                release !== undefined &&
                release.draft === false &&
                typeof release.published_at === 'string' &&
                Number.isFinite(Date.parse(release.published_at)),
        )
        .map((release) => ({
            release,
            time: Date.parse(release.published_at as string),
        }))
        .sort((left, right) => right.time - left.time);

    const latest = published[0];

    if (!latest || latest.release.prerelease !== true) {
        return undefined;
    }

    const built = Date.parse(created);

    if (
        !Number.isFinite(built) ||
        !Number.isFinite(now) ||
        built < latest.time ||
        built > now ||
        now - latest.time > 90 * 86400000
    ) {
        return undefined;
    }

    const body = latest.release.body;

    if (typeof body !== 'string') return undefined;

    const declarations = new Set(
        Array.from(
            body.matchAll(
                /\bmaster branch\s*\(aka\s+v?([0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6})\)/gi,
            ),
            (match) => match[1],
        ),
    );

    if (declarations.size !== 1) return undefined;

    const version = [...declarations][0];
    const target = version.split('.').map(Number);

    for (const item of published) {
        const tag = item.release.tag_name;

        if (typeof tag !== 'string') continue;

        const match = tag.match(/^v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:[-+].*)?$/);

        if (match && compareVersions(match.slice(1).map(Number), target) >= 0) {
            return undefined;
        }
    }

    const releaseTag = latest.release.tag_name;

    if (
        typeof releaseTag !== 'string' ||
        !/^v[0-9]+\.[0-9]+\.[0-9]+-rc[0-9]+$/.test(releaseTag)
    ) {
        return undefined;
    }

    return {
        version: `${version}-dev`,
        releaseTag,
    };
}

export async function resolveDevelopmentVersion(
    metadata: BuildMetadata,
    releases: unknown,
    compare: (revision: string) => Promise<unknown>,
    now: number,
): Promise<DevelopmentVersion | undefined> {
    if (
        metadata.source !== DEVELOPMENT_SOURCE ||
        !/^[0-9a-f]{40}$/.test(metadata.revision)
    ) {
        return undefined;
    }

    const target = developmentTarget(releases, metadata.created, now);

    if (!target) return undefined;

    let comparison: Record<string, unknown> | undefined;

    try {
        comparison = record(await compare(metadata.revision));
    } catch {
        return undefined;
    }

    if (
        !comparison ||
        !['ahead', 'identical'].includes(String(comparison.status)) ||
        comparison.behind_by !== 0 ||
        record(comparison.base_commit)?.sha !== metadata.revision ||
        record(comparison.merge_base_commit)?.sha !== metadata.revision
    ) {
        return undefined;
    }

    return {
        ...target,
        branch: 'master',
        source: `${DEVELOPMENT_SOURCE}/releases/tag/${target.releaseTag}`,
        revision: metadata.revision,
        verifiedAt: now,
    };
}

/**
 * Resolve installed and available images independently.
 *
 * Callers supply bounded, authenticated registry lookups
 * and publisher release data. No network endpoints or
 * arbitrary image environment variables are exposed here.
 */
export async function resolveVersions(
    options: VersionEvidenceOptions,
): Promise<ResolvedVersions> {
    const { image, lookup, release, build, development } = options;

    const now = options.now ?? Date.now();

    if (image.upstream || (!release && !build) || !Number.isFinite(now)) {
        return {};
    }

    const roles: Array<{
        role: 'installed' | 'available';
        reference: string;
        evidence: VerifiedImageEvidence;
    }> = [];

    for (const role of ['installed', 'available'] as const) {
        const reference =
            role === 'installed'
                ? options.installedReference
                : options.availableReference;

        if (!isDigest(reference)) continue;

        if (role === 'installed' && !isDigest(image.id)) {
            continue;
        }

        try {
            const evidence = await lookup(image, reference);

            if (!matchesImage(evidence.identity, image)) {
                continue;
            }

            if (
                role === 'installed' &&
                ![
                    reference,
                    evidence.identity.manifest,
                    evidence.identity.config,
                ].includes(image.id)
            ) {
                // Docker may report the parent image index as its ID,
                // while WUD tracks the platform-specific manifest.
                // Resolve the alternate immutable identity and require
                // both to identify exactly the same platform image.
                const alternate = await lookup(image, image.id);

                if (!sameIdentity(evidence.identity, alternate.identity)) {
                    continue;
                }
            }

            roles.push({ role, reference, evidence });
        } catch {
            // Optional evidence failures must not fail image monitoring.
            continue;
        }
    }

    if (roles.length === 0) return {};

    const aliases = release
        ? await matchReleaseAliases(
              roles.map((item) => item.evidence.identity),
              release.releases,
              release.policy,
              async (tag) => {
                  const evidence = await lookup(image, tag);

                  if (!matchesImage(evidence.identity, image)) {
                      throw new Error('Release image identity mismatch');
                  }

                  return evidence.identity;
              },
          )
        : undefined;

    const resolved: ResolvedVersions = {};

    for (let index = 0; index < roles.length; index++) {
        const { role, reference, evidence } = roles[index];

        const base: EvidenceBase = {
            ...(role === 'installed' ? { installedImageId: image.id } : {}),
            reference,
            identity: evidence.identity,
            verifiedAt: now,
        };

        const alias = aliases?.[index];

        if (alias) {
            resolved[role] = {
                ...base,
                kind: 'release_alias',
                version: alias.version,
                releaseTag: alias.tag,
                imageTag: alias.imageTag,
            };

            continue;
        }

        if (!build) continue;

        const metadata = extractBuildMetadata(
            evidence.configBytes,
            evidence.identity,
            build,
        );

        if (!metadata) continue;

        const lineage =
            development && !metadata.component
                ? await resolveDevelopmentVersion(
                      metadata,
                      development.releases,
                      development.compare,
                      now,
                  )
                : undefined;

        resolved[role] = {
            ...base,
            kind: 'build',
            metadata,
            ...(lineage ? { development: lineage } : {}),
        };
    }

    return resolved;
}
