import { isArrayBuffer } from 'node:util/types';
import {
    HttpMethod,
    HttpRequestOptions,
    HttpResponse,
    httpRequest,
    isHttpError,
    maskProxy,
} from '../http/client';
import log from '../log';
import Component, { ComponentConfiguration } from '../registry/Component';
import { getSummaryTags } from '../prometheus/registry';
import {
    Container,
    ContainerImage,
    OCI_REVISION_LABEL,
    sanitizeOciRevision,
} from '../model/container';
import { getImageVersion } from '../model/versionSource';
import {
    CONFIG_LIMIT,
    MANIFEST_LIMIT,
    MissingManifestError,
    Descriptor,
    VersionTarget,
    imageConfigDescriptor,
    isDigest,
    matchesManifestDigest,
    matchesPlatform,
    parseRegistryJson,
    readRegistryJson,
    versionTarget,
} from './imageManifest';
import { aliasWindow, TagAlias, TagAliasCache } from './tagAliases';
import { groupCandidatesByKind, UpdateCandidates } from '../tag';
import { getVersion } from '../configuration';

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_PULL_CONCURRENCY = 1;
const MAX_METADATA_CACHE_SIZE = 1000;
const MAX_RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_BACKOFF_BASE_MS = 2000;
const MIN_RETRY_AFTER_MS = 100;
const MAX_RETRY_AFTER_MS = 60000;
const DURATION_UNIT_TO_MS: Record<string, number> = {
    ns: 1 / 1_000_000,
    us: 1 / 1_000,
    µs: 1 / 1_000,
    μs: 1 / 1_000,
    ms: 1,
    s: 1_000,
    m: 60_000,
};
const MANIFEST_ACCEPT =
    'application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json';

export interface RegistryPushHint {
    host: string;
    repository: string;
    tag: string;
    digest: string;
}

export interface RegistryManifest {
    /** Installed-byte comparison proof; never a registry address. */
    installedManifestMatch?: true;
    /** Verified HEAD identity for comparison; use digest to address the manifest. */
    comparisonDigest?: string;
    digest?: string;
    indexDigest?: string;
    version?: number;
    created?: string;
    /**
     * Digest of the image config blob, when the fetched manifest carried it.
     * Absent for a multi-arch index, whose child manifest was not fetched.
     */
    configDigest?: string;
    /** Verified config or child descriptor for an explicit version source. */
    versionTarget?: VersionTarget;
}

export interface RegistryImageConfig {
    created?: string;
    version?: string;
    revision?: string;
}

/**
 * Image config blob (the object a manifest's `config.digest` points at).
 */
export interface RegistryConfigBlobResponse {
    created?: string;
    os?: string;
    architecture?: string;
    variant?: string;
    config?: {
        Labels?: Record<string, string>;
        Env?: string[];
    };
}

export interface RegistryTagsList {
    name: string;
    tags: string[];
}

export class UnsupportedArtifactError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UnsupportedArtifactError';
        Object.setPrototypeOf(this, UnsupportedArtifactError.prototype);
    }
}

export function isNonContainerArtifactError(error: unknown): boolean {
    return (
        error instanceof UnsupportedArtifactError ||
        (error instanceof Error && error.name === 'UnsupportedArtifactError')
    );
}

export interface RegistryManifestResponse {
    schemaVersion: number;
    subject?: unknown;
    mediaType?: string;
    artifactType?: string;
    manifests?: (Descriptor & {
        artifactType?: string;
        platform?: {
            architecture: string;
            os: string;
            variant?: string;
        };
    })[];
    config?: Descriptor;
    layers?: {
        digest?: string;
        mediaType?: string;
        size?: number;
    }[];
    history?: {
        v1Compatibility: string;
    }[];
}

export function isNonContainerArtifact(
    manifest: RegistryManifestResponse,
): boolean {
    if (!manifest) {
        return false;
    }

    if (
        manifest.artifactType &&
        manifest.artifactType.startsWith('application/vnd.cncf.helm.')
    ) {
        return true;
    }

    if (manifest.config?.mediaType) {
        if (
            manifest.config.mediaType.startsWith('application/vnd.cncf.helm.')
        ) {
            return true;
        }
        const isContainerConfig =
            manifest.config.mediaType ===
                'application/vnd.docker.container.image.v1+json' ||
            manifest.config.mediaType ===
                'application/vnd.oci.image.config.v1+json';
        if (!isContainerConfig) {
            return true;
        }
    }

    if (manifest.layers && Array.isArray(manifest.layers)) {
        const hasHelmLayer = manifest.layers.some(
            (layer) =>
                layer.mediaType?.startsWith('application/vnd.cncf.helm.') ||
                layer.mediaType ===
                    'application/vnd.cncf.helm.chart.content.v1.tar+gzip',
        );
        if (hasHelmLayer) {
            return true;
        }
    }

    if (manifest.artifactType) {
        return true;
    }

    if (
        manifest.manifests &&
        Array.isArray(manifest.manifests) &&
        manifest.manifests.length > 0 &&
        manifest.manifests.every(
            (m) =>
                m.artifactType?.startsWith('application/vnd.cncf.helm.') ||
                m.mediaType?.startsWith('application/vnd.cncf.helm.'),
        )
    ) {
        return true;
    }

    return false;
}

export type RegistryResponseHeaders =
    Headers | Record<string, string | string[] | undefined>;

function getResponseHeader(
    headers: RegistryResponseHeaders | undefined,
    name: string,
): string | undefined {
    if (!headers || typeof headers !== 'object') {
        return undefined;
    }
    if (typeof (headers as Headers).get === 'function') {
        return (headers as Headers).get(name) ?? undefined;
    }
    const record = headers as Record<string, string | string[] | undefined>;
    const lower = name.toLowerCase();
    const matchedKey = Object.keys(record).find(
        (key) => key.toLowerCase() === lower,
    );
    if (!matchedKey) {
        return undefined;
    }
    const rawValue = record[matchedKey];
    return Array.isArray(rawValue) ? rawValue[0] : rawValue;
}

export function getHeaderContentType(
    headers?: RegistryResponseHeaders,
): string | undefined {
    const value = getResponseHeader(headers, 'content-type');
    if (typeof value === 'string') {
        return value.split(';')[0].trim().toLowerCase();
    }
    return undefined;
}

export interface CandidateTagResolution {
    tag?: string;
    remoteDigest?: RegistryManifest;
}

export async function resolveCandidateTag(
    registryProvider: Registry,
    image: ContainerImage,
    tagsCandidates: string[],
    logContainer?: {
        info: (msg: string) => void;
        warn?: (msg: string) => void;
        debug?: (msg: string) => void;
    },
    selectVersion: boolean | 'single-platform' = false,
): Promise<CandidateTagResolution> {
    for (const candidateTag of tagsCandidates) {
        if (typeof registryProvider.getImageManifestDigest !== 'function') {
            return { tag: candidateTag };
        }
        const candidateImage: ContainerImage = {
            ...image,
            tag: {
                ...image.tag,
                value: candidateTag,
            },
        };
        try {
            const remoteDigest = await registryProvider.getImageManifestDigest(
                candidateImage,
                undefined,
                selectVersion,
            );
            return { tag: candidateTag, remoteDigest };
        } catch (e: any) {
            if (isNonContainerArtifactError(e)) {
                if (logContainer && typeof logContainer.info === 'function') {
                    logContainer.info(
                        `Candidate tag ${candidateTag} is a non-container OCI artifact, skipping`,
                    );
                }
                continue;
            }
            throw e;
        }
    }
    return {};
}

