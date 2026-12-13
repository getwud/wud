import Dockerode from 'dockerode';
import { Logger } from 'pino';
import { Container } from '../../../model/container';

/**
 * Label key prefixes (matched case-insensitively after trimming) that represent
 * WUD control-plane configuration or orchestrator metadata and must never be
 * inherited blindly from an OCI image's baked-in LABEL directives.
 */
export const SENSITIVE_LABEL_PREFIXES = [
    'wud.',
    'getwud.app/',
    'wud/',
    'wud.getwud.io/',
    'trigger.',
    'com.docker.compose.',
    'com.hashicorp.nomad.',
] as const;

const IMMUTABLE_SHA256_REGEX = /^sha256:[0-9a-f]{64}$/i;
const HOOK_LABEL_PREFIX_REGEX = /^wud\.hook\./i;

export type LabelProvenanceStatus = 'verified' | 'unverified';

export interface SanitizeLabelsOptions {
    extraProtectedKeys?: Iterable<string>;
}

export interface SanitizeLabelsResult {
    labels: Record<string, string>;
    strippedKeys: string[];
    provenance: LabelProvenanceStatus;
    imageId?: string;
}

export interface LiveVerifiedContainerResult {
    container: Container;
    provenanceVerified: boolean;
    selfContainerId?: string;
    containerInspect?: Dockerode.ContainerInspectInfo;
    imageInspect?: Dockerode.ImageInspectInfo;
}

export interface ContainerImageRefSource {
    ImageID?: string | null;
    Image?: string | null;
    Config?: {
        Image?: string | null;
    } | null;
}

export interface ImageLabelLookupResult {
    inspected: boolean;
    labels?: Record<string, string>;
    imageId?: string;
    imageInspect?: Dockerode.ImageInspectInfo;
}

export interface ResolveSanitizedLabelsParams {
    dockerApi?: Dockerode;
    containerLabels?: Record<string, string> | null;
    imageRef?: string;
    imageInspect?: Dockerode.ImageInspectInfo | null;
    cache?: ImageLabelCache;
    extraProtectedKeys?: Iterable<string>;
    log?: Pick<Logger, 'warn' | 'debug'>;
    containerName?: string;
}

export interface VerifyContainerLabelsLiveOptions {
    extraProtectedKeys?: Iterable<string>;
    existingContainerInspect?: Dockerode.ContainerInspectInfo;
    existingImageInspect?: Dockerode.ImageInspectInfo;
    selfContainerId?: string;
    log?: Pick<Logger, 'warn' | 'debug'>;
}

type ImageInspectWithLegacyAndPodmanLabels = Dockerode.ImageInspectInfo & {
    ContainerConfig?: { Labels?: Record<string, string> | null } | null;
    Labels?: Record<string, string> | null;
};

type ContainerInspectWithTopLevelLabels = Dockerode.ContainerInspectInfo & {
    Labels?: Record<string, string> | null;
};

function normalizeExtraProtectedKeys(
    extraProtectedKeys?: Iterable<string>,
): Set<string> | undefined {
    if (!extraProtectedKeys) {
        return undefined;
    }
    const normalized = new Set<string>();
    for (const rawKey of extraProtectedKeys) {
        if (typeof rawKey === 'string') {
            const trimmed = rawKey.trim().toLowerCase();
            if (trimmed !== '') {
                normalized.add(trimmed);
            }
        }
    }
    return normalized.size > 0 ? normalized : undefined;
}

function isSensitiveLabelNormalized(
    key: string,
    normalizedExtraKeys?: Set<string>,
): boolean {
    if (!key || typeof key !== 'string') {
        return false;
    }
    const normalized = key.trim().toLowerCase();
    if (normalized === '') {
        return false;
    }
    for (const prefix of SENSITIVE_LABEL_PREFIXES) {
        if (normalized.startsWith(prefix)) {
            return true;
        }
    }
    if (normalizedExtraKeys && normalizedExtraKeys.has(normalized)) {
        return true;
    }
    return false;
}

/**
 * Return true when an image reference is an immutable full SHA-256 digest ID.
 */
export function isImmutableSha256Ref(ref?: string | null): boolean {
    return typeof ref === 'string' && IMMUTABLE_SHA256_REGEX.test(ref.trim());
}

