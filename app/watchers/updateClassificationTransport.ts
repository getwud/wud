import { Agent as HttpsAgent } from 'node:https';
import axios from 'axios';
import type { ContainerImage } from '../model/container';
import { isDigest } from '../registries/versionEvidence';
import { resolveVerifiedImageEvidence } from '../registries/versionEvidenceRegistry';
import type { VerifiedImageEvidence } from '../registries/versionEvidenceRegistry';
import { resolveVersions } from '../registries/versionEvidenceProviders';
import {
    classificationBuildPolicy,
    classificationReleasePolicy,
    fetchPublisher,
} from './versionEvidence';
import { resolvePublisherComparison } from '../registries/updateClassificationComparison';
import type { PublisherComparisonCache } from '../registries/updateClassificationComparison';
import { resolveClassificationTarget } from './updateClassification';
import type {
    ClassificationTarget,
    ClassificationTransport,
} from './updateClassification';

const HOUR = 3600000;
const MAX_RAW_BYTES = 16 * 1024 * 1024;
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 96;

const REGISTRY_TYPES: Readonly<Record<string, string>> = {
    'https://registry-1.docker.io/v2': 'hub',
    'https://ghcr.io/v2': 'ghcr',
    'https://lscr.io/v2': 'lscr',
};

const BASE_SOURCES: Readonly<Record<string, string>> = {
    'https://lscr.io/v2/linuxserver/qbittorrent':
        'https://ghcr.io/v2/linuxserver/baseimage-alpine',
    'https://ghcr.io/v2/immich-app/immich-server':
        'https://ghcr.io/v2/immich-app/base-server-prod',
    'https://ghcr.io/v2/dispatcharr/dispatcharr':
        'https://ghcr.io/v2/dispatcharr/dispatcharr',
    'https://registry-1.docker.io/v2/louislam/uptime-kuma':
        'https://registry-1.docker.io/v2/louislam/uptime-kuma',
};

type RawReader = (
    image: ContainerImage,
    path: string,
    accept: string,
    maxBytes: number,
    signal: AbortSignal,
) => Promise<Buffer>;

type GithubReader = (path: string, signal: AbortSignal) => Promise<unknown>;

type ExternalReader = (
    url: string,
    maxBytes: number,
    signal: AbortSignal,
    payload?: Record<string, unknown>,
) => Promise<Buffer>;

interface Dependencies {
    registry: RawReader;
    github: GithubReader;
    external: ExternalReader;
    baseImage: (
        image: ContainerImage,
        registry: string,
        repository: string,
    ) => Promise<ContainerImage>;
}

export class EvidenceRequestBudget {
    private readonly requests: number[] = [];
    private backoffUntil = 0;

    constructor(
        private readonly maximum: number,
        private readonly clock = Date.now,
    ) {}

    reserve(): void {
        const now = this.clock();

        while (this.requests.length > 0 && now - this.requests[0] >= HOUR) {
            this.requests.shift();
        }

        if (now < this.backoffUntil || this.requests.length >= this.maximum) {
            throw new Error('Optional evidence request budget exhausted');
        }

        this.requests.push(now);
    }

    defer(): void {
        this.backoffUntil = Math.max(this.backoffUntil, this.clock() + HOUR);
    }
}

const registryBudget = new EvidenceRequestBudget(120);
const inventoryBudget = new EvidenceRequestBudget(24);
const securityBudget = new EvidenceRequestBudget(160);
const comparisonCaches = new WeakMap<GithubReader, PublisherComparisonCache>();

function statusCode(error: unknown): number | undefined {
    return axios.isAxiosError(error) ? error.response?.status : undefined;
}

async function limited<T>(
    budget: EvidenceRequestBudget,
    operation: () => Promise<T>,
): Promise<T> {
    budget.reserve();

    try {
        return await operation();
    } catch (error) {
        if ([403, 429].includes(statusCode(error) ?? 0)) {
            budget.defer();
        }

        throw error;
    }
}

