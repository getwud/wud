import { createHash } from 'node:crypto';
import {
    compareVersions,
    isDigest,
    sameIdentity,
    validIdentity,
} from './versionEvidence';
import type { ImageIdentity } from './versionEvidence';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import type { VerifiedImagePair } from './updateClassificationProviders';
import type { PublisherComparison } from './updateClassificationComparison';
import type {
    PackageChange,
    SbomInventory,
    UpdateClassification,
} from './updateClassification';
import { readPublisherAttestation, readSpdx } from './updateClassificationSpdx';

type Obj = Record<string, unknown>;

type RawLookup = (
    path: string,
    accept: string,
    maxBytes: number,
    signal: AbortSignal,
) => Promise<Buffer>;

type JsonLookup = (
    url: string,
    payload: Obj | undefined,
    signal: AbortSignal,
) => Promise<unknown>;

type BaseLookup = (
    registry: string,
    repository: string,
    reference: string,
    signal: AbortSignal,
) => Promise<VerifiedImageEvidence>;

const HUB = 'https://registry-1.docker.io/v2';
const GHCR = 'https://ghcr.io/v2';
const LSCR = 'https://lscr.io/v2';

const BASE_SOURCES: Readonly<Record<string, string>> = {
    [`${LSCR}/linuxserver/qbittorrent`]: 'ghcr.io/linuxserver/baseimage-alpine',
    [`${GHCR}/immich-app/immich-server`]: 'ghcr.io/immich-app/base-server-prod',
    [`${GHCR}/dispatcharr/dispatcharr`]: 'ghcr.io/dispatcharr/dispatcharr',
    [`${HUB}/louislam/uptime-kuma`]: 'docker.io/louislam/uptime-kuma',
};

const SECURITY_REPOSITORIES = new Set([
    'henrygd/beszel',
    'henrygd/beszel-agent',
    'tecnativa/docker-socket-proxy',
    'qmcgaw/gluetun',
]);

const PROVENANCE = [
    'https://slsa.dev/provenance/v1',
    'https://slsa.dev/provenance/v0.2',
];

const CVE = /^CVE-[0-9]{4}-[0-9]{4,}$/;
const ALPINE_CVE = /^ALPINE-CVE-[0-9]{4}-[0-9]{4,}$/;

const MAX_SECURITY_PAIRS = 16;
const MAX_FIXES = 512;

interface BoundEvidence {
    installed: ImageIdentity;
    available: ImageIdentity;
}

export interface BaseEvidence extends BoundEvidence {
    repository: string;
    installedManifest: string;
    availableManifest: string;
    installedInheritedLayers: number;
    availableInheritedLayers: number;
    changed: boolean;
}

export interface SecurityFix {
    cve: string;
    package: string;
    binaryPackages: string[];
    ecosystem: string;
    before: string;
    after: string;
    fixed: string;
    advisory: string;
    url: string;
}

interface SecurityAssessment {
    status: 'confirmed' | 'no_matches' | 'incomplete';
    fixes: SecurityFix[];
    count: number;
    assessed: number;
    incomplete: number;
}

export interface SecurityEvidence extends BoundEvidence, SecurityAssessment {}

export type EnrichedClassification = Omit<
    UpdateClassification,
    'classification'
> & {
    classification: UpdateClassification['classification'] | 'security_update';
    primaryClassification?: UpdateClassification['classification'];
    primaryReason?: string;
    baseEvidence?: BaseEvidence;
    securityEvidence?: SecurityEvidence;
    publisherComparison?: PublisherComparison;
};

function record(value: unknown): Obj | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Obj)
        : undefined;
}

function object(value: unknown): Obj {
    const result = record(value);

    if (!result) {
        throw new Error('Invalid evidence object');
    }

    return result;
}