/**
 * Return true if the given label key matches any protected prefix or extra protected key
 * (matched case-insensitively after trimming whitespace).
 */
export function isSensitiveLabel(
    key: string,
    extraProtectedKeys?: Iterable<string>,
): boolean {
    const normalizedExtraKeys = normalizeExtraProtectedKeys(extraProtectedKeys);
    return isSensitiveLabelNormalized(key, normalizedExtraKeys);
}

/**
 * Return true if the label map contains at least one sensitive label key.
 */
export function hasSensitiveLabels(
    labels?: Record<string, string> | null,
    options?: SanitizeLabelsOptions,
): boolean {
    if (!labels || typeof labels !== 'object') {
        return false;
    }
    const normalizedExtraKeys = normalizeExtraProtectedKeys(
        options?.extraProtectedKeys,
    );
    return Object.keys(labels).some((key) =>
        isSensitiveLabelNormalized(key, normalizedExtraKeys),
    );
}

/**
 * Resolve the most immutable image reference available on a Docker list/inspect payload.
 * Prefers `ImageID` (from `listContainers`) and `Image` (which is the `sha256:...` ID
 * on `container.inspect()`) over mutable `Config.Image` tags.
 */
export function getImmutableImageRef(
    container?: ContainerImageRefSource | null,
): string | undefined {
    if (!container || typeof container !== 'object') {
        return undefined;
    }
    if (
        typeof container.ImageID === 'string' &&
        container.ImageID.trim() !== ''
    ) {
        return container.ImageID.trim();
    }
    if (typeof container.Image === 'string' && container.Image.trim() !== '') {
        return container.Image.trim();
    }
    if (
        typeof container.Config?.Image === 'string' &&
        container.Config.Image.trim() !== ''
    ) {
        return container.Config.Image.trim();
    }
    return undefined;
}

function copyValidStringLabels(
    source: Record<string, string> | null | undefined,
    target: Record<string, string>,
): void {
    if (!source || typeof source !== 'object') {
        return;
    }
    for (const [key, value] of Object.entries(source)) {
        if (typeof value === 'string') {
            target[key] = value;
        }
    }
}

/**
 * Extract image-level labels from a Docker / Podman image inspect payload,
 * reading legacy `ContainerConfig.Labels`, Podman top-level `Labels`, and
 * standard `Config.Labels`.
 */
export function extractImageLabels(
    imageInspect?: Dockerode.ImageInspectInfo | null,
): Record<string, string> {
    if (!imageInspect || typeof imageInspect !== 'object') {
        return {};
    }
    const inspect = imageInspect as ImageInspectWithLegacyAndPodmanLabels;
    const labels: Record<string, string> = {};
    copyValidStringLabels(inspect.ContainerConfig?.Labels, labels);
    copyValidStringLabels(inspect.Labels, labels);
    copyValidStringLabels(inspect.Config?.Labels, labels);
    return labels;
}

/**
 * Return a shallow copy of `labels` with all sensitive keys removed.
 */
export function filterSensitiveLabels(
    labels?: Record<string, string> | null,
    options?: SanitizeLabelsOptions,
): Record<string, string> {
    if (!labels || typeof labels !== 'object') {
        return {};
    }
    const normalizedExtraKeys = normalizeExtraProtectedKeys(
        options?.extraProtectedKeys,
    );
    const filtered: Record<string, string> = {};
    for (const [key, value] of Object.entries(labels)) {
        if (!isSensitiveLabelNormalized(key, normalizedExtraKeys)) {
            filtered[key] = value;
        }
    }
    return filtered;
}

/**
 * Strip image-inherited sensitive labels from a container's merged label map.
 *
 * When `imageInspected` is false (fail-closed), ALL sensitive labels are stripped
 * and `provenance` is returned as `'unverified'`.
 * When `imageInspected` is true, sensitive labels whose exact key and value also
 * appear in `imageLabels` are stripped; non-sensitive labels and operator-overridden
 * labels are preserved.
 */
