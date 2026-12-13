import { createHash } from 'node:crypto';
import {
    aliasVersion,
    compareVersions,
    isDigest,
    sameIdentity,
    validIdentity,
} from './versionEvidence';
import type { ImageIdentity } from './versionEvidence';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import type { ResolvedVersion } from './versionEvidenceProviders';
import { publisherReleaseVersion } from './updateClassificationRelease';
import type { VerifiedPublisherRelease } from './updateClassificationRelease';

export interface PackageChange {
    package: string;
    type: string;
    before: string | null;
    after: string | null;
}

export type ClassificationKind =
    | 'identical_platform_image'
    | 'application_update'
    | 'dependency_update'
    | 'application_and_dependency_update'
    | 'unverified';

export interface UpdateClassification {
    classification: ClassificationKind;
    meaningful: boolean | null;
    reason: string;
    applicationChanged: boolean | null;
    changes: PackageChange[];
    release?: {
        installedVersion: string;
        availableVersion: string;
        url: string;
        highlights: string[];
    };
}

export type PackageInventory = ReadonlyMap<string, ReadonlySet<string>>;
export type SbomInventory = ReadonlyMap<string, ReadonlySet<string>>;

export interface VerifiedPackageChanges {
    provider: 'publisher_package_inventory' | 'publisher_spdx';
    installed: ImageIdentity;
    available: ImageIdentity;
    changes: PackageChange[];
    applicationChanged?: boolean | null;
}

/**
 * The registry adapter must resolve both immutable references and bind
 * the installed reference to the reported running image before invoking
 * this pure classification engine.
 */
export interface ClassificationInput {
    installed: VerifiedImageEvidence;
    available: VerifiedImageEvidence;
    installedReference: string;
    availableReference: string;
    installedImageId: string;
    releases?: {
        installed?: ResolvedVersion;
        available?: ResolvedVersion;
    };
    packages?: VerifiedPackageChanges;
    publisherRelease?: VerifiedPublisherRelease;
}

const MAX_INVENTORY_BYTES = 1024 * 1024;
const MAX_PACKAGES = 20000;
const MAX_CHANGES = 512;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

export function packageKey(type: string, name: string): string {
    return JSON.stringify([type, name]);
}

export function sbomKey(
    ecosystem: string,
    name: string,
    qualifiers: string,
    subpath: string,
): string {
    return JSON.stringify([ecosystem, name, qualifiers, subpath]);
}

export function parsePackages(text: string): Map<string, Set<string>> {
    if (Buffer.byteLength(text, 'utf8') > MAX_INVENTORY_BYTES) {
        throw new Error('Package inventory too large');
    }

    const records = new Map<string, Set<string>>();
    let versionCount = 0;

    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();

        if (!trimmed) continue;

        const parts = trimmed.split(/\s+/);

        if (parts[0].toUpperCase() === 'NAME') continue;

        // Publisher inventories may annotate collapsed duplicate occurrences.
        // The count is not a separate package or a version change.
        const annotated =
            parts.length === 5 &&
            /^\(\+[1-9][0-9]* duplicates?\)$/.test(parts.slice(3).join(' '));

        if (parts.length !== 3 && !annotated) {
            throw new Error('Unknown inventory format');
        }

        const [name, version, type] = parts;
        const key = packageKey(type, name);

        const versions = records.get(key) ?? new Set<string>();

        if (!versions.has(version)) versionCount++;

        versions.add(version);
        records.set(key, versions);

        if (versionCount > MAX_PACKAGES) {
            throw new Error('Package inventory exceeds limit');
        }
    }

    if (records.size === 0) {
        throw new Error('Empty package inventory');
    }

    return records;
}

export function packageDiff(
    before: PackageInventory,
    after: PackageInventory,
): PackageChange[] {
    const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
    const changes: PackageChange[] = [];

    for (const key of keys) {
        const oldVersions = before.get(key) ?? new Set<string>();
        const newVersions = after.get(key) ?? new Set<string>();
        const [type, name] = JSON.parse(key) as [string, string];

        if (oldVersions.size === 1 && newVersions.size === 1) {
            const oldVersion = [...oldVersions][0];
            const newVersion = [...newVersions][0];

            if (oldVersion !== newVersion) {
                changes.push({
                    package: name,
                    type,
                    before: oldVersion,
                    after: newVersion,
                });
            }

            continue;
        }

        // Complete publisher inventories may contain coexisting versions.
        // Preserve each version without inferring ambiguous transitions.
        for (const version of [...oldVersions].sort()) {
            if (!newVersions.has(version)) {
                changes.push({
                    package: name,
                    type,
                    before: version,
                    after: null,
                });
            }
        }

        for (const version of [...newVersions].sort()) {
            if (!oldVersions.has(version)) {
                changes.push({
                    package: name,
                    type,
                    before: null,
                    after: version,
                });
            }
        }
    }

    return changes;
}