function compatible(pair: VerifiedImagePair): boolean {
    const a = pair.installed.identity;
    const b = pair.available.identity;

    return (
        validIdentity(a) &&
        validIdentity(b) &&
        a.registry === b.registry &&
        a.repository === b.repository &&
        a.os === 'linux' &&
        b.os === a.os &&
        a.architecture === 'amd64' &&
        b.architecture === a.architecture &&
        ['', 'v1'].includes(a.variant ?? '') &&
        (a.variant ?? '') === (b.variant ?? '') &&
        isDigest(pair.installedReference) &&
        isDigest(pair.availableReference) &&
        isDigest(pair.installedImageId)
    );
}

function checkedJson(
    raw: Buffer | undefined,
    digest: string,
    limit: number,
): Obj {
    if (
        !Buffer.isBuffer(raw) ||
        raw.length === 0 ||
        raw.length > limit ||
        `sha256:${createHash('sha256').update(raw).digest('hex')}` !== digest
    ) {
        throw new Error('Unverified image bytes');
    }

    return object(
        JSON.parse(
            new TextDecoder('utf-8', {
                fatal: true,
            }).decode(raw),
        ),
    );
}

interface LayerIdentity {
    compressed: string[];
    uncompressed: string[];
}

function layers(evidence: VerifiedImageEvidence): LayerIdentity {
    const identity = evidence.identity;

    const manifest = checkedJson(
        evidence.manifestBytes,
        identity.manifest,
        4 * 1024 * 1024,
    );

    const config = checkedJson(
        evidence.configBytes,
        identity.config,
        2 * 1024 * 1024,
    );

    if (
        manifest.schemaVersion !== 2 ||
        object(manifest.config).digest !== identity.config ||
        !Array.isArray(manifest.layers) ||
        manifest.layers.length === 0 ||
        manifest.layers.length > 512 ||
        config.os !== identity.os ||
        config.architecture !== identity.architecture ||
        (config.variant ?? '') !== (identity.variant ?? '')
    ) {
        throw new Error('Invalid layer evidence');
    }

    const compressed = manifest.layers.map((layer) => object(layer).digest);

    const rootfs = object(config.rootfs);
    const uncompressed = rootfs.diff_ids;

    if (
        rootfs.type !== 'layers' ||
        !Array.isArray(uncompressed) ||
        compressed.length !== uncompressed.length ||
        !compressed.every(isDigest) ||
        !uncompressed.every(isDigest)
    ) {
        throw new Error('Invalid root filesystem identity');
    }

    return { compressed, uncompressed };
}

export function inheritedPrefix(
    base: readonly string[],
    final: readonly string[],
): boolean {
    return (
        base.length > 0 &&
        base.length < final.length &&
        base.every((value, index) => value === final[index])
    );
}

export function baseMaterial(
    value: unknown,
): { repository: string; reference: string } | undefined {
    const material = record(value);
    const uri = material?.uri;

    if (
        typeof uri !== 'string' ||
        uri.length > 2048 ||
        !uri.startsWith('pkg:docker/')
    ) {
        return undefined;
    }

    try {
        const [path, query = '', ...extra] = uri
            .slice('pkg:docker/'.length)
            .split('?');

        if (extra.length > 0) return undefined;

        let name = decodeURIComponent(path).split('@')[0];

        const platform = new URLSearchParams(query).getAll('platform');

        if (
            platform.length > 0 &&
            (platform.length !== 1 || platform[0] !== 'linux/amd64')
        ) {
            return undefined;
        }

        if (!/^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/.test(name)) {
            return undefined;
        }

        if (!name.split('/')[0].includes('.')) {
            if (!name.includes('/')) {
                name = `library/${name}`;
            }

            name = `docker.io/${name}`;
        }

        const hash = record(material.digest)?.sha256;

        if (typeof hash !== 'string' || !isDigest(`sha256:${hash}`)) {
            return undefined;
        }

        return {
            repository: name,
            reference: `sha256:${hash}`,
        };
    } catch {
        return undefined;
    }
}

