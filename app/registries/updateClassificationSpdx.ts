import { createHash } from 'node:crypto';
import { isDigest, validIdentity } from './versionEvidence';
import type { ImageIdentity } from './versionEvidence';
import { sbomDiff, sbomKey } from './updateClassification';
import type { VerifiedPackageChanges } from './updateClassification';
import type { VerifiedImagePair } from './updateClassificationProviders';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';

type RawLookup = (
    path: string,
    accept: string,
    maxBytes: number,
    signal: AbortSignal,
) => Promise<Buffer>;

type RecordValue = Record<string, unknown>;

const HUB = 'https://registry-1.docker.io/v2';

const REPOSITORIES = new Set([
    'henrygd/beszel',
    'henrygd/beszel-agent',
    'tecnativa/docker-socket-proxy',
    'qmcgaw/gluetun',
]);

const INDEX_TYPES = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
];

const MANIFEST_TYPES = [
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
];

const MANIFEST_ACCEPT = [...INDEX_TYPES, ...MANIFEST_TYPES].join(', ');

const PREDICATE = 'https://spdx.dev/Document';
const ATTESTATION_TYPE = 'application/vnd.in-toto+json';

const MAX_MANIFEST = 4 * 1024 * 1024;
const MAX_BLOB = 16 * 1024 * 1024;
const MAX_PACKAGES = 20000;
const MAX_CHANGES = 512;
const MAX_REQUESTS = 32;

export interface ParsedSpdx {
    packages: Map<string, Set<string>>;
    skipped: number;
}

interface SbomRole {
    index: string;
    attestation: string;
    blob: string;
    packages: Map<string, Set<string>>;
    skipped: number;
}

export interface VerifiedSpdxEvidence extends VerifiedPackageChanges {
    provider: 'publisher_spdx';
    installedIndex: string;
    availableIndex: string;
    installedAttestation: string;
    availableAttestation: string;
    installedSbom: string;
    availableSbom: string;
    installedPackageCount: number;
    availablePackageCount: number;
    installedSkipped: number;
    availableSkipped: number;
}

function record(value: unknown): RecordValue | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as RecordValue)
        : undefined;
}

function digest(raw: Buffer): string {
    return `sha256:${createHash('sha256').update(raw).digest('hex')}`;
}

function verifiedJson(
    raw: Buffer,
    expected: string,
    maxBytes: number,
): RecordValue {
    if (
        !Buffer.isBuffer(raw) ||
        raw.length === 0 ||
        raw.length > maxBytes ||
        !isDigest(expected) ||
        digest(raw) !== expected
    ) {
        throw new Error('Invalid immutable evidence');
    }

    const parsed = record(
        JSON.parse(
            new TextDecoder('utf-8', {
                fatal: true,
            }).decode(raw),
        ),
    );

    if (!parsed) {
        throw new Error('Invalid evidence object');
    }

    return parsed;
}

function supported(types: readonly string[], value: unknown): boolean {
    return typeof value === 'string' && types.includes(value);
}

function supportedImage(identity: ImageIdentity): boolean {
    return (
        validIdentity(identity) &&
        identity.registry === HUB &&
        REPOSITORIES.has(identity.repository) &&
        identity.os === 'linux' &&
        identity.architecture === 'amd64' &&
        ['', 'v1'].includes(identity.variant ?? '')
    );
}

/**
 * SPDX evidence is positive evidence only.
 *
 * Preserve namespace, ecosystem, qualifiers and subpath.
 * Missing or ambiguous package versions are not removals.
 */
