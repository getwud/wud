import { sharedEvidenceJobGate } from './evidenceScheduler';
import type { EvidenceJobGate } from './evidenceScheduler';
import * as event from '../event';
import axios from 'axios';
import type { Container, ContainerImage } from '../model/container';
import { getVersionEvidenceConfiguration } from '../configuration';
import {
    BuildPolicy,
    ReleasePolicy,
    isDigest,
} from '../registries/versionEvidence';
import {
    ResolvedVersion,
    ResolvedVersions,
    resolveVersions,
} from '../registries/versionEvidenceProviders';

interface PublisherPolicy {
    registryType: 'hub' | 'ghcr';
    channel: string;
    github?: string;
    release?: ReleasePolicy;
    build?: BuildPolicy;
    development?: boolean;
}

const POLICIES: Readonly<Record<string, PublisherPolicy>> = {
    'https://ghcr.io/v2/dispatcharr/dispatcharr': {
        registryType: 'ghcr',
        channel: 'latest',
        github: 'Dispatcharr/Dispatcharr',
        release: { components: 3, stripVPrefix: true },
    },
    'https://registry-1.docker.io/v2/sportarr/sportarr': {
        registryType: 'hub',
        channel: 'latest',
        github: 'Sportarr/Sportarr',
        release: { components: 4, stripVPrefix: true },
    },
    'https://registry-1.docker.io/v2/louislam/uptime-kuma': {
        registryType: 'hub',
        channel: '2',
        github: 'louislam/uptime-kuma',
        release: {
            components: 3,
            major: 2,
            stripVPrefix: true,
        },
    },
    'https://registry-1.docker.io/v2/qmcgaw/gluetun': {
        registryType: 'hub',
        channel: 'latest',
        github: 'passteque/gluetun',
        build: {
            sources: [
                'https://github.com/passteque/gluetun',
                'https://github.com/qdm12/gluetun',
            ],
        },
        development: true,
    },
    'https://registry-1.docker.io/v2/tecnativa/docker-socket-proxy': {
        registryType: 'hub',
        channel: 'latest',
        build: {
            sources: ['https://github.com/Tecnativa/docker-socket-proxy'],
            component: {
                name: 'HAProxy',
                versionVariable: 'HAPROXY_VERSION',
            },
        },
    },
};

/**
 * Share the existing verified release policies with optional
 * update classification without duplicating publisher rules.
 */
export function classificationReleasePolicy(image: ContainerImage) {
    const policy = POLICIES[`${image.registry.url}/${image.name}`];

    if (
        !policy?.release ||
        !policy.github ||
        policy.channel !== image.tag.value ||
        image.upstream
    ) {
        return undefined;
    }

    return {
        registryType: policy.registryType,
        github: policy.github,
        release: { ...policy.release },
    };
}

/** Share configured build policies without trusting arbitrary image labels. */
export function classificationBuildPolicy(
    image: ContainerImage,
): BuildPolicy | undefined {
    const policy = POLICIES[`${image.registry.url}/${image.name}`];

    if (
        !policy?.build ||
        policy.channel !== image.tag.value ||
        image.upstream
    ) {
        return undefined;
    }

    return policy.build;
}

const MAX_ENTRIES = 128;
const MIN_JOB_INTERVAL = 60_000;
const RETRY_INTERVAL = 15 * 60_000;
const BUILD_TTL = 7 * 86400_000;
const LINEAGE_TTL = 6 * 3600_000;

interface Target {
    image: ContainerImage;
    installedReference?: string;
    availableReference?: string;
    policy: PublisherPolicy;
    key: string;
}