export function validRegistryPath(path: string): boolean {
    return (
        /^manifests\/(?:sha256:[0-9a-f]{64}|[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/.test(
            path,
        ) || /^blobs\/sha256:[0-9a-f]{64}$/.test(path)
    );
}

function validRepository(repository: string): boolean {
    return (
        repository.length <= 255 &&
        /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)+$/.test(
            repository,
        )
    );
}

function checkedImage(image: ContainerImage): void {
    if (
        !Object.hasOwn(REGISTRY_TYPES, image.registry.url) ||
        !validRepository(image.name) ||
        image.upstream
    ) {
        throw new Error('Unsupported evidence registry or repository');
    }
}

export function inventoryUrlAllowed(url: string): boolean {
    return /^https:\/\/raw\.githubusercontent\.com\/linuxserver\/docker-[a-z0-9][a-z0-9._-]*\/[0-9a-f]{40}\/package_versions\.txt$/.test(
        url,
    );
}

export function securityUrlAllowed(
    url: string,
    payload?: Record<string, unknown>,
): boolean {
    if (payload === undefined) {
        return /^https:\/\/secdb\.alpinelinux\.org\/v[0-9]{1,3}\.[0-9]{1,3}\/(?:main|community)\.json$/.test(
            url,
        );
    }

    if (url !== 'https://api.osv.dev/v1/query') {
        return false;
    }

    const pkg = payload.package as
        { name?: unknown; ecosystem?: unknown } | undefined;

    return (
        typeof pkg?.name === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(pkg.name) &&
        typeof pkg.ecosystem === 'string' &&
        /^Alpine:v[0-9]{1,3}\.[0-9]{1,3}$/.test(pkg.ecosystem) &&
        typeof payload.version === 'string' &&
        payload.version.length > 0 &&
        payload.version.length <= 512 &&
        (payload.page_token === undefined ||
            (typeof payload.page_token === 'string' &&
                payload.page_token.length <= 4096)) &&
        Object.keys(payload).every((key) =>
            ['package', 'version', 'page_token'].includes(key),
        )
    );
}

function checkedBuffer(raw: Buffer, maxBytes: number): Buffer {
    if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > maxBytes) {
        throw new Error('Evidence response outside configured limit');
    }

    return raw;
}

export function createClassificationTransport(
    dependencies: Dependencies,
): ClassificationTransport {
    const cache = new Map<string, Buffer>();
    let cachedBytes = 0;

    const raw: RawReader = async (image, path, accept, maxBytes, signal) => {
        signal.throwIfAborted();
        checkedImage(image);

        if (
            !validRegistryPath(path) ||
            !Number.isSafeInteger(maxBytes) ||
            maxBytes <= 0 ||
            maxBytes > MAX_RAW_BYTES
        ) {
            throw new Error('Invalid bounded registry request');
        }

        const immutable = isDigest(path.split('/')[1]);

        const key = JSON.stringify([
            image.registry.name,
            image.registry.url,
            image.name,
            path,
            accept,
        ]);

        const cached = immutable ? cache.get(key) : undefined;

        if (cached) {
            return checkedBuffer(cached, maxBytes);
        }

        const response = checkedBuffer(
            await limited(registryBudget, () =>
                dependencies.registry(image, path, accept, maxBytes, signal),
            ),
            maxBytes,
        );

        signal.throwIfAborted();

        if (
            immutable &&
            cache.size < MAX_CACHE_ENTRIES &&
            cachedBytes + response.length <= MAX_CACHE_BYTES
        ) {
            cache.set(key, response);
            cachedBytes += response.length;
        }

        return response;
    };

    const imageLookup = async (
        image: ContainerImage,
        reference: string,
        signal: AbortSignal,
    ): Promise<VerifiedImageEvidence> => {
        checkedImage(image);

        if (!isDigest(reference)) {
            throw new Error('Immutable image reference required');
        }

        return resolveVerifiedImageEvidence(
            image,
            reference,
            (path, accept, maxBytes) =>
                raw(image, path, accept, maxBytes, signal),
        );
    };

    const publisher: GithubReader = async (path, signal) => {
        signal.throwIfAborted();

        if (
            !/^repos\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/(?:releases\/tags\/v?[0-9]+\.[0-9]+\.[0-9]+|git\/ref\/tags\/v?[0-9]+\.[0-9]+\.[0-9]+|git\/tags\/[0-9a-f]{40}|compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40})$/.test(
                path,
            )
        ) {
            throw new Error('Invalid publisher API path');
        }

        // PR1 already prefixes https://api.github.com/repos/.
        // Reuse its shared hourly budget and backoff.
        try {
            return await dependencies.github(
                path.slice('repos/'.length),
                signal,
            );
        } catch (error) {
            if (statusCode(error) === 404) {
                return undefined;
            }

            throw error;
        }
    };

    return {
        image: imageLookup,
        raw,

        inventory: async (url, maxBytes, signal) => {
            signal.throwIfAborted();

            if (
                !inventoryUrlAllowed(url) ||
                !Number.isSafeInteger(maxBytes) ||
                maxBytes <= 0 ||
                maxBytes > 1024 * 1024
            ) {
                throw new Error('Invalid publisher inventory request');
            }

            const response = await limited(inventoryBudget, () =>
                dependencies.external(url, maxBytes, signal),
            );

            signal.throwIfAborted();

            return checkedBuffer(response, maxBytes);
        },

        publisher,

        publisherComparison: async (pair, image, signal) => {
            const policy = classificationBuildPolicy(image);

            if (!policy) return undefined;

            let cache = comparisonCaches.get(dependencies.github);

            if (!cache) {
                cache = new Map();
                comparisonCaches.set(dependencies.github, cache);
            }

            return resolvePublisherComparison(
                pair,
                policy,
                publisher,
                signal,
                cache,
            );
        },

        base: async (image, registry, repository, reference, signal) => {
            const expected =
                BASE_SOURCES[`${image.registry.url}/${image.name}`];

            if (
                expected !== `${registry}/${repository}` ||
                !isDigest(reference)
            ) {
                throw new Error('Unsupported runtime base input');
            }

            const base = await dependencies.baseImage(
                image,
                registry,
                repository,
            );

            if (base.registry.url !== registry || base.name !== repository) {
                throw new Error('Unexpected base registry identity');
            }

            return imageLookup(base, reference, signal);
        },

        security: async (url, payload, signal) => {
            signal.throwIfAborted();

            if (!securityUrlAllowed(url, payload)) {
                throw new Error('Invalid security evidence endpoint');
            }

            const response = checkedBuffer(
                await limited(securityBudget, () =>
                    dependencies.external(url, MAX_JSON_BYTES, signal, payload),
                ),
                MAX_JSON_BYTES,
            );

            signal.throwIfAborted();

            return JSON.parse(
                new TextDecoder('utf-8', {
                    fatal: true,
                }).decode(response),
            );
        },

        releases: async (target, signal) => {
            const policy = classificationReleasePolicy(target.image);

            if (!policy) return undefined;

            const releases = await dependencies.github(
                `${policy.github}/releases?per_page=30`,
                signal,
            );

            return resolveVersions({
                image: target.image,
                installedReference: target.installedReference,
                availableReference: target.availableReference,
                lookup: (image, reference) =>
                    imageLookup(image, reference, signal),
                release: {
                    policy: policy.release,
                    releases,
                },
            });
        },
    };
}