/**
 * SPDX inventories provide positive evidence from matching identities.
 * An omitted record or ambiguous multi-version record does not prove
 * that a dependency was removed or upgraded.
 */
export function sbomDiff(
    before: SbomInventory,
    after: SbomInventory,
): PackageChange[] {
    const changes: PackageChange[] = [];

    for (const key of [...before.keys()].sort()) {
        const oldVersions = before.get(key);
        const newVersions = after.get(key);

        if (oldVersions?.size !== 1 || newVersions?.size !== 1) {
            continue;
        }

        const oldVersion = [...oldVersions][0];
        const newVersion = [...newVersions][0];

        if (oldVersion === newVersion) continue;

        const [type, name] = JSON.parse(key) as [
            string,
            string,
            string,
            string,
        ];

        changes.push({
            package: name,
            type,
            before: oldVersion,
            after: newVersion,
        });
    }

    return changes;
}

export function linuxserverApplicationChanged(
    installed: string | undefined,
    available: string | undefined,
): boolean | null {
    const before = installed?.match(/^(.+)-ls[0-9]+$/);
    const after = available?.match(/^(.+)-ls[0-9]+$/);

    return before && after ? before[1] !== after[1] : null;
}

function unknown(reason: string): UpdateClassification {
    return {
        classification: 'unverified',
        meaningful: null,
        reason,
        applicationChanged: null,
        changes: [],
    };
}

function sameTarget(left: ImageIdentity, right: ImageIdentity): boolean {
    return (
        validIdentity(left) &&
        validIdentity(right) &&
        left.registry === right.registry &&
        left.repository === right.repository &&
        left.os === right.os &&
        left.architecture === right.architecture &&
        (left.variant ?? '') === (right.variant ?? '')
    );
}

function orderedLayers(evidence: VerifiedImageEvidence): string[] | undefined {
    const raw = evidence.manifestBytes;

    if (
        !Buffer.isBuffer(raw) ||
        raw.length === 0 ||
        raw.length > MAX_MANIFEST_BYTES
    ) {
        return undefined;
    }

    const digest = `sha256:${createHash('sha256').update(raw).digest('hex')}`;

    if (digest !== evidence.identity.manifest) return undefined;

    try {
        const manifest = JSON.parse(raw.toString('utf8'));

        if (
            manifest?.schemaVersion !== 2 ||
            manifest.config?.digest !== evidence.identity.config ||
            !Array.isArray(manifest.layers)
        ) {
            return undefined;
        }

        const layers: string[] = [];

        for (const layer of manifest.layers) {
            if (
                !isDigest(layer?.digest) ||
                typeof layer.mediaType !== 'string' ||
                !layer.mediaType ||
                !Number.isSafeInteger(layer.size) ||
                layer.size < 0
            ) {
                return undefined;
            }

            layers.push(
                JSON.stringify([layer.digest, layer.mediaType, layer.size]),
            );
        }

        return layers;
    } catch {
        return undefined;
    }
}

function identicalPlatform(
    installed: VerifiedImageEvidence,
    available: VerifiedImageEvidence,
): boolean {
    if (sameIdentity(installed.identity, available.identity)) {
        return true;
    }

    if (installed.identity.config !== available.identity.config) {
        return false;
    }

    const before = orderedLayers(installed);
    const after = orderedLayers(available);

    return (
        before !== undefined &&
        after !== undefined &&
        before.length === after.length &&
        before.every((value, index) => value === after[index])
    );
}