/**
 * Resolve the best update candidate per semver kind (major / minor / patch).
 * Candidates ranked above the already resolved main candidate were rejected
 * by resolveCandidateTag (non-container artifacts) and are not checked again.
 */
export async function resolveUpdateCandidatesByKind(
    registryProvider: Registry,
    container: Container,
    tagsCandidates: string[],
    resolvedTag: string,
    logContainer?: {
        info: (msg: string) => void;
        warn?: (msg: string) => void;
        debug?: (msg: string) => void;
    },
    resolveKindTags?: (tags: string[]) => Promise<string | undefined>,
): Promise<UpdateCandidates> {
    const resolvedIndex = tagsCandidates.indexOf(resolvedTag);
    if (resolvedIndex === -1) {
        return {};
    }
    const groups = groupCandidatesByKind(
        container.image.tag.value,
        tagsCandidates.slice(resolvedIndex),
        container.transformTags,
        container,
    );
    const updateCandidates: UpdateCandidates = {};
    for (const [kind, tags] of Object.entries(groups)) {
        if (tags[0] === resolvedTag) {
            updateCandidates[kind] = resolvedTag;
            continue;
        }
        try {
            const tag = resolveKindTags
                ? await resolveKindTags(tags)
                : (
                      await resolveCandidateTag(
                          registryProvider,
                          container.image,
                          tags,
                          logContainer,
                      )
                  ).tag;
            if (tag) {
                updateCandidates[kind] = tag;
            }
        } catch (e: any) {
            if (logContainer && typeof logContainer.debug === 'function') {
                logContainer.debug(
                    `Failed to resolve ${kind} update candidate (${e.message})`,
                );
            }
        }
    }
    return updateCandidates;
}

export function getUserAgent(): string {
    return `wud/${getVersion()}`;
}

export interface RegistryTagCacheEntry {
    tags: string[];
    timestamp: number;
    lastTag?: string;
}

/**
 * Parse RFC 5988 Link header looking for `rel="next"`.
 * Example: `</v2/immich-app/immich-machine-learning/tags/list?last=v1.39.0&n=1000>; rel="next"`
 */
export function parseNextLink(
    linkHeader?: string | string[],
): string | undefined {
    if (!linkHeader) {
        return undefined;
    }
    const headerStr = Array.isArray(linkHeader)
        ? linkHeader.join(',')
        : typeof linkHeader === 'string'
          ? linkHeader
          : undefined;
    if (!headerStr) {
        return undefined;
    }
    const linkRegex = /<([^>]+)>(?:\s*;[^,]*)*/g;
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(headerStr)) !== null) {
        const fullEntry = match[0];
        const url = match[1].trim();
        if (/;\s*rel=["']?next["']?(?:[;\s]|$)/i.test(fullEntry)) {
            return url;
        }
    }
    return undefined;
}

const OCI_DIGEST_REGEX = /^[a-z0-9]+(?:[+._-][a-z0-9]+)*:[a-zA-Z0-9=_-]+$/;

/**
 * Validate that a digest string strictly conforms to the OCI Image Spec digest grammar
 * (`algorithm:encoded`), preventing path traversal or URL injection when interpolated
 * into registry `/manifests/{digest}` or `/blobs/{digest}` URLs.
 */
export function assertValidOciDigest(digest: string): void {
    if (!OCI_DIGEST_REGEX.test(digest)) {
        throw new Error(`Invalid OCI digest: "${digest}"`);
    }
}

/**
 * Resolve the next page URL handling full URLs, absolute paths, or query strings,
 * enforcing strict same-origin validation against the registry base URL.
 */
export function resolveNextPageUrl(
    registryBaseUrl: string,
    imageName: string,
    nextLink: string,
): string {
    const baseUrl = new URL(registryBaseUrl);
    const expectedOrigin = baseUrl.origin;

    const extracted = parseNextLink(nextLink) || nextLink.trim();
    let link = extracted;
    if (link.startsWith('<')) {
        const match = link.match(/<([^>]+)>/);
        if (match) {
            link = match[1].trim();
        }
    }

    let resolvedUrl: URL;
    if (link.startsWith('//')) {
        resolvedUrl = new URL(link, baseUrl);
    } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(link)) {
        resolvedUrl = new URL(link);
    } else if (link.startsWith('/')) {
        resolvedUrl = new URL(link, expectedOrigin);
    } else if (link.startsWith('?')) {
        resolvedUrl = new URL(
            `${registryBaseUrl}/${imageName}/tags/list${link}`,
        );
    } else {
        resolvedUrl = new URL(
            `${registryBaseUrl}/${imageName}/tags/list/${link}`,
        );
    }

    if (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') {
        throw new Error(
            `Cross-origin pagination Link header rejected: unsupported protocol "${resolvedUrl.protocol}"`,
        );
    }

    if (resolvedUrl.origin !== expectedOrigin) {
        throw new Error(
            `Cross-origin pagination Link header rejected: expected origin "${expectedOrigin}", got "${resolvedUrl.origin}"`,
        );
    }

    return resolvedUrl.toString();
}

/**
 * Docker Registry Abstract class.
 */
export class Registry extends Component {
    static getUserAgent(): string {
        return getUserAgent();
    }

    private activeRequests = 0;
    private readonly pendingRequests: (() => void)[] = [];

    private activePulls = 0;
    private readonly pendingPulls: (() => void)[] = [];
    private pullsDeferredUntil = 0;

    protected readonly tagCache: Map<string, RegistryTagCacheEntry> = new Map();
    private readonly tagAliases = new TagAliasCache();
    private readonly imageConfigCache = new Map<string, RegistryImageConfig>();
    private readonly tagDigestHints = new Map<string, string>();
    private readonly immutableManifestCache = new Map<
        string,
        RegistryManifest
    >();

    clearTagCache(): void {
        this.tagCache.clear();
        this.imageConfigCache.clear();
        this.tagDigestHints.clear();
        this.immutableManifestCache.clear();
    }