function targetFor(container: Container): Target | undefined {
    const image = container?.image;

    if (
        !image ||
        image.upstream ||
        container.error ||
        !image.os ||
        !image.architecture
    ) {
        return undefined;
    }

    const policy = POLICIES[`${image.registry.url}/${image.name}`];

    if (!policy || image.tag.value !== policy.channel) {
        return undefined;
    }

    const installedReference =
        isDigest(image.id) && isDigest(image.digest?.value)
            ? image.digest.value
            : isDigest(image.id) && isDigest(image.digest?.repo)
              ? image.digest.repo
              : undefined;

    const availableReference =
        container.updateAvailable === true &&
        !container.isSnoozed &&
        container.updateKind?.kind === 'digest' &&
        container.result?.tag === image.tag.value &&
        isDigest(container.result?.digest) &&
        container.updateKind.remoteValue === container.result.digest
            ? container.result.digest
            : undefined;

    if (!installedReference && !availableReference) {
        return undefined;
    }

    const key = JSON.stringify([
        image.registry.name,
        image.registry.url,
        image.name,
        image.id,
        image.os,
        image.architecture,
        image.variant ?? '',
        image.tag.value,
        installedReference,
    ]);

    return {
        image: structuredClone(image),
        policy,
        installedReference,
        availableReference,
        key,
    };
}

const PUBLISHER_WINDOW = 3600_000;
const MAX_PUBLISHER_REQUESTS = 36;

const publisherRequests: number[] = [];
let publisherBackoffUntil = 0;

export async function fetchPublisher(
    path: string,
    signal: AbortSignal,
): Promise<unknown> {
    signal.throwIfAborted();

    const now = Date.now();

    while (
        publisherRequests.length > 0 &&
        now - publisherRequests[0] >= PUBLISHER_WINDOW
    ) {
        publisherRequests.shift();
    }

    if (
        now < publisherBackoffUntil ||
        publisherRequests.length >= MAX_PUBLISHER_REQUESTS
    ) {
        throw new Error('Publisher evidence budget exhausted');
    }

    publisherRequests.push(now);

    try {
        const response = await axios.get(
            `https://api.github.com/repos/${path}`,
            {
                signal,
                timeout: 10000,
                maxContentLength: 2 * 1024 * 1024,
                maxRedirects: 0,
                headers: {
                    Accept: 'application/vnd.github+json',
                    'User-Agent': 'WUD-version-evidence',
                },
            },
        );

        return response.data;
    } catch (error) {
        if (
            axios.isAxiosError(error) &&
            (error.response?.status === 403 || error.response?.status === 429)
        ) {
            publisherBackoffUntil = Date.now() + PUBLISHER_WINDOW;
        }

        throw error;
    }
}

export async function resolveTarget(target: Target): Promise<ResolvedVersions> {
    const { image, policy } = target;
    const { getRegistry } = await import('../registry');

    const registry = getRegistry(image.registry.name);

    if (registry.type !== policy.registryType) {
        return {};
    }

    const signal = AbortSignal.timeout(60000);

    let releases: unknown;

    if (policy.github) {
        try {
            releases = await fetchPublisher(
                `${policy.github}/releases?per_page=30`,
                signal,
            );
        } catch {
            // Publisher failure must not disable ordinary monitoring.
            releases = undefined;
        }
    }

    return resolveVersions({
        image,
        installedReference: target.installedReference,
        availableReference: target.availableReference,
        lookup: (candidateImage, reference) => {
            signal.throwIfAborted();

            return registry.getVerifiedImageEvidence(
                candidateImage,
                reference,
                signal,
            );
        },
        ...(policy.release
            ? {
                  release: {
                      policy: policy.release,
                      releases,
                  },
              }
            : {}),
        build: policy.build,
        ...(policy.development && policy.github
            ? {
                  development: {
                      releases,
                      compare: (revision: string) => {
                          if (!/^[0-9a-f]{40}$/.test(revision)) {
                              return Promise.resolve(undefined);
                          }

                          return fetchPublisher(
                              `${policy.github}/compare/${revision}...master?per_page=1`,
                              signal,
                          );
                      },
                  },
              }
            : {}),
    });
}

type Role = 'installed' | 'available';

const ROLES: Role[] = ['installed', 'available'];
const MAX_PENDING = 128;

interface CacheEntry {
    value?: ResolvedVersion;
    expires: number;
}

interface PendingEntry {
    target: Target;
    requestedAt: number;
}

function roleKey(target: Target, role: Role): string | undefined {
    const reference =
        role === 'installed'
            ? target.installedReference
            : target.availableReference;

    return reference
        ? JSON.stringify([target.key, role, reference])
        : undefined;
}

/**
 * Optional, bounded, independently expiring image evidence.
 *
 * Ordinary monitoring never waits for these jobs. Pending
 * requests are serviced in arrival order when a subsequent
 * watch supplies an opportunity. No separate polling timer.
 */