function boundedRaw(
    lookup: RawLookup,
    signal: AbortSignal,
    maxRequests: number,
) {
    let requests = 0;

    return async (
        path: string,
        accept: string,
        maxBytes: number,
    ): Promise<Buffer> => {
        signal.throwIfAborted();

        if (++requests > maxRequests) {
            throw new Error('Evidence request budget exhausted');
        }

        const raw = await lookup(path, accept, maxBytes, signal);

        signal.throwIfAborted();

        if (
            !Buffer.isBuffer(raw) ||
            raw.length === 0 ||
            raw.length > maxBytes
        ) {
            throw new Error('Invalid registry response');
        }

        return raw;
    };
}

/**
 * Resolve only publisher-declared immutable base inputs.
 * Both compressed and uncompressed prefixes must match.
 */
export async function findInheritedBase(
    evidence: VerifiedImageEvidence,
    materials: unknown,
    expected: string,
    lookup: BaseLookup,
    signal: AbortSignal,
): Promise<{
    manifest: string;
    diffIds: string[];
}> {
    if (
        !Array.isArray(materials) ||
        materials.length === 0 ||
        materials.length > 32
    ) {
        throw new Error('Invalid provenance materials');
    }

    const references = new Set<string>();

    for (const material of materials) {
        const input = baseMaterial(material);

        if (input?.repository === expected) {
            references.add(input.reference);
        }
    }

    if (references.size === 0 || references.size > 4) {
        throw new Error('Missing or ambiguous base inputs');
    }

    const firstSlash = expected.indexOf('/');
    const host = expected.slice(0, firstSlash);
    const repository = expected.slice(firstSlash + 1);

    const registry =
        host === 'ghcr.io' ? GHCR : host === 'docker.io' ? HUB : undefined;

    if (!registry) {
        throw new Error('Unsupported base registry');
    }

    const final = layers(evidence);

    const matches: Array<{
        manifest: string;
        diffIds: string[];
    }> = [];

    for (const reference of references) {
        signal.throwIfAborted();

        const base = await lookup(registry, repository, reference, signal);

        signal.throwIfAborted();

        const identity = base.identity;

        if (
            !validIdentity(identity) ||
            identity.registry !== registry ||
            identity.repository !== repository ||
            identity.os !== evidence.identity.os ||
            identity.architecture !== evidence.identity.architecture ||
            (identity.variant ?? '') !== (evidence.identity.variant ?? '')
        ) {
            throw new Error('Base image identity mismatch');
        }

        const candidate = layers(base);

        if (inheritedPrefix(candidate.compressed, final.compressed)) {
            if (!inheritedPrefix(candidate.uncompressed, final.uncompressed)) {
                throw new Error('Uncompressed base layer prefix mismatch');
            }

            matches.push({
                manifest: identity.manifest,
                diffIds: candidate.uncompressed,
            });
        }
    }

    if (matches.length !== 1) {
        throw new Error('Unique inherited base not established');
    }

    return matches[0];
}

export async function resolveRuntimeBase(
    pair: VerifiedImagePair,
    rawLookup: RawLookup,
    baseLookup: BaseLookup,
    candidateTag?: string,
): Promise<BaseEvidence | undefined> {
    if (!compatible(pair)) return undefined;

    const identity = pair.installed.identity;

    const expected =
        BASE_SOURCES[`${identity.registry}/${identity.repository}`];

    if (!expected) return undefined;

    const signal = AbortSignal.timeout(90000);
    const request = boundedRaw(rawLookup, signal, 32);

    const resolve = async (
        evidence: VerifiedImageEvidence,
        references: string[],
        tag?: string,
    ) => {
        const attestation = await readPublisherAttestation(
            evidence,
            references,
            request,
            PROVENANCE,
            tag,
        );

        const predicate = object(attestation.predicate);

        const materials =
            attestation.predicateType === PROVENANCE[0]
                ? record(predicate.buildDefinition)?.resolvedDependencies
                : predicate.materials;

        return findInheritedBase(
            evidence,
            materials,
            expected,
            baseLookup,
            signal,
        );
    };

    try {
        const before = await resolve(pair.installed, [
            pair.installedReference,
            pair.installedImageId,
        ]);

        const after = await resolve(
            pair.available,
            [pair.availableReference],
            candidateTag,
        );

        const changed =
            before.diffIds.length !== after.diffIds.length ||
            before.diffIds.some(
                (value, index) => value !== after.diffIds[index],
            );

        return {
            installed: pair.installed.identity,
            available: pair.available.identity,
            repository: expected,
            installedManifest: before.manifest,
            availableManifest: after.manifest,
            installedInheritedLayers: before.diffIds.length,
            availableInheritedLayers: after.diffIds.length,
            changed,
        };
    } catch {
        return undefined;
    }
}