    private lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
        if (!cache.has(key)) {
            return undefined;
        }
        const value = cache.get(key) as V;
        cache.delete(key);
        cache.set(key, value);
        return value;
    }

    private lruSet<V>(
        cache: Map<string, V>,
        key: string,
        value: V,
        maxSize = MAX_METADATA_CACHE_SIZE,
    ): void {
        if (cache.has(key)) {
            cache.delete(key);
        }
        cache.set(key, value);
        if (cache.size > maxSize) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) {
                cache.delete(oldestKey);
            }
        }
    }

    protected getTagCacheKey(image: ContainerImage): string {
        const registryUrl = image.registry?.url || '';
        return `${registryUrl}/${image.name}`;
    }

    protected getCachedTags(image: ContainerImage): string[] | undefined {
        const ttlMs = (this.configuration.tagcachettl ?? 300) * 1000;
        if (ttlMs <= 0) {
            return undefined;
        }
        const key = this.getTagCacheKey(image);
        const cached = this.tagCache.get(key);
        if (cached && Date.now() - cached.timestamp < ttlMs) {
            return [...cached.tags];
        }
        return undefined;
    }

    protected setCachedTags(
        image: ContainerImage,
        tags: string[],
        lastTag?: string,
    ): void {
        const ttlMs = (this.configuration.tagcachettl ?? 300) * 1000;
        if (ttlMs <= 0) {
            return;
        }
        const key = this.getTagCacheKey(image);
        this.tagCache.set(key, {
            tags: [...tags],
            timestamp: Date.now(),
            lastTag,
        });
    }

    async hasTag(image: ContainerImage, tag: string): Promise<boolean> {
        try {
            await this.callRegistry({
                image,
                method: 'head',
                url: `${image.registry.url}/${image.name}/manifests/${tag}`,
                headers: {
                    Accept: 'application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json',
                },
                resolveWithFullResponse: true,
            });
            return true;
        } catch (error: any) {
            if (isHttpError(error) && error.status === 404) {
                return false;
            }
            if (error?.response?.status === 404) {
                return false;
            }
            throw error;
        }
    }

    validateConfiguration(
        configuration: ComponentConfiguration,
    ): ComponentConfiguration {
        const isObjectConfiguration =
            configuration !== null &&
            typeof configuration === 'object' &&
            !Array.isArray(configuration);
        const {
            concurrency,
            pullconcurrency,
            proxy,
            webhook,
            maxpages,
            pagethrottle,
            tagcachettl,
            ...providerConfiguration
        } = isObjectConfiguration
            ? configuration
            : {
                  concurrency: undefined,
                  pullconcurrency: undefined,
                  proxy: undefined,
                  webhook: undefined,
                  maxpages: undefined,
                  pagethrottle: undefined,
                  tagcachettl: undefined,
              };

        const concurrencyValidated = this.joi
            .number()
            .integer()
            .min(1)
            .default(DEFAULT_CONCURRENCY)
            .validate(concurrency);
        if (concurrencyValidated.error) {
            throw concurrencyValidated.error;
        }

        const pullConcurrencyValidated = this.joi
            .number()
            .integer()
            .min(1)
            .optional()
            .validate(pullconcurrency);
        if (pullConcurrencyValidated.error) {
            throw pullConcurrencyValidated.error;
        }

        const proxyValidated = this.joi
            .string()
            .uri()
            .optional()
            .validate(proxy);
        if (proxyValidated.error) {
            throw proxyValidated.error;
        }

        const webhookValidated = this.joi
            .object({ token: this.joi.string().min(1).required() })
            .unknown(false)
            .optional()
            .validate(webhook);
        if (webhookValidated.error) throw webhookValidated.error;

        const maxPagesValidated = this.joi
            .number()
            .integer()
            .min(1)
            .optional()
            .validate(maxpages);
        if (maxPagesValidated.error) throw maxPagesValidated.error;

        const pageThrottleValidated = this.joi
            .number()
            .integer()
            .min(0)
            .default(0)
            .optional()
            .validate(pagethrottle);
        if (pageThrottleValidated.error) throw pageThrottleValidated.error;

        const tagCacheTtlValidated = this.joi
            .number()
            .integer()
            .min(0)
            .default(300)
            .optional()
            .validate(tagcachettl);
        if (tagCacheTtlValidated.error) throw tagCacheTtlValidated.error;

        const providerSchema = this.getConfigurationSchema();
        let providerConfigurationValidated = providerSchema.validate(
            isObjectConfiguration ? providerConfiguration : configuration,
        );
        if (
            providerConfigurationValidated.error &&
            isObjectConfiguration &&
            (Object.hasOwn(configuration, 'concurrency') ||
                Object.hasOwn(configuration, 'pullconcurrency') ||
                Object.hasOwn(configuration, 'proxy') ||
                Object.hasOwn(configuration, 'webhook') ||
                Object.hasOwn(configuration, 'maxpages') ||
                Object.hasOwn(configuration, 'pagethrottle') ||
                Object.hasOwn(configuration, 'tagcachettl')) &&
            Object.keys(providerConfiguration).length === 0
        ) {
            const anonymousConfigurationValidated = providerSchema.validate('');
            if (!anonymousConfigurationValidated.error) {
                providerConfigurationValidated =
                    anonymousConfigurationValidated;
            }
        }
        if (providerConfigurationValidated.error) {
            throw providerConfigurationValidated.error;
        }

        return {
            ...(providerConfigurationValidated.value !== null &&
            typeof providerConfigurationValidated.value === 'object'
                ? providerConfigurationValidated.value
                : {}),
            concurrency: concurrencyValidated.value,
            ...(pullConcurrencyValidated.value !== undefined
                ? { pullconcurrency: pullConcurrencyValidated.value }
                : {}),
            ...(webhookValidated.value !== undefined
                ? { webhook: webhookValidated.value }
                : {}),
            ...(proxyValidated.value !== undefined
                ? { proxy: proxyValidated.value }
                : {}),
            ...(maxPagesValidated.value !== undefined
                ? { maxpages: maxPagesValidated.value }
                : {}),
            ...(pagethrottle !== undefined
                ? { pagethrottle: pageThrottleValidated.value }
                : {}),
            ...(tagcachettl !== undefined
                ? { tagcachettl: tagCacheTtlValidated.value }
                : {}),
        };
    }

    parseWebhook(body: unknown): RegistryPushHint[] {
        void body;
        throw new Error('Registry webhook format is unsupported');
    }

    maskConfiguration(
        configuration?: ComponentConfiguration,
    ): ComponentConfiguration {
        const masked = { ...(configuration || this.configuration) };
        if (masked.webhook?.token)
            masked.webhook = {
                ...masked.webhook,
                token: Registry.mask(masked.webhook.token),
            };
        if (masked.proxy) {
            masked.proxy = maskProxy(masked.proxy);
        }
        return masked;
    }

    /**
     * Encode Bse64(login:password)
     */
    static base64Encode(login: string, token: string) {
        return Buffer.from(`${login}:${token}`, 'utf-8').toString('base64');
    }

    /**
     * Check if the digest label value is to be watched for this registry (to be overridden).
     */
    shouldWatchDigest(
        wudWatchDigestLabelValue?: string,
        _image?: string,
        watchDigestDefault?: boolean,
    ): boolean {
        if (
            wudWatchDigestLabelValue !== undefined &&
            wudWatchDigestLabelValue !== ''
        ) {
            return wudWatchDigestLabelValue.toLowerCase() === 'true';
        }
        return watchDigestDefault !== undefined ? watchDigestDefault : true;
    }

    /**
     * If this registry is responsible for the image url (to be overridden).
     */
    match(_imageUrl: string): boolean {
        return false;
    }

    /**
     * Normalize image according to Registry Custom characteristics (to be overridden).
     */
    normalizeImage(image: ContainerImage): ContainerImage {
        return image;
    }

    /**
     * Authenticate and set authentication value to requestOptions.
     */
    async authenticate(
        _image: ContainerImage,
        requestOptions: HttpRequestOptions,
    ): Promise<HttpRequestOptions> {
        return requestOptions;
    }

    /**
     * Get Tags.
     */
    async getTags(image: ContainerImage): Promise<string[]> {
        this.log.debug(`Get ${image.name} tags`);
        const cachedTags = this.getCachedTags(image);
        if (cachedTags) {
            this.log.debug(
                `Tag cache hit for ${image.name} (${cachedTags.length} tags)`,
            );
            return cachedTags;
        }

        const tags = await this.paginateTags(image);
        this.setCachedTags(image, tags);
        return tags;
    }

    /**
     * Paginate tags from registry.
     */
    protected async paginateTags(
        image: ContainerImage,
        firstPage?: HttpResponse<RegistryTagsList>,
        startingCursor?: string,
    ): Promise<string[]> {
        const tags: string[] = [];
        let page = firstPage;
        let pageCount = page ? 1 : 0;
        let hasNext = true;
        let link: string | undefined = undefined;
        const maxPages = this.configuration.maxpages as number | undefined;
        const pageThrottleMs = (this.configuration.pagethrottle ?? 0) as number;

        if (page) {
            const pageTags = page.data && page.data.tags ? page.data.tags : [];
            tags.push(...pageTags);
            const rawLinkHeader = getResponseHeader(page.headers, 'link');
            const nextLink = parseNextLink(rawLinkHeader);
            hasNext = nextLink !== undefined;
            link = rawLinkHeader;
        }

        while (hasNext) {
            if (maxPages !== undefined && pageCount >= maxPages) {
                this.log.debug(
                    `Reached max pages limit (${maxPages}) for ${image.name}`,
                );
                break;
            }

            if (pageCount > 0 && pageThrottleMs > 0) {
                await new Promise((resolve) =>
                    setTimeout(resolve, pageThrottleMs),
                );
            }

            const lastItem =
                tags.length > 0 ? tags[tags.length - 1] : startingCursor;

            try {
                page = await this.getTagsPage(image, lastItem, link);
            } catch (error: any) {
                const status = isHttpError(error)
                    ? error.status
                    : error?.response?.status;
                if (status === 429) {
                    this.log.warn(
                        `Rate limit reached for ${image.name} after ${pageCount} pages; aborting tag pagination to avoid partial results`,
                    );
                }
                throw error;
            }

            pageCount += 1;
            const pageTags =
                page && page.data && page.data.tags ? page.data.tags : [];
            tags.push(...pageTags);

            const rawLinkHeader = getResponseHeader(page?.headers, 'link');
            const nextLink = parseNextLink(rawLinkHeader);
            hasNext = nextLink !== undefined;
            link = rawLinkHeader;
        }

        // Sort alpha then reverse to get higher values first
        tags.sort();
        tags.reverse();
        return tags;
    }

    /**
     * Get tags page
     */
    getTagsPage(
        image: ContainerImage,
        lastItem: string | undefined = undefined,
        link: string | undefined = undefined,
    ) {
        // Default items per page (not honoured by all registries)
        const itemsPerPage = 1000;
        const last = lastItem ? `&last=${lastItem}` : '';
        const url = link
            ? resolveNextPageUrl(image.registry.url, image.name, link)
            : `${image.registry.url}/${image.name}/tags/list?n=${itemsPerPage}${last}`;
        return this.callRegistry<RegistryTagsList>({
            image,
            url,
            resolveWithFullResponse: true,
        });
    }

    getTagVersions(
        image: ContainerImage,
        manifests: readonly (RegistryManifest | undefined)[],
    ) {
        return this.tagAliases.resolve(
            image,
            manifests,
            () => this.scanTagAliases(image),
            (error) => this.getRetryAfterMs(error),
        );
    }

    /** Update tag caches can start at the running tag or contain only partial results. */
    private async scanTagAliases(image: ContainerImage): Promise<TagAlias[]> {
        const repository = `${image.registry.url}/${image.name}`;
        const first = new URL(`${repository}/tags/list?n=1000`);
        const tags: string[] = [];
        let url = first;
        for (let page = 1; ; page++) {
            const { status, data, headers } =
                await this.callRegistry<RegistryTagsList>({
                    image,
                    url: url.href,
                    alias: true,
                    resolveWithFullResponse: true,
                });
            if (
                status !== 200 ||
                data?.name !== image.name ||
                !Array.isArray(data.tags) ||
                data.tags.some((tag) => typeof tag !== 'string')
            )
                return [];
            tags.push(...data.tags);
            const linkHeader = getResponseHeader(headers, 'link');
            if (!linkHeader) {
                // Older registries can silently stop on a full page without a Link.
                const requested = Number(url.searchParams.get('n') ?? 1000);
                if (
                    !Number.isSafeInteger(requested) ||
                    data.tags.length >= requested
                )
                    return [];
                break;
            }
            const next = parseNextLink(linkHeader);
            if (!next || page >= Math.min(2, this.configuration.maxpages ?? 2))
                return [];
            url = new URL(
                resolveNextPageUrl(image.registry.url, image.name, next),
            );
            if (
                url.pathname !== first.pathname ||
                url.username ||
                url.password ||
                url.hash ||
                url.href === first.href
            )
                return [];
            if (this.configuration.pagethrottle) {
                await new Promise((resolve) =>
                    setTimeout(resolve, this.configuration.pagethrottle),
                );
            }
        }
        const aliases: TagAlias[] = [];
        for (const tag of aliasWindow(tags)) {
            const response = await this.callRegistry({
                image,
                method: 'head',
                url: `${repository}/manifests/${tag}`,
                headers: { Accept: MANIFEST_ACCEPT },
                alias: true,
                resolveWithFullResponse: true,
            });
            const digest = getResponseHeader(
                response.headers,
                'docker-content-digest',
            );
            if (response.status !== 200 || !isDigest(digest)) return [];
            aliases.push({ version: tag.replace(/^v/, ''), digest });
        }
        return aliases;
    }

    /**
     * Get image manifest for a remote tag.
     */
    async getImageManifestDigest(
        image: ContainerImage,
        digest?: string,
        selectVersion: boolean | 'single-platform' = false,
        options?: { compareInstalled?: boolean; allowHeadCache?: boolean },
    ): Promise<RegistryManifest> {
        if (selectVersion && digest) assertValidOciDigest(digest);
        const tagOrDigest = digest || image.tag.value;
        const useHeadCache = Boolean(
            options?.allowHeadCache &&
            !digest &&
            !selectVersion &&
            !options?.compareInstalled,
        );
        const repoKey = this.getTagCacheKey(image);
        const tagHintKey = `${repoKey}:${image.tag.value}`;
        const platformKey = `${image.os || ''}/${image.architecture || ''}/${image.variant || ''}`;

        if (useHeadCache) {
            const hintedDigest = this.lruGet(this.tagDigestHints, tagHintKey);
            if (hintedDigest) {
                const manifestCacheKey = `${repoKey}@${hintedDigest}@${platformKey}`;
                const cachedManifest = this.lruGet(
                    this.immutableManifestCache,
                    manifestCacheKey,
                );
                if (cachedManifest) {
                    try {
                        const headResponse = await this.callRegistry({
                            image,
                            method: 'head',
                            url: `${image.registry.url}/${image.name}/manifests/${image.tag.value}`,
                            headers: {
                                Accept: MANIFEST_ACCEPT,
                            },
                            resolveWithFullResponse: true,
                        });
                        const headDigest = getResponseHeader(
                            headResponse?.headers,
                            'docker-content-digest',
                        );
                        if (
                            isDigest(headDigest) &&
                            headDigest === hintedDigest
                        ) {
                            this.log.debug(
                                `${this.getId()} - Manifest HEAD cache hit for ${image.name}:${image.tag.value} (${headDigest})`,
                            );
                            return { ...cachedManifest };
                        }
                        this.tagDigestHints.delete(tagHintKey);
                    } catch {
                        this.tagDigestHints.delete(tagHintKey);
                    }
                }
            }
        }

        let manifestDigestFound;
        let manifestMediaType;
        this.log.debug(
            `${this.getId()} - Get ${image.name}:${tagOrDigest} manifest`,
        );
        let indexDigest: string | undefined;
        const response = await this.callRegistry<any>({
            image,
            url: `${image.registry.url}/${image.name}/manifests/${tagOrDigest}`,
            headers: {
                Accept: MANIFEST_ACCEPT,
            },
            resolveWithFullResponse: true,
            responseType: 'buffer',
            ...(selectVersion ? { rawLimit: MANIFEST_LIMIT } : {}),
        });
        const body = response?.data ?? response;
        const raw = Buffer.isBuffer(body) ? body : undefined;
        const responseManifests: RegistryManifestResponse = selectVersion
            ? readRegistryJson(body, MANIFEST_LIMIT)
            : raw
              ? parseRegistryJson(raw.toString('utf8').replace(/^\uFEFF/, ''))
              : body;
        const rootContentDigest = getResponseHeader(
            response?.headers,
            'docker-content-digest',
        );
        const cacheManifestIfEligible = (
            manifest: RegistryManifest,
        ): RegistryManifest => {
            if (useHeadCache && isDigest(rootContentDigest)) {
                this.lruSet(this.tagDigestHints, tagHintKey, rootContentDigest);
                this.lruSet(
                    this.immutableManifestCache,
                    `${repoKey}@${rootContentDigest}@${platformKey}`,
                    { ...manifest },
                );
            }
            return manifest;
        };
        if (responseManifests) {
            if (isNonContainerArtifact(responseManifests)) {
                this.log.debug(
                    `${this.getId()} - Manifest for ${image.name}:${tagOrDigest} is a non-container OCI artifact`,
                );
                throw new UnsupportedArtifactError(
                    `Unsupported artifact: ${image.name}:${tagOrDigest} is a non-container OCI artifact`,
                );
            }
            if (responseManifests.schemaVersion === 2) {
                log.debug('Manifests found with schemaVersion = 2');
                const headerContentType = getHeaderContentType(
                    response && response.headers ? response.headers : undefined,
                );
                let effectiveMediaType =
                    (responseManifests.mediaType &&
                        responseManifests.mediaType.trim().toLowerCase()) ||
                    headerContentType;

                const isKnownMediaType =
                    effectiveMediaType ===
                        'application/vnd.docker.distribution.manifest.list.v2+json' ||
                    effectiveMediaType ===
                        'application/vnd.oci.image.index.v1+json' ||
                    effectiveMediaType ===
                        'application/vnd.docker.distribution.manifest.v2+json' ||
                    effectiveMediaType ===
                        'application/vnd.oci.image.manifest.v1+json';

                if (!isKnownMediaType) {
                    if (Array.isArray(responseManifests.manifests)) {
                        effectiveMediaType =
                            'application/vnd.oci.image.index.v1+json';
                    } else if (
                        responseManifests.config ||
                        Array.isArray(responseManifests.layers)
                    ) {
                        effectiveMediaType =
                            'application/vnd.oci.image.manifest.v1+json';
                    }
                }

                log.debug(
                    `Manifests media type detected [${effectiveMediaType}]`,
                );
                if (
                    effectiveMediaType ===
                        'application/vnd.docker.distribution.manifest.list.v2+json' ||
                    effectiveMediaType ===
                        'application/vnd.oci.image.index.v1+json'
                ) {
                    indexDigest =
                        rootContentDigest ||
                        (tagOrDigest.startsWith('sha256:')
                            ? tagOrDigest
                            : undefined);
                    log.debug(
                        `Filter manifest for [arch=${image.architecture}, os=${image.os}, variant=${image.variant}]`,
                    );
                    let manifestFound;
                    const manifestFounds = responseManifests.manifests
                        ? responseManifests.manifests.filter(
                              (manifest: any) =>
                                  manifest.platform &&
                                  manifest.platform.architecture ===
                                      image.architecture &&
                                  manifest.platform.os === image.os &&
                                  (!manifest.artifactType ||
                                      !manifest.artifactType.startsWith(
                                          'application/vnd.cncf.helm.',
                                      )) &&
                                  (!manifest.mediaType ||
                                      !manifest.mediaType.startsWith(
                                          'application/vnd.cncf.helm.',
                                      )),
                          )
                        : [];

                    // 1 manifest matching al least? Get the first one (better than nothing)
                    if (manifestFounds.length > 0) {
                        [manifestFound] = manifestFounds;
                    }

                    // Multiple matching manifests? Try to refine using variant filtering
                    if (manifestFounds.length > 1) {
                        const manifestFoundFilteredOnVariant =
                            manifestFounds.find(
                                (manifest: any) =>
                                    manifest.platform.variant === image.variant,
                            );

                        // Manifest exactly matching with variant? Select it
                        if (manifestFoundFilteredOnVariant) {
                            manifestFound = manifestFoundFilteredOnVariant;
                        }
                    }

                    if (manifestFound) {
                        assertValidOciDigest(manifestFound.digest);
                        log.debug(
                            `Manifest found with [digest=${manifestFound.digest}, mediaType=${manifestFound.mediaType}]`,
                        );
                        manifestDigestFound = manifestFound.digest;
                        manifestMediaType =
                            manifestFound.mediaType ||
                            'application/vnd.oci.image.manifest.v1+json';
                    }
                } else if (
                    effectiveMediaType ===
                        'application/vnd.docker.distribution.manifest.v2+json' ||
                    effectiveMediaType ===
                        'application/vnd.oci.image.manifest.v1+json'
                ) {
                    if (response.status !== 200 || !raw) {
                        throw new Error(
                            'Direct manifest GET requires HTTP 200 and raw bytes',
                        );
                    }
                    const installedManifestMatch =
                        !digest &&
                        image.digest?.watch &&
                        matchesManifestDigest(raw, image.digest.repo);
                    const comparisonOnly = Boolean(
                        installedManifestMatch &&
                        options?.compareInstalled &&
                        !selectVersion,
                    );
                    const verifiedGetDigest = matchesManifestDigest(
                        raw,
                        rootContentDigest,
                    )
                        ? rootContentDigest
                        : undefined;
                    const configDigest = responseManifests.config?.digest;
                    const direct: RegistryManifest = {
                        version: 2,
                        ...(configDigest ? { configDigest } : {}),
                        ...(installedManifestMatch
                            ? { installedManifestMatch: true }
                            : {}),
                    };
                    // Reuse the installed identity only when the registry advertises
                    // that exact digest for the verified bytes. Otherwise retain HEAD.
                    const resolved =
                        comparisonOnly &&
                        verifiedGetDigest &&
                        verifiedGetDigest === image.digest.repo
                            ? verifiedGetDigest
                            : await this.resolveDirectManifestDigest(
                                  image,
                                  tagOrDigest,
                                  effectiveMediaType,
                                  raw,
                                  digest,
                                  verifiedGetDigest,
                                  comparisonOnly,
                                  Boolean(selectVersion),
                              );
                    // An explicit successful GET established this exact route.
                    // Another digest for the same bytes may not be routable.
                    if (resolved) {
                        direct.digest = digest ?? resolved;
                        if (digest && resolved !== digest) {
                            direct.comparisonDigest = resolved;
                        }
                    }
                    if (selectVersion && resolved) {
                        direct.versionTarget = versionTarget(
                            image,
                            raw,
                            {
                                ...responseManifests,
                                mediaType:
                                    responseManifests.mediaType ||
                                    getHeaderContentType(response.headers),
                            },
                            resolved,
                            rootContentDigest,
                            digest,
                        );
                    }
                    this.log.debug(
                        `Direct manifest resolved [digest=${direct.digest ?? 'unavailable'}, version=2]`,
                    );
                    return cacheManifestIfEligible(direct);
                }
            } else if (responseManifests.schemaVersion === 1) {
                log.debug('Manifests found with schemaVersion = 1');
                const v1Compat = parseRegistryJson<{
                    config?: { Image?: string };
                    created?: string;
                }>(responseManifests.history[0].v1Compatibility);
                const manifestFound = {
                    digest: v1Compat.config ? v1Compat.config.Image : undefined,
                    created: v1Compat.created,
                    version: 1,
                };
                log.debug(
                    `Manifest found with [digest=${manifestFound.digest}, created=${manifestFound.created}, version=${manifestFound.version}]`,
                );
                return cacheManifestIfEligible(manifestFound);
            }
            if (
                (manifestDigestFound &&
                    manifestMediaType ===
                        'application/vnd.docker.distribution.manifest.v2+json') ||
                (manifestDigestFound &&
                    manifestMediaType ===
                        'application/vnd.oci.image.manifest.v1+json')
            ) {
                log.debug(
                    'Calling registry to get docker-content-digest header',
                );
                const responseManifest =
                    await this.callRegistry<RegistryManifestResponse>({
                        image,
                        method: 'head',
                        ...(selectVersion ? { rawLimit: MANIFEST_LIMIT } : {}),
                        url: `${image.registry.url}/${image.name}/manifests/${manifestDigestFound}`,
                        headers: {
                            Accept: manifestMediaType,
                        },
                        resolveWithFullResponse: true,
                    });
                const resolvedDigest =
                    getResponseHeader(
                        responseManifest?.headers,
                        'docker-content-digest',
                    ) || manifestDigestFound;
                const manifestFound: RegistryManifest = {
                    digest: resolvedDigest,
                    version: 2,
                    ...(indexDigest ? { indexDigest } : {}),
                };
                if (selectVersion) {
                    manifestFound.versionTarget = versionTarget(
                        image,
                        response.data,
                        {
                            ...responseManifests,
                            mediaType:
                                responseManifests.mediaType ||
                                getHeaderContentType(response.headers),
                        },
                        resolvedDigest,
                        rootContentDigest,
                        digest,
                    );
                    // A cluster's default architecture does not establish the running platform.
                    if (
                        selectVersion === 'single-platform' &&
                        manifestFound.versionTarget?.child
                    ) {
                        manifestFound.versionTarget.createdOnly = true;
                    }
                }
                log.debug(
                    `Manifest found with [digest=${manifestFound.digest}, indexDigest=${manifestFound.indexDigest}, version=${manifestFound.version}]`,
                );
                return cacheManifestIfEligible(manifestFound);
            }
            if (
                (manifestDigestFound &&
                    manifestMediaType ===
                        'application/vnd.docker.container.image.v1+json') ||
                (manifestDigestFound &&
                    manifestMediaType ===
                        'application/vnd.oci.image.config.v1+json')
            ) {
                const manifestFound = {
                    digest: manifestDigestFound,
                    version: 1,
                };
                log.debug(
                    `Manifest found with [digest=${manifestFound.digest}, version=${manifestFound.version}]`,
                );
                return cacheManifestIfEligible(manifestFound);
            }
        }
        // Empty result...
        throw new Error('Unexpected error; no manifest found');
    }

    private async resolveDirectManifestDigest(
        image: ContainerImage,
        reference: string,
        mediaType: string,
        raw: Buffer,
        requestedDigest: string | undefined,
        verifiedGetDigest: string | undefined,
        comparisonOnly: boolean,
        selectVersion: boolean,
    ): Promise<string | undefined> {
        if (requestedDigest && !matchesManifestDigest(raw, requestedDigest)) {
            throw new Error(
                'Direct manifest requested digest does not match the GET body',
            );
        }
        const head = await this.callRegistry({
            image,
            method: 'head',
            ...(selectVersion ? { rawLimit: MANIFEST_LIMIT } : {}),
            url: `${image.registry.url}/${image.name}/manifests/${reference}`,
            headers: { Accept: mediaType },
            resolveWithFullResponse: true,
        });
        if (head.status !== 200) {
            throw new Error('Direct manifest HEAD requires HTTP 200');
        }
        const headDigest = getResponseHeader(
            head.headers,
            'docker-content-digest',
        );
        if (!headDigest) {
            if (requestedDigest) return requestedDigest;
            if (verifiedGetDigest) {
                // A verified GET header proves content identity, not that this
                // registry will serve a follow-up request at that address.
                const confirmation = await this.callRegistry<Buffer>({
                    image,
                    url: `${image.registry.url}/${image.name}/manifests/${verifiedGetDigest}`,
                    headers: { Accept: mediaType },
                    responseType: 'buffer',
                    ...(selectVersion ? { rawLimit: MANIFEST_LIMIT } : {}),
                    resolveWithFullResponse: true,
                });
                if (
                    confirmation.status !== 200 ||
                    !Buffer.isBuffer(confirmation.data) ||
                    !confirmation.data.equals(raw)
                ) {
                    throw new Error(
                        'Direct manifest fallback digest address does not match the GET body',
                    );
                }
                return verifiedGetDigest;
            }
            if (comparisonOnly) return undefined;
            throw new Error(
                'Direct manifest has no verifiable digest in GET or HEAD',
            );
        }
        if (!matchesManifestDigest(raw, headDigest)) {
            throw new Error(
                'Direct manifest HEAD digest does not match the GET body',
            );
        }
        return headDigest;
    }

    /**
     * Get the version label and build date of a remote image.
     *
     * A digest-only update ("sha A -> sha B") says nothing about what changed.
     * Both the `org.opencontainers.image.version` label and the build date live
     * in the image config blob, which the manifest points at.
     *
     * Pass `knownConfigDigest` when the manifest has already been fetched (see
     * `RegistryManifest.configDigest`) to resolve the config in a single request
     * instead of two.
     */
    async getImageConfig(
        image: ContainerImage,
        manifestDigest: string,
        knownConfigDigest?: string,
        selection?: { source: string; target?: VersionTarget },
        options?: { allowCache?: boolean },
    ): Promise<RegistryImageConfig> {
        this.log.debug(
            `${this.getId()} - Get ${image.name}@${manifestDigest} image config`,
        );

        const canUseConfigCache = Boolean(
            options?.allowCache && isDigest(manifestDigest) && !selection,
        );
        const configCacheKey = canUseConfigCache
            ? `${this.getTagCacheKey(image)}@${manifestDigest}`
            : undefined;
        if (configCacheKey) {
            const cached = this.lruGet(this.imageConfigCache, configCacheKey);
            if (cached) {
                this.log.debug(
                    `${this.getId()} - Image config cache hit for ${image.name}@${manifestDigest}`,
                );
                return { ...cached };
            }
        }

        let descriptor = selection?.target?.config;
        const child = selection?.target?.child;
        if (selection && !descriptor && !child) return {};
        let configDigest = selection ? descriptor?.digest : knownConfigDigest;
        if (!configDigest) {
            assertValidOciDigest(manifestDigest);
            // Addressing a manifest by its own digest never yields an index,
            // so only the single-platform manifest types are accepted here.
            const data = await this.callRegistry<
                RegistryManifestResponse | Buffer
            >({
                image,
                url: `${image.registry.url}/${image.name}/manifests/${manifestDigest}`,
                ...(child ? { rawLimit: MANIFEST_LIMIT } : {}),
                headers: {
                    Accept: 'application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json',
                },
            });
            const manifest = Buffer.isBuffer(data)
                ? readRegistryJson<RegistryManifestResponse>(
                      data,
                      MANIFEST_LIMIT,
                      child,
                  )
                : data;
            if (child) {
                if (manifest && !manifest.mediaType)
                    manifest.mediaType = child.mediaType;
                descriptor = imageConfigDescriptor(manifest);
                if (
                    !Buffer.isBuffer(data) ||
                    !descriptor ||
                    manifest.mediaType !== child.mediaType ||
                    child.digest !== manifestDigest
                ) {
                    return {};
                }
            }
            if (manifest && isNonContainerArtifact(manifest)) {
                throw new UnsupportedArtifactError(
                    `Unsupported artifact: ${image.name}@${manifestDigest} is a non-container OCI artifact`,
                );
            }
            configDigest = manifest?.config?.digest;
        }

        if (!configDigest) {
            throw new Error(
                `No config digest found in manifest ${manifestDigest}`,
            );
        }

        assertValidOciDigest(configDigest);

        const data = await this.callRegistry<
            RegistryConfigBlobResponse | Buffer
        >({
            image,
            url: `${image.registry.url}/${image.name}/blobs/${configDigest}`,
            ...(selection ? { rawLimit: CONFIG_LIMIT } : {}),
        });
        if (selection) {
            if (!Buffer.isBuffer(data)) return {};
            const blob = readRegistryJson<RegistryConfigBlobResponse>(
                data,
                CONFIG_LIMIT,
                descriptor,
            );
            const revision = sanitizeOciRevision(
                blob?.config?.Labels?.[OCI_REVISION_LABEL],
            );
            return {
                created:
                    typeof blob?.created === 'string' &&
                    Number.isFinite(Date.parse(blob.created))
                        ? new Date(blob.created).toISOString()
                        : undefined,
                version:
                    !selection.target.createdOnly &&
                    matchesPlatform(image, blob)
                        ? getImageVersion(selection.source, blob.config)
                        : undefined,
                ...(revision !== undefined ? { revision } : {}),
            };
        }
        const configBlob = data as RegistryConfigBlobResponse;

        const rawVersion =
            configBlob?.config?.Labels?.['org.opencontainers.image.version'];
        const revision = sanitizeOciRevision(
            configBlob?.config?.Labels?.[OCI_REVISION_LABEL],
        );
        const imageConfig: RegistryImageConfig = {
            created: configBlob?.created || undefined,
            // Images built with `ARG VERSION` + `LABEL ...version=$VERSION` and no
            // build arg publish an EMPTY label. Keep it undefined rather than '',
            // which the container schema rejects.
            version:
                typeof rawVersion === 'string' && rawVersion.trim() !== ''
                    ? rawVersion.trim()
                    : undefined,
            ...(revision !== undefined ? { revision } : {}),
        };
        this.log.debug(
            `Image config found with [created=${imageConfig.created}, version=${imageConfig.version}]`,
        );
        if (configCacheKey) {
            this.lruSet(this.imageConfigCache, configCacheKey, {
                ...imageConfig,
            });
        }
        return imageConfig;
    }

    async callRegistry<T = any>(options: {
        image: ContainerImage;
        url: string;
        method?: string;
        headers?: Record<string, string>;
        responseType?: 'json' | 'buffer';
        rawLimit?: number;
        alias?: boolean;
        resolveWithFullResponse: true;
    }): Promise<HttpResponse<T>>;

    async callRegistry<T = any>(options: {
        image: ContainerImage;
        url: string;
        method?: string;
        headers?: Record<string, string>;
        responseType?: 'json' | 'buffer';
        rawLimit?: number;
        resolveWithFullResponse?: false;
    }): Promise<T>;

    async callRegistry<T = any>({
        image,
        url,
        method = 'get',
        headers = {
            Accept: 'application/json',
        },
        responseType = 'json',
        rawLimit,
        alias,
        resolveWithFullResponse = false,
    }: {
        image: ContainerImage;
        url: string;
        method?: string;
        headers?: Record<string, string>;
        responseType?: 'json' | 'buffer';
        rawLimit?: number;
        alias?: boolean;
        resolveWithFullResponse?: boolean;
    }): Promise<T | HttpResponse<T>> {
        if (image?.registry?.url) {
            const expectedOrigin = new URL(image.registry.url).origin;
            const targetUrl = new URL(url);
            if (
                targetUrl.protocol !== 'http:' &&
                targetUrl.protocol !== 'https:'
            ) {
                throw new Error(
                    `Cross-origin registry request rejected: unsupported protocol "${targetUrl.protocol}"`,
                );
            }
            if (targetUrl.origin !== expectedOrigin) {
                throw new Error(
                    `Cross-origin registry request rejected: expected origin "${expectedOrigin}", got "${targetUrl.origin}"`,
                );
            }
        }

        const normalizedMethod = method.toUpperCase() as HttpMethod;
        const effectiveResponseType = rawLimit ? 'buffer' : responseType;

        // Request options
        const requestOptions: HttpRequestOptions = {
            url,
            method: normalizedMethod,
            headers: {
                'User-Agent': getUserAgent(),
                ...(headers || {}),
            },
            responseType: effectiveResponseType,
            ...(this.configuration?.proxy
                ? { proxy: this.configuration.proxy }
                : {}),
            // Alias lookups have a strict request budget, including redirects and retries.
            ...(alias
                ? {
                      redirect: 'manual' as const,
                      timeout: 12000,
                      maxBytes: MANIFEST_LIMIT,
                  }
                : {}),
            ...(rawLimit ? { maxBytes: rawLimit, timeout: 12000 } : {}),
        };
        let requestOptionsWithAuth: HttpRequestOptions | undefined;

        for (let retry = 0; ; retry += 1) {
            try {
                const response = await this.withRequestPermit(async () => {
                    const start = new Date().getTime();
                    try {
                        requestOptionsWithAuth =
                            requestOptionsWithAuth ||
                            (await this.authenticate(image, requestOptions));
                        return await httpRequest<T>(requestOptionsWithAuth);
                    } finally {
                        this.observePrometheusSummaryTags(start);
                    }
                });
                if (effectiveResponseType === 'buffer') {
                    const data = response.data;
                    if (isArrayBuffer(data)) {
                        response.data = Buffer.from(data) as T;
                    } else if (
                        !Buffer.isBuffer(data) &&
                        ArrayBuffer.isView(data)
                    ) {
                        response.data = Buffer.from(
                            data.buffer,
                            data.byteOffset,
                            data.byteLength,
                        ) as T;
                    }
                }
                return resolveWithFullResponse ? response : response.data;
            } catch (error: any) {
                const errorStatus = isHttpError(error)
                    ? error.status
                    : error?.response?.status;
                if (
                    rawLimit &&
                    requestOptionsWithAuth &&
                    normalizedMethod === 'GET' &&
                    isHttpError(error) &&
                    error.status === 404 &&
                    error.url === url
                ) {
                    const digest = url.split('/').pop();
                    if (
                        isDigest(digest) &&
                        url ===
                            `${image.registry.url}/${image.name}/manifests/${digest}`
                    ) {
                        throw new MissingManifestError(digest);
                    }
                }
                const failure = rawLimit
                    ? new Error('Registry image metadata unavailable')
                    : error;
                if (
                    alias ||
                    errorStatus !== 429 ||
                    retry >= MAX_RATE_LIMIT_RETRIES
                ) {
                    throw failure;
                }

                const retryAfter = this.getRetryAfterMs(error);
                if (
                    retryAfter !== undefined &&
                    retryAfter > MAX_RETRY_AFTER_MS
                ) {
                    this.log.warn(
                        `Registry rate limited; Retry-After exceeds ${MAX_RETRY_AFTER_MS}ms, deferring until the next check`,
                    );
                    throw failure;
                }

                const delay =
                    retryAfter !== undefined
                        ? Math.max(MIN_RETRY_AFTER_MS, retryAfter)
                        : this.getRateLimitBackoffMs(retry);
                this.log.warn(
                    `Registry rate limited; retry ${retry + 1}/${MAX_RATE_LIMIT_RETRIES} in ${delay}ms`,
                );
                await new Promise((resolve) => setTimeout(resolve, delay));
            }
        }
    }

    private async withRequestPermit<T>(request: () => Promise<T>): Promise<T> {
        if (
            this.activeRequests >=
            (this.configuration.concurrency ?? DEFAULT_CONCURRENCY)
        ) {
            await new Promise<void>((resolve) =>
                this.pendingRequests.push(resolve),
            );
        } else {
            this.activeRequests += 1;
        }

        try {
            return await request();
        } finally {
            const next = this.pendingRequests.shift();
            if (next) {
                next();
            } else {
                this.activeRequests -= 1;
            }
        }
    }

    /**
     * Run an image pull (done by the Docker daemon, not through callRegistry) under this
     * registry's pull limit: at most `pullconcurrency` pulls at once (default 1), started
     * in FIFO order, and none started while pulls are deferred after a rate limit.
     *
     * Pulls have their own limit instead of sharing the request permits: a pull holds its
     * slot for the whole download, which would starve the watcher's manifest checks.
     */
    async withPullPermit<T>(pull: () => Promise<T>): Promise<T> {
        if (
            this.activePulls >=
            (this.configuration.pullconcurrency ?? DEFAULT_PULL_CONCURRENCY)
        ) {
            await new Promise<void>((resolve) =>
                this.pendingPulls.push(resolve),
            );
        } else {
            this.activePulls += 1;
        }

        try {
            const wait = this.pullsDeferredUntil - Date.now();
            if (wait > 0) {
                await new Promise((resolve) => setTimeout(resolve, wait));
            }
            return await pull();
        } finally {
            const next = this.pendingPulls.shift();
            if (next) {
                next();
            } else {
                this.activePulls -= 1;
            }
        }
    }

    /**
     * Hold back every pull from this registry for `delayMs` (a pull was rate limited:
     * the next ones would only hit the same limit). Never shortens an existing deferral.
     */
    deferPulls(delayMs: number) {
        this.pullsDeferredUntil = Math.max(
            this.pullsDeferredUntil,
            Date.now() + delayMs,
        );
    }

    private getRetryAfterMs(error: any): number | undefined {
        const headers: RegistryResponseHeaders | undefined = isHttpError(error)
            ? error.headers
            : error?.response?.headers;
        const retryAfter = getResponseHeader(headers, 'retry-after');

        if (retryAfter === undefined || retryAfter === null) {
            return undefined;
        }

        const retryAfterString = String(retryAfter).trim();
        if (!retryAfterString) {
            return undefined;
        }

        // Numeric seconds (integer or decimal, e.g. "2" or "0.5")
        if (/^\d+(?:\.\d+)?$/.test(retryAfterString)) {
            return Math.ceil(Number(retryAfterString) * 1000);
        }

        // Duration with explicit unit (e.g. Go duration from GHCR like "421.404µs", "250ms", "1.5s", "2m")
        const durationMatch = retryAfterString.match(
            /^(\d+(?:\.\d+)?)\s*(ns|us|µs|μs|ms|s|m)$/i,
        );
        if (durationMatch) {
            const value = Number(durationMatch[1]);
            const multiplier =
                DURATION_UNIT_TO_MS[durationMatch[2].toLowerCase()];
            return Math.ceil(value * multiplier);
        }

        const retryAt = Date.parse(retryAfterString);
        if (Number.isNaN(retryAt) || retryAt <= Date.now()) {
            return undefined;
        }
        return retryAt - Date.now();
    }

    private getRateLimitBackoffMs(retry: number) {
        const exponentialDelay = RATE_LIMIT_BACKOFF_BASE_MS * 2 ** retry;
        return Math.round(
            exponentialDelay / 2 + (Math.random() * exponentialDelay) / 2,
        );
    }

    observePrometheusSummaryTags(start: number) {
        const summaryTags = getSummaryTags();
        if (summaryTags) {
            const end = new Date().getTime();
            summaryTags.observe(
                { type: this.type, name: this.name },
                (end - start) / 1000,
            );
        }
    }

    getImageFullName(image: ContainerImage, tagOrDigest?: string) {
        const tag = tagOrDigest || image.tag?.value || 'latest';
        // digests are separated with @ whereas tags are separated with :
        const tagOrDigestWithSeparator =
            tag.indexOf(':') !== -1 ? `@${tag}` : `:${tag}`;
        let fullName = `${image.registry.url}/${image.name}${tagOrDigestWithSeparator}`;

        fullName = fullName.replace(/https?:\/\//, '');
        fullName = fullName.replace(/\/v2/, '');
        return fullName;
    }

    /**
     * Return {username, pass } or undefined.
     */
    async getAuthPull(): Promise<
        { username?: string; password?: string } | undefined
    > {
        return undefined;
    }

    /**
     * Resolve the first valid container image candidate tag from a list of candidate tags,
     * skipping non-container OCI artifacts (such as Helm charts).
     */
    async resolveCandidateTag(
        image: ContainerImage,
        tagsCandidates: string[],
        logContainer?: {
            info: (msg: string) => void;
            warn?: (msg: string) => void;
            debug?: (msg: string) => void;
        },
    ): Promise<CandidateTagResolution> {
        return resolveCandidateTag(this, image, tagsCandidates, logContainer);
    }
}

export default Registry;
