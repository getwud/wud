import type { EvidenceJobGate } from './evidenceScheduler';
import type { Container, ContainerImage } from '../model/container';
import { isDigest } from '../registries/versionEvidence';
import type { VerifiedImageEvidence } from '../registries/versionEvidenceRegistry';
import type { ResolvedVersions } from '../registries/versionEvidenceProviders';
import { classifyVerifiedPair } from '../registries/updateClassification';
import {
    resolveVerifiedImagePair,
    resolveLinuxServerPackageChanges,
} from '../registries/updateClassificationProviders';
import { resolvePublisherRelease } from '../registries/updateClassificationRelease';
import type { VerifiedImagePair } from '../registries/updateClassificationProviders';
import type { PublisherComparison } from '../registries/updateClassificationComparison';
import { resolveSpdxPackageChanges } from '../registries/updateClassificationSpdx';
import {
    enrichClassification,
    resolveRuntimeBase,
    resolveAlpineSecurity,
} from '../registries/updateClassificationEnrichment';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';

const REGISTRIES = new Set([
    'https://registry-1.docker.io/v2',
    'https://ghcr.io/v2',
    'https://lscr.io/v2',
]);

const MAX_ENTRIES = 128;
const MAX_PENDING = 128;
const MIN_JOB_INTERVAL = 60000;
const PENDING_TTL = 15 * 60000;
const RETRY_TTL = 15 * 60000;
const VERIFIED_TTL = 6 * 3600000;
const SECURITY_TTL = 3600000;
const JOB_DEADLINE = 180000;

export interface ClassificationTarget {
    key: string;
    slot: string;
    image: ContainerImage;
    installedReference: string;
    availableReference: string;
    candidateTag: string;
    versions?: {
        installed: string;
        available: string;
    };
}

export interface ClassificationTransport {
    image: (
        image: ContainerImage,
        reference: string,
        signal: AbortSignal,
    ) => Promise<VerifiedImageEvidence>;

    raw: (
        image: ContainerImage,
        path: string,
        accept: string,
        maxBytes: number,
        signal: AbortSignal,
    ) => Promise<Buffer>;

    inventory: (
        url: string,
        maxBytes: number,
        signal: AbortSignal,
    ) => Promise<Buffer>;

    publisher: (path: string, signal: AbortSignal) => Promise<unknown>;

    publisherComparison?: (
        pair: VerifiedImagePair,
        image: ContainerImage,
        signal: AbortSignal,
    ) => Promise<PublisherComparison | undefined>;

    base: (
        image: ContainerImage,
        registry: string,
        repository: string,
        reference: string,
        signal: AbortSignal,
    ) => Promise<VerifiedImageEvidence>;

    security: (
        url: string,
        payload: Record<string, unknown> | undefined,
        signal: AbortSignal,
    ) => Promise<unknown>;

    releases?: (
        target: ClassificationTarget,
        signal: AbortSignal,
    ) => Promise<ResolvedVersions | undefined>;
}

/**
 * Only monitor immutable same-channel digest candidates.
 * Tag-based updates and upstream-image monitoring retain
 * their existing behaviour.
 */