/**
 * Deliberately restricted APK comparison.
 * Unsupported formats must not be approximated.
 */
export function apkVersion(value: unknown): number[] | undefined {
    if (typeof value !== 'string') return undefined;

    const match = value.match(
        /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})-r(0|[1-9][0-9]{0,8})$/,
    );

    return match ? match.slice(1).map(Number) : undefined;
}

export function securityPackageIdentity(key: string):
    | {
          branch: string;
          origin: string;
          binary: string;
      }
    | undefined {
    try {
        const parsed: unknown = JSON.parse(key);

        if (
            !Array.isArray(parsed) ||
            parsed.length !== 4 ||
            !parsed.every((item) => typeof item === 'string')
        ) {
            return undefined;
        }

        const [ecosystem, name, qualifiers, subpath] = parsed as string[];

        if (ecosystem !== 'apk' || subpath || !name.startsWith('alpine/')) {
            return undefined;
        }

        const binary = decodeURIComponent(name.slice('alpine/'.length));

        const params = new URLSearchParams(qualifiers);

        const arch = params.getAll('arch');
        const distro = params.getAll('distro');
        const upstream = params.getAll('upstream');

        if (
            arch.length !== 1 ||
            arch[0] !== 'x86_64' ||
            distro.length !== 1 ||
            upstream.length > 1
        ) {
            return undefined;
        }

        const branch = distro[0].match(
            /^alpine-([0-9]{1,3}\.[0-9]{1,3})\.[0-9]{1,3}$/,
        );

        const origin = upstream[0] ?? binary;

        if (
            !branch ||
            ![binary, origin].every((item) =>
                /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(item),
            )
        ) {
            return undefined;
        }

        return {
            branch: `v${branch[1]}`,
            origin,
            binary,
        };
    } catch {
        return undefined;
    }
}

interface SecurityPair {
    branch: string;
    origin: string;
    before: string;
    after: string;
    binaries: Set<string>;
}

export function securityPairs(
    changes: PackageChange[],
    before: SbomInventory,
    after: SbomInventory,
): {
    pairs: SecurityPair[];
    skipped: number;
} {
    const pairs = new Map<string, SecurityPair>();
    let skipped = 0;

    for (const change of changes) {
        if (change.type !== 'apk') continue;

        const old = apkVersion(change.before);
        const next = apkVersion(change.after);

        if (!old || !next || compareVersions(next, old) <= 0) {
            skipped++;
            continue;
        }

        const binary = change.package.split('/').at(-1);

        const matches = [];

        for (const [key, previous] of before) {
            const candidate = after.get(key);

            if (
                previous.size !== 1 ||
                candidate?.size !== 1 ||
                !previous.has(change.before!) ||
                !candidate.has(change.after!)
            ) {
                continue;
            }

            const identity = securityPackageIdentity(key);

            if (identity?.binary === binary) {
                matches.push(identity);
            }
        }

        if (matches.length !== 1) {
            skipped++;
            continue;
        }

        const identity = matches[0];

        const key = JSON.stringify([
            identity.branch,
            identity.origin,
            change.before,
            change.after,
        ]);

        const existing = pairs.get(key) ?? {
            branch: identity.branch,
            origin: identity.origin,
            before: change.before!,
            after: change.after!,
            binaries: new Set<string>(),
        };

        existing.binaries.add(identity.binary);
        pairs.set(key, existing);
    }

    return {
        pairs: [...pairs.values()],
        skipped,
    };
}