export function parseSpdx(data: unknown): ParsedSpdx {
    const document = record(data);

    if (
        typeof document?.spdxVersion !== 'string' ||
        !/^SPDX-2\.[0-9]+$/.test(document.spdxVersion) ||
        !Array.isArray(document.packages) ||
        document.packages.length === 0 ||
        document.packages.length > MAX_PACKAGES
    ) {
        throw new Error('Unsupported SPDX document');
    }

    const packages = new Map<string, Set<string>>();
    let skipped = 0;

    for (const value of document.packages) {
        const item = record(value);
        const version = item?.versionInfo;

        if (
            typeof version !== 'string' ||
            !version ||
            version.length > 512 ||
            !Array.isArray(item?.externalRefs)
        ) {
            skipped++;
            continue;
        }

        const references = new Set(
            item.externalRefs
                .map(record)
                .filter((ref) => ref?.referenceType === 'purl')
                .map((ref) => ref?.referenceLocator),
        );

        if (references.size !== 1) {
            skipped++;
            continue;
        }

        const purl = [...references][0];

        if (typeof purl !== 'string' || purl.length > 4096) {
            skipped++;
            continue;
        }

        const match = purl.match(
            /^pkg:([a-z0-9.+-]+)\/([^@?#]+)@([^?#]+)(?:\?([^#]*))?(?:#(.*))?$/,
        );

        if (!match) {
            skipped++;
            continue;
        }

        const [, ecosystem, name, encodedVersion, qualifiers, subpath] = match;

        try {
            if (decodeURIComponent(encodedVersion) !== version) {
                skipped++;
                continue;
            }
        } catch {
            skipped++;
            continue;
        }

        const key = sbomKey(ecosystem, name, qualifiers ?? '', subpath ?? '');

        const existing = packages.get(key) ?? new Set<string>();

        existing.add(version);
        packages.set(key, existing);
    }

    if (packages.size === 0) {
        throw new Error('No reliable SPDX package identities');
    }

    return { packages, skipped };
}

function matchingIndex(
    index: RecordValue,
    evidence: VerifiedImageEvidence,
): boolean {
    if (
        index.schemaVersion !== 2 ||
        !supported(INDEX_TYPES, index.mediaType) ||
        index.artifactType ||
        index.subject ||
        !Array.isArray(index.manifests) ||
        index.manifests.length > 512
    ) {
        return false;
    }

    const identity = evidence.identity;

    const matches = index.manifests.map(record).filter((item) => {
        const platform = record(item?.platform);

        return (
            supported(MANIFEST_TYPES, item?.mediaType) &&
            platform?.os === identity.os &&
            platform?.architecture === identity.architecture &&
            (platform?.variant ?? '') === (identity.variant ?? '')
        );
    });

    return (
        matches.length === 1 &&
        matches[0]?.digest === identity.manifest &&
        (evidence.manifestBytes === undefined ||
            matches[0]?.size === evidence.manifestBytes.length)
    );
}

type Request = (
    path: string,
    accept: string,
    maxBytes: number,
) => Promise<Buffer>;

async function parentIndex(
    evidence: VerifiedImageEvidence,
    references: string[],
    request: Request,
    candidateTag?: string,
): Promise<{
    digest: string;
    index: RecordValue;
}> {
    const tryReference = async (reference: string) => {
        if (!isDigest(reference)) return undefined;

        try {
            const raw = await request(
                `manifests/${reference}`,
                MANIFEST_ACCEPT,
                MAX_MANIFEST,
            );

            const index = verifiedJson(raw, reference, MAX_MANIFEST);

            return matchingIndex(index, evidence)
                ? { digest: reference, index }
                : undefined;
        } catch {
            return undefined;
        }
    };

    for (const reference of new Set(references)) {
        const parent = await tryReference(reference);

        if (parent) return parent;
    }

    // A mutable candidate tag is discovery only.
    // Re-fetch the computed digest and prove the platform.
    if (
        candidateTag &&
        /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(candidateTag)
    ) {
        const raw = await request(
            `manifests/${candidateTag}`,
            MANIFEST_ACCEPT,
            MAX_MANIFEST,
        );

        if (
            Buffer.isBuffer(raw) &&
            raw.length > 0 &&
            raw.length <= MAX_MANIFEST
        ) {
            const parent = await tryReference(digest(raw));

            if (parent) return parent;
        }
    }

    throw new Error('Verified SPDX parent unavailable');
}

export async function readPublisherAttestation(
    evidence: VerifiedImageEvidence,
    references: string[],
    request: Request,
    predicates: readonly string[],
    candidateTag?: string,
): Promise<{
    index: string;
    attestation: string;
    blob: string;
    predicateType: string;
    predicate: unknown;
}> {
    const parent = await parentIndex(
        evidence,
        references,
        request,
        candidateTag,
    );

    const candidates: Array<{
        attestation: string;
        blob: string;
        size: number;
        predicateType: string;
    }> = [];

    const descriptors = parent.index.manifests as unknown[];

    for (const value of descriptors) {
        const descriptor = record(value);
        const annotations = record(descriptor?.annotations);

        if (
            annotations?.['vnd.docker.reference.type'] !==
                'attestation-manifest' ||
            annotations?.['vnd.docker.reference.digest'] !==
                evidence.identity.manifest
        ) {
            continue;
        }

        const reference = descriptor?.digest;

        if (
            !isDigest(reference) ||
            !supported(MANIFEST_TYPES, descriptor?.mediaType)
        ) {
            throw new Error('Invalid attestation descriptor');
        }

        const raw = await request(
            `manifests/${reference}`,
            MANIFEST_TYPES.join(', '),
            MAX_MANIFEST,
        );

        const manifest = verifiedJson(raw, reference, MAX_MANIFEST);

        if (
            descriptor?.size !== raw.length ||
            manifest.schemaVersion !== 2 ||
            manifest.mediaType !== descriptor.mediaType ||
            !Array.isArray(manifest.layers) ||
            manifest.layers.length > 64
        ) {
            throw new Error('Invalid attestation manifest');
        }

        if (manifest.subject !== undefined) {
            const subject = record(manifest.subject);

            if (subject?.digest !== evidence.identity.manifest) {
                throw new Error('Attestation manifest subject mismatch');
            }
        }

        for (const item of manifest.layers) {
            const layer = record(item);

            const predicateType = record(layer?.annotations)?.[
                'in-toto.io/predicate-type'
            ];

            if (
                typeof predicateType !== 'string' ||
                !predicates.includes(predicateType)
            ) {
                continue;
            }

            if (
                layer?.mediaType !== ATTESTATION_TYPE ||
                !isDigest(layer.digest) ||
                typeof layer.size !== 'number' ||
                !Number.isSafeInteger(layer.size) ||
                layer.size <= 0 ||
                layer.size > MAX_BLOB
            ) {
                throw new Error('Invalid SPDX blob descriptor');
            }

            candidates.push({
                attestation: reference,
                blob: layer.digest,
                size: layer.size,
                predicateType,
            });
        }
    }

    if (candidates.length !== 1) {
        throw new Error('Missing or ambiguous SPDX attestation');
    }

    const candidate = candidates[0];

    const raw = await request(
        `blobs/${candidate.blob}`,
        ATTESTATION_TYPE,
        MAX_BLOB,
    );

    if (raw.length !== candidate.size) {
        throw new Error('SPDX descriptor size mismatch');
    }

    const statement = verifiedJson(raw, candidate.blob, MAX_BLOB);

    if (
        ![
            'https://in-toto.io/Statement/v0.1',
            'https://in-toto.io/Statement/v1',
        ].includes(String(statement._type)) ||
        statement.predicateType !== candidate.predicateType ||
        !Array.isArray(statement.subject) ||
        statement.subject.length !== 1 ||
        record(record(statement.subject[0])?.digest)?.sha256 !==
            evidence.identity.manifest.slice(7)
    ) {
        throw new Error('SPDX statement subject mismatch');
    }

    return {
        index: parent.digest,
        attestation: candidate.attestation,
        blob: candidate.blob,
        predicateType: candidate.predicateType,
        predicate: statement.predicate,
    };
}

/**
 * Read publisher-provided SPDX evidence without running
 * Docker, pulling images or using mutable tags as proof.
 */
export async function readSpdx(
    evidence: VerifiedImageEvidence,
    references: string[],
    request: Request,
    candidateTag?: string,
): Promise<SbomRole> {
    const attestation = await readPublisherAttestation(
        evidence,
        references,
        request,
        [PREDICATE],
        candidateTag,
    );

    return {
        index: attestation.index,
        attestation: attestation.attestation,
        blob: attestation.blob,
        ...parseSpdx(attestation.predicate),
    };
}

export async function resolveSpdxPackageChanges(
    pair: VerifiedImagePair,
    lookup: RawLookup,
    candidateTag?: string,
): Promise<VerifiedSpdxEvidence | undefined> {
    const before = pair.installed.identity;
    const after = pair.available.identity;

    if (
        !supportedImage(before) ||
        !supportedImage(after) ||
        before.repository !== after.repository ||
        (before.variant ?? '') !== (after.variant ?? '') ||
        !isDigest(pair.installedReference) ||
        !isDigest(pair.availableReference) ||
        !isDigest(pair.installedImageId)
    ) {
        return undefined;
    }

    const signal = AbortSignal.timeout(90000);

    let requests = 0;

    const request: Request = async (path, accept, maxBytes) => {
        signal.throwIfAborted();

        if (++requests > MAX_REQUESTS) {
            throw new Error('SPDX request budget exhausted');
        }

        const raw = await lookup(path, accept, maxBytes, signal);

        signal.throwIfAborted();

        if (
            !Buffer.isBuffer(raw) ||
            raw.length === 0 ||
            raw.length > maxBytes
        ) {
            throw new Error('Invalid SPDX response');
        }

        return raw;
    };

    try {
        const installed = await readSpdx(
            pair.installed,
            [pair.installedReference, pair.installedImageId],
            request,
        );

        const available = await readSpdx(
            pair.available,
            [pair.availableReference],
            request,
            candidateTag,
        );

        const changes = sbomDiff(installed.packages, available.packages);

        if (changes.length > MAX_CHANGES) {
            return undefined;
        }

        return {
            provider: 'publisher_spdx',
            installed: before,
            available: after,
            changes,
            applicationChanged: null,
            installedIndex: installed.index,
            availableIndex: available.index,
            installedAttestation: installed.attestation,
            availableAttestation: available.attestation,
            installedSbom: installed.blob,
            availableSbom: available.blob,
            installedPackageCount: installed.packages.size,
            availablePackageCount: available.packages.size,
            installedSkipped: installed.skipped,
            availableSkipped: available.skipped,
        };
    } catch {
        return undefined;
    }
}