export function classificationTarget(
    container: Container,
): ClassificationTarget | undefined {
    const image = container?.image;

    if (
        !image ||
        image.upstream ||
        container.error ||
        container.isSnoozed ||
        container.updateAvailable !== true ||
        container.updateKind?.kind !== 'digest' ||
        !REGISTRIES.has(image.registry.url) ||
        !image.registry.name ||
        !image.name ||
        !image.os ||
        !image.architecture ||
        !isDigest(image.id) ||
        !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(image.tag.value)
    ) {
        return undefined;
    }

    const installedReference = isDigest(image.digest?.value)
        ? image.digest.value
        : isDigest(image.digest?.repo)
          ? image.digest.repo
          : undefined;

    const result = container.result;

    if (
        !installedReference ||
        result?.tag !== image.tag.value ||
        !isDigest(result.digest) ||
        container.updateKind.remoteValue !== result.digest
    ) {
        return undefined;
    }

    const availableReference = result.digest;

    const versions =
        typeof image.version === 'string' &&
        image.version.length > 0 &&
        image.version.length <= 256 &&
        typeof result.version === 'string' &&
        result.version.length > 0 &&
        result.version.length <= 256
            ? {
                  installed: image.version,
                  available: result.version,
              }
            : undefined;

    const key = JSON.stringify([
        'classification-v1',
        image.registry.name,
        image.registry.url,
        image.name,
        image.id,
        image.os,
        image.architecture,
        image.variant ?? '',
        image.tag.value,
        installedReference,
        availableReference,
        versions ?? null,
    ]);

    return {
        key,
        slot: container.id,
        image: structuredClone(image),
        installedReference,
        availableReference,
        candidateTag: result.tag,
        versions,
    };
}

async function optional<T>(
    operation: () => Promise<T>,
): Promise<T | undefined> {
    try {
        return await operation();
    } catch {
        return undefined;
    }
}

/**
 * Compose independently verified providers without making
 * optional evidence failures fatal to ordinary monitoring.
 */
export async function resolveClassificationTarget(
    target: ClassificationTarget,
    transport: ClassificationTransport,
): Promise<EnrichedClassification | undefined> {
    const signal = AbortSignal.timeout(JOB_DEADLINE);

    const combined = (providerSignal: AbortSignal) =>
        AbortSignal.any([signal, providerSignal]);

    const pair = await resolveVerifiedImagePair(
        target.image,
        target.installedReference,
        target.availableReference,
        (image, reference) => transport.image(image, reference, signal),
    );

    if (!pair || signal.aborted) {
        return undefined;
    }

    const initial = classifyVerifiedPair(pair);

    // Identical verified platform images need no further
    // package, release, security or provenance requests.
    if (initial.meaningful === false) {
        return initial;
    }

    const raw = (
        path: string,
        accept: string,
        maxBytes: number,
        providerSignal: AbortSignal,
    ) =>
        transport.raw(
            target.image,
            path,
            accept,
            maxBytes,
            combined(providerSignal),
        );

    const releases = transport.releases
        ? await optional(() => transport.releases!(target, signal))
        : undefined;

    let inventoryFailure: string | undefined;

    const packages = target.versions
        ? await optional(() =>
              resolveLinuxServerPackageChanges(
                  pair,
                  target.versions!,
                  (url, maxBytes, providerSignal) =>
                      transport.inventory(
                          url,
                          maxBytes,
                          combined(providerSignal),
                      ),
                  (reason) => {
                      inventoryFailure = reason;
                  },
              ),
          )
        : undefined;

    const spdx =
        !packages && !signal.aborted
            ? await optional(() =>
                  resolveSpdxPackageChanges(pair, raw, target.candidateTag),
              )
            : undefined;

    const publisherRelease =
        target.versions && !signal.aborted
            ? await optional(() =>
                  resolvePublisherRelease(
                      pair,
                      target.versions!,
                      (path, providerSignal) =>
                          transport.publisher(path, combined(providerSignal)),
                  ),
              )
            : undefined;

    const primary = classifyVerifiedPair({
        ...pair,
        releases,
        publisherRelease,
        packages: packages ?? spdx,
    });

    const base = !signal.aborted
        ? await optional(() =>
              resolveRuntimeBase(
                  pair,
                  raw,
                  (registry, repository, reference, providerSignal) =>
                      transport.base(
                          target.image,
                          registry,
                          repository,
                          reference,
                          combined(providerSignal),
                      ),
                  target.candidateTag,
              ),
          )
        : undefined;

    const security = !signal.aborted
        ? await optional(() =>
              resolveAlpineSecurity(
                  pair,
                  primary,
                  raw,
                  (url, body, providerSignal) =>
                      transport.security(url, body, combined(providerSignal)),
                  target.candidateTag,
              ),
          )
        : undefined;

    const comparison =
        transport.publisherComparison && !signal.aborted
            ? await optional(() =>
                  transport.publisherComparison!(pair, target.image, signal),
              )
            : undefined;

    const result = enrichClassification(
        pair,
        primary,
        base,
        security,
        comparison,
    );

    if (result.meaningful === null && !packages && !spdx && inventoryFailure) {
        result.reason = `${result.reason}; ${inventoryFailure}`;
    }

    return result;
}