type OfficialFixes = Map<string, Set<string>>;

function officialFixes(
    data: unknown,
    branch: string,
    origin: string,
): OfficialFixes {
    const database = object(data);

    if (
        !Array.isArray(database.packages) ||
        (database.distroversion !== undefined &&
            database.distroversion !== branch)
    ) {
        throw new Error('Invalid Alpine security database');
    }

    const fixes: OfficialFixes = new Map();

    for (const item of database.packages) {
        const pkg = record(record(item)?.pkg);

        if (pkg?.name !== origin) continue;

        const versions = object(pkg.secfixes);

        for (const [fixed, identifiers] of Object.entries(versions)) {
            if (!Array.isArray(identifiers)) {
                throw new Error('Invalid Alpine advisory list');
            }

            for (const identifier of identifiers) {
                if (typeof identifier === 'string' && CVE.test(identifier)) {
                    const entries = fixes.get(identifier) ?? new Set<string>();

                    entries.add(fixed);
                    fixes.set(identifier, entries);
                }
            }
        }
    }

    return fixes;
}

interface Advisory {
    id: string;
    aliases: string[];
    affected: unknown[];
}

function advisoryIds(advisory: Advisory): Set<string> {
    return new Set(
        [advisory.id, ...advisory.aliases].flatMap((value) =>
            ALPINE_CVE.test(value) ? [value, value.slice(7)] : [value],
        ),
    );
}

async function queryOsv(
    pair: SecurityPair,
    version: string,
    request: (url: string, body?: Obj) => Promise<unknown>,
): Promise<Advisory[]> {
    const advisories = new Map<string, Advisory>();
    const seen = new Set<string>();

    let page: string | undefined;

    for (let count = 0; count < 4; count++) {
        const data = object(
            await request('https://api.osv.dev/v1/query', {
                package: {
                    name: pair.origin,
                    ecosystem: `Alpine:${pair.branch}`,
                },
                version,
                ...(page ? { page_token: page } : {}),
            }),
        );

        const rows = data.vulns ?? [];

        if (!Array.isArray(rows) || rows.length > 1000) {
            throw new Error('Invalid OSV response');
        }

        for (const row of rows) {
            const advisory = object(row);

            if (advisory.withdrawn) continue;

            if (
                typeof advisory.id !== 'string' ||
                !advisory.id ||
                advisory.id.length > 256
            ) {
                throw new Error('Invalid OSV advisory ID');
            }

            const aliases = advisory.aliases ?? [];
            const affected = advisory.affected ?? [];

            if (
                !Array.isArray(aliases) ||
                !aliases.every((value) => typeof value === 'string') ||
                !Array.isArray(affected)
            ) {
                throw new Error('Invalid OSV advisory');
            }

            advisories.set(advisory.id, {
                id: advisory.id,
                aliases,
                affected,
            });
        }

        if (!data.next_page_token) {
            return [...advisories.values()];
        }

        if (
            typeof data.next_page_token !== 'string' ||
            data.next_page_token.length > 4096 ||
            seen.has(data.next_page_token)
        ) {
            throw new Error('Invalid OSV pagination');
        }

        page = data.next_page_token;
        seen.add(page);
    }

    throw new Error('OSV pagination budget exhausted');
}