export class VersionEvidenceCache {
    private readonly entries = new Map<string, CacheEntry>();
    private readonly pending = new Map<string, PendingEntry>();
    private busy = false;
    private nextJob = 0;

    constructor(
        private readonly resolve: (target: Target) => Promise<ResolvedVersions>,
        private readonly clock = Date.now,
        private readonly gate?: EvidenceJobGate,
    ) {}

    private entry(target: Target, role: Role): CacheEntry | undefined {
        const key = roleKey(target, role);

        if (!key) return undefined;

        const entry = this.entries.get(key);

        if (!entry || entry.expires <= this.clock()) {
            this.entries.delete(key);
            return undefined;
        }

        return entry;
    }

    read(container: Container): ResolvedVersions | undefined {
        const target = targetFor(container);

        if (!target) return undefined;

        const value: ResolvedVersions = {};

        for (const role of ROLES) {
            const proof = this.entry(target, role)?.value;

            if (proof) value[role] = proof;
        }

        return value.installed || value.available ? value : undefined;
    }

    private outstanding(target: Target): Target | undefined {
        const installedReference = this.entry(target, 'installed')
            ? undefined
            : target.installedReference;

        const availableReference = this.entry(target, 'available')
            ? undefined
            : target.availableReference;

        if (!installedReference && !availableReference) {
            return undefined;
        }

        return {
            ...target,
            installedReference,
            availableReference,
        };
    }

    private remember(target: Target, value: ResolvedVersions): void {
        for (const role of ROLES) {
            const key = roleKey(target, role);

            if (!key) continue;

            const proof = value[role];

            const ttl = !proof
                ? RETRY_INTERVAL
                : target.policy.development
                  ? LINEAGE_TTL
                  : BUILD_TTL;

            this.entries.delete(key);

            this.entries.set(key, {
                value: proof,
                expires: this.clock() + ttl,
            });
        }

        while (this.entries.size > MAX_ENTRIES) {
            const oldest = this.entries.keys().next().value;

            if (oldest === undefined) break;

            this.entries.delete(oldest);
        }
    }

    request(container: Container): Promise<void> | undefined {
        const target = targetFor(container);

        if (!target) return undefined;

        const now = this.clock();

        // Replace stale candidate information for the same
        // installed identity without losing its queue position.
        if (this.outstanding(target)) {
            this.pending.set(target.key, {
                target,
                requestedAt: now,
            });
        } else {
            this.pending.delete(target.key);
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

        let job: Target | undefined;

        for (const [key, pending] of this.pending) {
            this.pending.delete(key);

            // Abandon requests which have not been observed
            // again for 24 hours.
            if (now - pending.requestedAt >= 86400_000) {
                continue;
            }

            job = this.outstanding(pending.target);

            if (job) break;
        }

        if (!job) return undefined;

        const releasePermit = this.gate?.start(now);

        this.busy = true;
        this.nextJob = now + MIN_JOB_INTERVAL;

        const selected = job;

        return Promise.resolve()
            .then(() => this.resolve(selected))
            .catch((): ResolvedVersions => ({}))
            .then((value) => {
                this.remember(selected, value);
            })
            .finally(() => {
                this.busy = false;
                releasePermit?.();
            });
    }
}

const cache = new VersionEvidenceCache(
    resolveTarget,
    Date.now,
    sharedEvidenceJobGate,
);

function enabled(): boolean {
    try {
        return getVersionEvidenceConfiguration().enabled === true;
    } catch {
        return false;
    }
}

export function scheduleVersionEvidence(
    container: Container | undefined,
): boolean {
    if (!container || !enabled()) return false;

    const request = cache.request(container);

    if (!request) return false;

    void request
        .then(() => event.emitVersionEvidenceChanged())
        .catch(() => undefined);

    return true;
}

export function withVersionEvidence(container: Container): Container & {
    versionEvidence?: ResolvedVersions & { channel: string };
} {
    if (!enabled()) return container;

    const versionEvidence = cache.read(container);

    return versionEvidence
        ? {
              ...container,
              versionEvidence: {
                  ...versionEvidence,
                  channel: container.image.tag.value,
              },
          }
        : container;
}