export function sanitizeContainerLabels(
    containerLabels: Record<string, string> | undefined | null,
    imageLabels: Record<string, string> | undefined | null,
    imageInspected: boolean,
    options?: SanitizeLabelsOptions & { imageId?: string },
): SanitizeLabelsResult {
    const provenance: LabelProvenanceStatus = imageInspected
        ? 'verified'
        : 'unverified';
    if (!containerLabels || typeof containerLabels !== 'object') {
        return {
            labels: {},
            strippedKeys: [],
            provenance,
            imageId: options?.imageId,
        };
    }

    const normalizedExtraKeys = normalizeExtraProtectedKeys(
        options?.extraProtectedKeys,
    );
    const sanitized: Record<string, string> = {};
    const strippedKeys: string[] = [];

    for (const [key, value] of Object.entries(containerLabels)) {
        if (!isSensitiveLabelNormalized(key, normalizedExtraKeys)) {
            sanitized[key] = value;
            continue;
        }

        if (!imageInspected) {
            strippedKeys.push(key);
            continue;
        }

        const inheritedFromImage =
            Boolean(imageLabels) &&
            Object.prototype.hasOwnProperty.call(imageLabels, key) &&
            imageLabels![key] === value;

        if (inheritedFromImage) {
            strippedKeys.push(key);
        } else {
            sanitized[key] = value;
        }
    }

    return {
        labels: sanitized,
        strippedKeys,
        provenance,
        imageId: options?.imageId,
    };
}

async function inspectImageLabelsOnce(
    dockerApi: Dockerode,
    imageRef: string,
    log?: Pick<Logger, 'warn' | 'debug'>,
): Promise<ImageLabelLookupResult> {
    if (!dockerApi || typeof dockerApi.getImage !== 'function' || !imageRef) {
        return { inspected: false };
    }
    try {
        const image = await dockerApi.getImage(imageRef);
        if (!image || typeof image.inspect !== 'function') {
            return { inspected: false };
        }
        const imageInspect = await image.inspect();
        if (!imageInspect || typeof imageInspect !== 'object') {
            return { inspected: false };
        }
        return {
            inspected: true,
            labels: extractImageLabels(imageInspect),
            imageId: imageInspect.Id || imageRef,
            imageInspect,
        };
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        if (log && typeof log.debug === 'function') {
            log.debug(
                `Failed to inspect image ${imageRef} for label provenance (${message})`,
            );
        }
        return { inspected: false };
    }
}

/**
 * Bounded LRU cache of image labels keyed strictly by immutable SHA-256 image IDs,
 * with in-flight promise coalescing and zero caching of failed inspects.
 */
export class ImageLabelCache {
    private readonly maxSize: number;
    private readonly cache = new Map<string, Record<string, string>>();
    private readonly inFlight = new Map<
        string,
        Promise<ImageLabelLookupResult>
    >();

    constructor(maxSize = 1000) {
        this.maxSize = Math.max(1, maxSize);
    }

    get size(): number {
        return this.cache.size;
    }

    clear(): void {
        this.cache.clear();
        this.inFlight.clear();
    }

    private setCached(imageId: string, labels: Record<string, string>): void {
        const key = imageId.trim().toLowerCase();
        if (!IMMUTABLE_SHA256_REGEX.test(key)) {
            return;
        }
        if (this.cache.has(key)) {
            this.cache.delete(key);
        } else if (this.cache.size >= this.maxSize) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey !== undefined) {
                this.cache.delete(oldestKey);
            }
        }
        this.cache.set(key, labels);
    }

    async getImageLabels(
        dockerApi: Dockerode,
        imageRef: string,
        log?: Pick<Logger, 'warn' | 'debug'>,
    ): Promise<ImageLabelLookupResult> {
        const trimmedRef = imageRef?.trim();
        if (!trimmedRef) {
            return { inspected: false };
        }

        if (!isImmutableSha256Ref(trimmedRef)) {
            const result = await inspectImageLabelsOnce(
                dockerApi,
                trimmedRef,
                log,
            );
            if (
                result.inspected &&
                result.labels &&
                result.imageId &&
                isImmutableSha256Ref(result.imageId)
            ) {
                this.setCached(result.imageId, result.labels);
            }
            return result;
        }

        const cacheKey = trimmedRef.toLowerCase();
        if (this.cache.has(cacheKey)) {
            const cachedLabels = this.cache.get(cacheKey)!;
            // Refresh LRU recency
            this.cache.delete(cacheKey);
            this.cache.set(cacheKey, cachedLabels);
            return {
                inspected: true,
                labels: cachedLabels,
                imageId: cacheKey,
            };
        }

        const existingInFlight = this.inFlight.get(cacheKey);
        if (existingInFlight) {
            return existingInFlight;
        }

        const lookupPromise = inspectImageLabelsOnce(
            dockerApi,
            trimmedRef,
            log,
        ).then((result) => {
            if (result.inspected && result.labels) {
                this.setCached(cacheKey, result.labels);
            }
            return result;
        });

        this.inFlight.set(cacheKey, lookupPromise);
        try {
            return await lookupPromise;
        } finally {
            if (this.inFlight.get(cacheKey) === lookupPromise) {
                this.inFlight.delete(cacheKey);
            }
        }
    }
}