function corroboratedFixes(
    pair: SecurityPair,
    official: OfficialFixes,
    old: Advisory[],
    next: Advisory[],
): SecurityFix[] {
    const candidateIds = new Set(
        next.flatMap((advisory) => [...advisoryIds(advisory)]),
    );

    const before = apkVersion(pair.before);
    const after = apkVersion(pair.after);

    if (!before || !after || compareVersions(after, before) <= 0) {
        return [];
    }

    const ecosystem = `Alpine:${pair.branch}`;
    const result = new Map<string, SecurityFix>();

    for (const advisory of old) {
        if (!ALPINE_CVE.test(advisory.id)) continue;

        const aliases = advisoryIds(advisory);

        if ([...aliases].some((value) => candidateIds.has(value))) {
            continue;
        }

        const fixedVersions = new Set<string>();

        for (const row of advisory.affected) {
            const entry = record(row);
            const pkg = record(entry?.package);

            if (
                pkg?.name !== pair.origin ||
                pkg?.ecosystem !== ecosystem ||
                !Array.isArray(entry?.ranges)
            ) {
                continue;
            }

            for (const value of entry.ranges) {
                const range = record(value);

                if (
                    range?.type !== 'ECOSYSTEM' ||
                    !Array.isArray(range.events)
                ) {
                    continue;
                }

                for (const item of range.events) {
                    const fixed = record(item)?.fixed;

                    if (typeof fixed === 'string') {
                        fixedVersions.add(fixed);
                    }
                }
            }
        }

        for (const cve of aliases) {
            if (!CVE.test(cve)) continue;

            for (const fixed of official.get(cve) ?? []) {
                const version = apkVersion(fixed);

                if (
                    !version ||
                    !fixedVersions.has(fixed) ||
                    compareVersions(version, before) <= 0 ||
                    compareVersions(after, version) < 0
                ) {
                    continue;
                }

                result.set(`${cve}/${fixed}`, {
                    cve,
                    package: pair.origin,
                    binaryPackages: [...pair.binaries].sort(),
                    ecosystem,
                    before: pair.before,
                    after: pair.after,
                    fixed,
                    advisory: advisory.id,
                    url: `https://osv.dev/vulnerability/${advisory.id}`,
                });
            }
        }
    }

    return [...result.values()];
}

/**
 * Positive security proof only. OSV and Alpine secdb
 * corroborate the same published fix; they are not
 * independent vulnerability discoveries.
 */
export async function assessAlpineChanges(
    changes: PackageChange[],
    before: SbomInventory,
    after: SbomInventory,
    lookup: JsonLookup,
    signal: AbortSignal = AbortSignal.timeout(100000),
): Promise<SecurityAssessment> {
    const { pairs, skipped } = securityPairs(changes, before, after);

    const fixes: SecurityFix[] = [];

    let incomplete = skipped;
    let assessed = 0;
    let requests = 0;

    const databaseCache = new Map<string, unknown[] | null>();

    const request = async (url: string, body?: Obj) => {
        signal.throwIfAborted();

        if (++requests > 136) {
            throw new Error('Security request budget exhausted');
        }

        const response = await lookup(url, body, signal);

        signal.throwIfAborted();

        return response;
    };

    if (pairs.length > MAX_SECURITY_PAIRS) {
        return {
            status: 'incomplete',
            fixes: [],
            count: 0,
            assessed: 0,
            incomplete: skipped + pairs.length,
        };
    }

    for (const pair of pairs) {
        try {
            let databases = databaseCache.get(pair.branch);

            if (databases === null) {
                incomplete++;
                continue;
            }

            if (!databases) {
                // A failed branch fetch remains incomplete
                // for this assessment. Do not repeatedly
                // contact the same unavailable endpoint.
                databaseCache.set(pair.branch, null);
                databases = [];

                for (const repository of ['main', 'community']) {
                    databases.push(
                        await request(
                            `https://secdb.alpinelinux.org/${pair.branch}/${repository}.json`,
                        ),
                    );
                }

                databaseCache.set(pair.branch, databases);
            }

            const official: OfficialFixes = new Map();

            for (const database of databases) {
                for (const [cve, versions] of officialFixes(
                    database,
                    pair.branch,
                    pair.origin,
                )) {
                    const existing = official.get(cve) ?? new Set<string>();

                    for (const version of versions) {
                        existing.add(version);
                    }

                    official.set(cve, existing);
                }
            }

            const old = await queryOsv(pair, pair.before, request);

            const next = await queryOsv(pair, pair.after, request);

            const matches = corroboratedFixes(pair, official, old, next);

            if (fixes.length + matches.length > MAX_FIXES) {
                throw new Error('Security result limit exceeded');
            }

            fixes.push(...matches);
            assessed++;
        } catch {
            incomplete++;
        }
    }

    const count = new Set(fixes.map((fix) => fix.cve)).size;

    return {
        status:
            incomplete > 0 || pairs.length === 0
                ? 'incomplete'
                : count > 0
                  ? 'confirmed'
                  : 'no_matches',
        fixes,
        count,
        assessed,
        incomplete,
    };
}