function releaseApplicationChanged(input: ClassificationInput): boolean | null {
    const before = input.releases?.installed;
    const after = input.releases?.available;

    if (
        before?.kind !== 'release_alias' ||
        after?.kind !== 'release_alias' ||
        before.reference !== input.installedReference ||
        after.reference !== input.availableReference ||
        before.installedImageId !== input.installedImageId ||
        !sameIdentity(before.identity, input.installed.identity) ||
        !sameIdentity(after.identity, input.available.identity)
    ) {
        return null;
    }

    const components = before.version.split('.').length;

    if (components !== 3 && components !== 4) return null;

    const oldVersion = aliasVersion(before.version, { components });
    const newVersion = aliasVersion(after.version, { components });

    if (!oldVersion || !newVersion) return null;

    const comparison = compareVersions(newVersion, oldVersion);

    return comparison > 0 ? true : comparison === 0 ? false : null;
}

function publisherApplicationChanged(
    input: ClassificationInput,
): boolean | null {
    const proof = input.publisherRelease;

    if (
        !proof ||
        proof.provider !== 'publisher_release_commit' ||
        proof.installedImageId !== input.installedImageId ||
        proof.installed.reference !== input.installedReference ||
        proof.available.reference !== input.availableReference ||
        !sameIdentity(proof.installed.identity, input.installed.identity) ||
        !sameIdentity(proof.available.identity, input.available.identity) ||
        !/^[0-9a-f]{40}$/.test(proof.installed.revision) ||
        !/^[0-9a-f]{40}$/.test(proof.available.revision) ||
        proof.installed.revision === proof.available.revision
    ) {
        return null;
    }

    const before = publisherReleaseVersion(proof.installed.version);
    const after = publisherReleaseVersion(proof.available.version);
    const beforeTag = publisherReleaseVersion(proof.installed.releaseTag);
    const afterTag = publisherReleaseVersion(proof.available.releaseTag);

    if (
        !before ||
        !after ||
        !beforeTag ||
        !afterTag ||
        compareVersions(before, beforeTag) !== 0 ||
        compareVersions(after, afterTag) !== 0
    ) {
        return null;
    }

    return compareVersions(after, before) > 0 ? true : null;
}

export function classifyVerifiedPair(
    input: ClassificationInput,
): UpdateClassification {
    const { installed, available } = input;

    if (
        !sameTarget(installed.identity, available.identity) ||
        !isDigest(input.installedReference) ||
        !isDigest(input.availableReference) ||
        !isDigest(input.installedImageId)
    ) {
        return unknown('Incompatible image identities');
    }

    if (identicalPlatform(installed, available)) {
        return {
            classification: 'identical_platform_image',
            meaningful: false,
            reason: 'Identical platform configuration and ordered layers',
            applicationChanged: false,
            changes: [],
        };
    }

    let applicationChanged =
        releaseApplicationChanged(input) ?? publisherApplicationChanged(input);

    const packages = input.packages;

    const validPackages =
        packages !== undefined &&
        sameIdentity(packages.installed, installed.identity) &&
        sameIdentity(packages.available, available.identity) &&
        packages.changes.length <= MAX_CHANGES;

    const changes = validPackages ? [...packages.changes] : [];

    // Only a verified publisher inventory provider may supply
    // LinuxServer-specific application version comparisons.
    if (
        validPackages &&
        packages.provider === 'publisher_package_inventory' &&
        applicationChanged === null &&
        changes.length > 0
    ) {
        applicationChanged = packages.applicationChanged ?? null;
    }

    const proof = input.publisherRelease;
    const release =
        proof &&
        publisherApplicationChanged(input) === true &&
        /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(proof.source) &&
        proof.releaseUrl ===
            `${proof.source}/releases/tag/${proof.available.releaseTag}`
            ? {
                  installedVersion: proof.installed.version,
                  availableVersion: proof.available.version,
                  url: proof.releaseUrl,
                  highlights: proof.releaseHighlights ?? [],
              }
            : undefined;

    if (applicationChanged === true && changes.length > 0) {
        return {
            classification: 'application_and_dependency_update',
            meaningful: true,
            reason: `Verified application version change and ${changes.length} publisher package changes`,
            applicationChanged,
            changes,
            ...(release ? { release } : {}),
        };
    }

    if (applicationChanged === true) {
        return {
            classification: 'application_update',
            meaningful: true,
            reason: 'Verified increasing application release version',
            applicationChanged,
            changes,
            ...(release ? { release } : {}),
        };
    }

    if (changes.length > 0) {
        return {
            classification: 'dependency_update',
            meaningful: true,
            reason: `${changes.length} verified publisher package changes`,
            applicationChanged,
            changes,
        };
    }

    return {
        ...unknown(
            'No verified functional changes established; other image changes remain unverified',
        ),
        applicationChanged,
    };
}