function logSanitizationOutcome(
    result: SanitizeLabelsResult,
    containerName: string | undefined,
    imageRef: string | undefined,
    log?: Pick<Logger, 'warn' | 'debug'>,
): void {
    if (!log || result.strippedKeys.length === 0) {
        return;
    }
    const target = containerName || 'unknown';
    const strippedHookKeys = result.strippedKeys.filter((key) =>
        HOOK_LABEL_PREFIX_REGEX.test(key.trim()),
    );
    if (result.provenance === 'unverified') {
        if (typeof log.warn === 'function') {
            log.warn(
                `Unable to inspect image ${imageRef || 'unknown'} for container ${target}; stripped ${result.strippedKeys.length} sensitive label(s) (fail-closed): ${result.strippedKeys.join(', ')}`,
            );
        }
        return;
    }
    if (strippedHookKeys.length > 0 && typeof log.warn === 'function') {
        log.warn(
            `Stripped image-baked hook label(s) from container ${target}: ${strippedHookKeys.join(', ')}`,
        );
    }
    if (typeof log.debug === 'function') {
        log.debug(
            `Stripped ${result.strippedKeys.length} image-inherited sensitive label(s) from container ${target}: ${result.strippedKeys.join(', ')}`,
        );
    }
}

/**
 * Resolve sanitized labels for a container, skipping image inspection on the fast path
 * when the container carries no sensitive labels, and failing closed if image inspection
 * fails when sensitive labels are present.
 */
export async function resolveSanitizedLabels(
    params: ResolveSanitizedLabelsParams,
): Promise<SanitizeLabelsResult> {
    const {
        dockerApi,
        containerLabels,
        imageRef,
        imageInspect,
        cache,
        extraProtectedKeys,
        log,
        containerName,
    } = params;

    if (!containerLabels || Object.keys(containerLabels).length === 0) {
        return {
            labels: {},
            strippedKeys: [],
            provenance: 'verified',
            imageId:
                imageInspect?.Id ||
                (isImmutableSha256Ref(imageRef) ? imageRef : undefined),
        };
    }

    if (!hasSensitiveLabels(containerLabels, { extraProtectedKeys })) {
        return {
            labels: { ...containerLabels },
            strippedKeys: [],
            provenance: 'verified',
            imageId:
                imageInspect?.Id ||
                (isImmutableSha256Ref(imageRef) ? imageRef : undefined),
        };
    }

    if (imageInspect) {
        const result = sanitizeContainerLabels(
            containerLabels,
            extractImageLabels(imageInspect),
            true,
            {
                extraProtectedKeys,
                imageId: imageInspect.Id || imageRef,
            },
        );
        logSanitizationOutcome(result, containerName, imageRef, log);
        return result;
    }

    let lookup: ImageLabelLookupResult = { inspected: false };
    if (dockerApi && imageRef) {
        lookup = cache
            ? await cache.getImageLabels(dockerApi, imageRef, log)
            : await inspectImageLabelsOnce(dockerApi, imageRef, log);
    }

    const result = sanitizeContainerLabels(
        containerLabels,
        lookup.labels,
        lookup.inspected,
        {
            extraProtectedKeys,
            imageId: lookup.imageId,
        },
    );
    logSanitizationOutcome(result, containerName, imageRef, log);
    return result;
}