interface Entry {
    value?: EnrichedClassification;
    expires: number;
}

interface Pending {
    target: ClassificationTarget;
    observedAt: number;
}

function ttl(value?: EnrichedClassification): number {
    if (
        !value ||
        value.meaningful === null ||
        value.securityEvidence?.status === 'incomplete'
    ) {
        return RETRY_TTL;
    }

    if (value.securityEvidence) {
        return SECURITY_TTL;
    }

    return VERIFIED_TTL;
}

/**
 * Optional bounded cache, driven by existing watcher
 * observations rather than a separate polling timer.
 *
 * Cache entries include both immutable image references.
 * A candidate changing during an in-flight job can never
 * receive that previous candidate's classification.
 */
export class UpdateClassificationCache {
    private readonly entries = new Map<string, Entry>();
    private readonly pending = new Map<string, Pending>();

    private busy = false;
    private nextJob = 0;

    constructor(
        private readonly resolve: (
            target: ClassificationTarget,
        ) => Promise<EnrichedClassification | undefined>,
        private readonly clock = Date.now,
        private readonly gate?: EvidenceJobGate,
    ) {}

    private entry(key: string): Entry | undefined {
        const entry = this.entries.get(key);

        if (!entry || entry.expires <= this.clock()) {
            this.entries.delete(key);
            return undefined;
        }

        return entry;
    }

    read(container: Container): EnrichedClassification | undefined {
        const target = classificationTarget(container);

        if (!target) return undefined;

        const value = this.entry(target.key)?.value;

        return value ? structuredClone(value) : undefined;
    }

    private remember(key: string, value?: EnrichedClassification): void {
        this.entries.delete(key);

        this.entries.set(key, {
            value: value ? structuredClone(value) : undefined,
            expires: this.clock() + ttl(value),
        });

        while (this.entries.size > MAX_ENTRIES) {
            const oldest = this.entries.keys().next().value;

            if (oldest === undefined) break;

            this.entries.delete(oldest);
        }
    }

    request(container: Container): Promise<void> | undefined {
        const target = classificationTarget(container);

        if (!target) {
            this.pending.delete(container.id);
            return undefined;
        }

        const now = this.clock();

        if (this.entry(target.key)) {
            this.pending.delete(target.slot);
        } else {
            this.pending.set(target.slot, {
                target,
                observedAt: now,
            });
        }

        while (this.pending.size > MAX_PENDING) {
            const oldest = this.pending.keys().next().value;

            if (oldest === undefined) break;

            this.pending.delete(oldest);
        }

        if (
            this.busy ||
            now < this.nextJob ||
            (this.gate && !this.gate.canStart(now))
        ) {
            return undefined;
        }

        let job: ClassificationTarget | undefined;

        for (const [slot, item] of this.pending) {
            this.pending.delete(slot);

            if (
                now - item.observedAt >= PENDING_TTL ||
                this.entry(item.target.key)
            ) {
                continue;
            }

            job = item.target;
            break;
        }

        if (!job) return undefined;

        const releasePermit = this.gate?.start(now);

        this.busy = true;
        this.nextJob = now + MIN_JOB_INTERVAL;

        const selected = job;

        return Promise.resolve()
            .then(() => this.resolve(selected))
            .catch(() => undefined)
            .then((value) => {
                this.remember(selected.key, value);
            })
            .finally(() => {
                this.busy = false;
                releasePermit?.();
            });
    }
}
