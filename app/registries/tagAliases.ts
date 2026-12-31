import semver from 'semver';
import { isHttpError } from '../http/client';
import type { ContainerImage } from '../model/container';
import { isDigest } from './imageManifest';
import type { RegistryManifest } from './Registry';

const HIT_MS = 6 * 60 * 60 * 1000;
const MISS_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 1024;

/** Check every spelling of each version. OCI tag order is lexicographic. */
export function aliasWindow(tags: string[]): string[] {
    const versions = new Map<string, Set<string>>();
    for (const tag of tags) {
        if (!/^v?\d+\.\d+\.\d+$/.test(tag)) continue;
        const version = semver.valid(tag);
        if (!version) continue;
        if (!versions.has(version)) versions.set(version, new Set());
        versions.get(version).add(tag);
    }
    return [...versions.keys()]
        .sort(semver.rcompare)
        .slice(0, 6)
        .flatMap((version) => [...versions.get(version)]);
}

/** Only roots and platform descriptors verified by getImageManifestDigest qualify. */
function verifiedDigests(manifest?: RegistryManifest): string[] {
    const target = manifest?.versionTarget;
    if (
        manifest?.version !== 2 ||
        !isDigest(manifest.digest) ||
        !target ||
        target.createdOnly
    )
        return [];
    if (isDigest(target.config?.digest)) return [manifest.digest];
    if (
        target.child?.digest === manifest.digest &&
        isDigest(manifest.indexDigest)
    ) {
        return [manifest.digest, manifest.indexDigest];
    }
    return [];
}

export type TagAlias = { version: string; digest: string };

/** Per registry. Share only the active scan, then cache answers by immutable identity. */
export class TagAliasCache {
    private readonly entries = new Map<
        string,
        { version?: string; until: number }
    >();
    private readonly scans = new Map<string, Promise<TagAlias[]>>();
    private readonly deferred = new Map<string, number>();

    async resolve(
        image: ContainerImage,
        manifests: readonly (RegistryManifest | undefined)[],
        scan: () => Promise<TagAlias[]>,
        retryAfter: (error: unknown) => number | undefined,
    ): Promise<(string | undefined)[]> {
        if (!image.os || !image.architecture)
            return manifests.map(() => undefined);
        const repo = JSON.stringify([
            image.registry.name,
            image.registry.url,
            image.name,
        ]);
        const digests = manifests.map(verifiedDigests);
        const keys = digests.map((ids) =>
            ids.length
                ? JSON.stringify([
                      repo,
                      image.os,
                      image.architecture,
                      image.variant,
                      ids,
                  ])
                : undefined,
        );
        const now = Date.now();
        // A busy registry may evict answers, never a live Retry-After deadline.
        for (const [key, until] of this.deferred) {
            if (until <= now) this.deferred.delete(key);
        }
        for (const [key, value] of this.entries) {
            if (value.until <= now) this.entries.delete(key);
        }
        if (
            !this.deferred.has(repo) &&
            keys.some((key) => key && !this.entries.has(key))
        ) {
            if (!this.scans.has(repo)) {
                this.scans.set(
                    repo,
                    scan()
                        .catch((error) => {
                            const delay = retryAfter(error);
                            if (
                                (isHttpError(error) && error.status === 429) ||
                                delay
                            ) {
                                this.deferred.set(
                                    repo,
                                    Date.now() + Math.max(MISS_MS, delay ?? 0),
                                );
                            }
                            return [];
                        })
                        .finally(() => this.scans.delete(repo)),
                );
            }
            const aliases = await this.scans.get(repo);
            keys.forEach((key, index) => {
                if (!key || this.entries.has(key)) return;
                const matches = new Set(
                    aliases
                        .filter((alias) =>
                            digests[index].includes(alias.digest),
                        )
                        .map((alias) => alias.version),
                );
                const version =
                    matches.size === 1 ? [...matches][0] : undefined;
                if (this.entries.size >= MAX_ENTRIES) {
                    this.entries.delete(this.entries.keys().next().value);
                }
                this.entries.set(key, {
                    version,
                    until: Date.now() + (version ? HIT_MS : MISS_MS),
                });
            });
        }
        return keys.map((key) => this.entries.get(key)?.version);
    }
}