function areLabelMapsEqual(
    a?: Record<string, string>,
    b?: Record<string, string>,
): boolean {
    const aKeys = a ? Object.keys(a) : [];
    const bKeys = b ? Object.keys(b) : [];
    if (aKeys.length !== bKeys.length) {
        return false;
    }
    return aKeys.every(
        (key) =>
            Object.prototype.hasOwnProperty.call(b, key) && a![key] === b![key],
    );
}

function buildVerifiedContainer(
    container: Container,
    sanitizedLabels: Record<string, string>,
): Container {
    if (areLabelMapsEqual(container.labels, sanitizedLabels)) {
        return container;
    }
    if (
        container.labels === undefined &&
        Object.keys(sanitizedLabels).length === 0
    ) {
        return { ...container };
    }
    return {
        ...container,
        labels: sanitizedLabels,
    };
}

/**
 * Defense-in-depth live container + immutable image label verification for triggers.
 *
 * Inspects the live container (or reuses an immediately-preceding live inspect) and
 * its immutable image ID, strips any image-inherited sensitive labels, and fails
 * closed (stripping all sensitive labels and marking `provenanceVerified: false`)
 * whenever live container or image inspection cannot be completed.
 */
export async function verifyContainerLabelsLive(
    dockerApi: Dockerode | undefined,
    container: Container,
    options?: VerifyContainerLabelsLiveOptions,
): Promise<LiveVerifiedContainerResult> {
    const extraProtectedKeys = options?.extraProtectedKeys;
    const log = options?.log;

    let containerInspect = options?.existingContainerInspect;
    if (!containerInspect) {
        const containerIdOrName = container.id || container.name;
        if (
            !dockerApi ||
            typeof dockerApi.getContainer !== 'function' ||
            !containerIdOrName
        ) {
            return {
                container: buildVerifiedContainer(
                    container,
                    filterSensitiveLabels(container.labels, {
                        extraProtectedKeys,
                    }),
                ),
                provenanceVerified: false,
                selfContainerId: options?.selfContainerId,
            };
        }
        try {
            const dockerContainer =
                await dockerApi.getContainer(containerIdOrName);
            if (
                !dockerContainer ||
                typeof dockerContainer.inspect !== 'function'
            ) {
                throw new Error('Container handle does not support inspect()');
            }
            containerInspect = await dockerContainer.inspect();
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            if (log && typeof log.warn === 'function') {
                log.warn(
                    `Unable to live-inspect container ${container.name || container.id} for label provenance (${message}); stripping sensitive labels (fail-closed)`,
                );
            }
            return {
                container: buildVerifiedContainer(
                    container,
                    filterSensitiveLabels(container.labels, {
                        extraProtectedKeys,
                    }),
                ),
                provenanceVerified: false,
                selfContainerId: options?.selfContainerId,
            };
        }
    }

    const inspectWithTopLevel =
        containerInspect as ContainerInspectWithTopLevelLabels;
    const liveLabels =
        inspectWithTopLevel.Config?.Labels || inspectWithTopLevel.Labels || {};
    const imageRef =
        getImmutableImageRef(containerInspect) || container.image?.id;

    if (!hasSensitiveLabels(liveLabels, { extraProtectedKeys })) {
        return {
            container: buildVerifiedContainer(container, { ...liveLabels }),
            provenanceVerified: true,
            selfContainerId: options?.selfContainerId,
            containerInspect,
            imageInspect: options?.existingImageInspect,
        };
    }

    let imageInspect = options?.existingImageInspect;
    if (!imageInspect && dockerApi && imageRef) {
        const lookup = await inspectImageLabelsOnce(dockerApi, imageRef, log);
        if (lookup.inspected) {
            imageInspect = lookup.imageInspect;
        }
    }

    const sanitized = sanitizeContainerLabels(
        liveLabels,
        imageInspect ? extractImageLabels(imageInspect) : undefined,
        Boolean(imageInspect),
        {
            extraProtectedKeys,
            imageId: imageInspect?.Id || imageRef,
        },
    );
    logSanitizationOutcome(
        sanitized,
        container.name || container.id,
        imageRef,
        log,
    );

    return {
        container: buildVerifiedContainer(container, sanitized.labels),
        provenanceVerified: sanitized.provenance === 'verified',
        selfContainerId: options?.selfContainerId,
        containerInspect,
        imageInspect,
    };
}