function securitySupported(identity: ImageIdentity): boolean {
    return (
        (identity.registry === HUB &&
            SECURITY_REPOSITORIES.has(identity.repository)) ||
        ([HUB, GHCR, LSCR].includes(identity.registry) &&
            /^linuxserver\/[a-z0-9][a-z0-9._-]*$/.test(identity.repository))
    );
}

export async function resolveAlpineSecurity(
    pair: VerifiedImagePair,
    result: UpdateClassification,
    rawLookup: RawLookup,
    jsonLookup: JsonLookup,
    candidateTag?: string,
): Promise<SecurityEvidence | undefined> {
    if (
        !compatible(pair) ||
        !securitySupported(pair.installed.identity) ||
        result.meaningful !== true ||
        !result.changes.some((change) => change.type === 'apk')
    ) {
        return undefined;
    }

    const signal = AbortSignal.timeout(100000);
    const request = boundedRaw(rawLookup, signal, 32);

    const bound = {
        installed: pair.installed.identity,
        available: pair.available.identity,
    };

    try {
        const before = await readSpdx(
            pair.installed,
            [pair.installedReference, pair.installedImageId],
            request,
        );

        const after = await readSpdx(
            pair.available,
            [pair.availableReference],
            request,
            candidateTag,
        );

        return {
            ...bound,
            ...(await assessAlpineChanges(
                result.changes,
                before.packages,
                after.packages,
                jsonLookup,
                signal,
            )),
        };
    } catch {
        return {
            ...bound,
            status: 'incomplete',
            fixes: [],
            count: 0,
            assessed: 0,
            incomplete: 1,
        };
    }
}

function matchesPair(
    pair: VerifiedImagePair,
    evidence: BoundEvidence,
): boolean {
    return (
        sameIdentity(evidence.installed, pair.installed.identity) &&
        sameIdentity(evidence.available, pair.available.identity)
    );
}

export function enrichClassification(
    pair: VerifiedImagePair,
    primary: UpdateClassification,
    base?: BaseEvidence,
    security?: SecurityEvidence,
    comparison?: PublisherComparison,
): EnrichedClassification {
    const result: EnrichedClassification = {
        ...primary,
    };

    if (primary.meaningful === false) return result;

    if (comparison && matchesPair(pair, comparison)) {
        result.publisherComparison = comparison;
    }

    if (base && matchesPair(pair, base)) {
        result.baseEvidence = base;

        if (base.changed && primary.meaningful === null) {
            result.reason =
                'Verified inherited base layer changes; functional impact remains unverified';
        }
    }

    if (
        security &&
        primary.meaningful === true &&
        matchesPair(pair, security)
    ) {
        result.securityEvidence = security;

        const count = new Set(security.fixes.map((fix) => fix.cve)).size;

        if (count > 0 && count === security.count) {
            result.primaryClassification = primary.classification;

            result.primaryReason = primary.reason;
            result.classification = 'security_update';

            result.reason = `${count} corroborated Alpine CVE fixes; ${primary.reason}`;
        }
    }

    return result;
}