/**
 * External evidence requests carry no registry credentials.
 * No redirects, bounded responses and an abortable deadline.
 */
/**
 * Allow high-latency IPv4 and IPv6 connections enough
 * time to establish without changing Node's global
 * address-family selection settings.
 */
const externalEvidenceAgentOptions = {
    autoSelectFamily: true,
    autoSelectFamilyAttemptTimeout: 1000,
    keepAlive: true,
    maxSockets: 2,
    maxFreeSockets: 2,
};

const externalEvidenceAgent = new HttpsAgent(externalEvidenceAgentOptions);

async function externalRead(
    url: string,
    maxBytes: number,
    signal: AbortSignal,
    payload?: Record<string, unknown>,
): Promise<Buffer> {
    const response = await axios.request<Buffer>({
        httpsAgent: externalEvidenceAgent,
        url,
        method: payload === undefined ? 'GET' : 'POST',
        data: payload,
        signal,
        timeout: 15000,
        responseType: 'arraybuffer',
        maxContentLength: maxBytes,
        maxBodyLength: 16384,
        maxRedirects: 0,
        headers: {
            Accept:
                payload === undefined && inventoryUrlAllowed(url)
                    ? 'text/plain'
                    : 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'WUD-update-classification',
        },
    });

    return checkedBuffer(response.data, maxBytes);
}

/**
 * Uses the existing registry clients, authentication,
 * metrics and optional request permits.
 *
 * Cross-repository base lookups use only the appropriate
 * explicitly registered public provider.
 */
export async function resolveNativeClassification(
    target: ClassificationTarget,
) {
    const { getRegistry, getRegistries } = await import('../registry');

    const transport = createClassificationTransport({
        registry: async (image, path, accept, maxBytes, signal) => {
            const registry = getRegistry(image.registry.name);

            if (registry.type !== REGISTRY_TYPES[image.registry.url]) {
                throw new Error('Registry provider mismatch');
            }

            return registry.callRegistry<Buffer>({
                image,
                url: `${image.registry.url}/${image.name}/${path}`,
                headers: { Accept: accept },
                raw: { maxBytes, signal },
            });
        },

        github: fetchPublisher,
        external: externalRead,

        baseImage: async (image, registry, repository) => {
            if (image.registry.url === registry && image.name === repository) {
                return structuredClone(image);
            }

            const type = REGISTRY_TYPES[registry];
            const name = `${type}.public`;

            const provider = getRegistries()[name];

            if (!provider || provider.type !== type) {
                throw new Error('Public base registry unavailable');
            }

            return {
                ...structuredClone(image),
                registry: {
                    name,
                    url: registry,
                },
                name: repository,
            };
        },
    });

    return resolveClassificationTarget(target, transport);
}

export { externalRead as testable_externalRead };
