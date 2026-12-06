import fs from 'fs';
import Dockerode from 'dockerode';
import Joi from 'joi';
import JoiCronExpression from 'joi-cron-expression';
const joi = JoiCronExpression(Joi);
import cron from 'node-cron';
import parse from 'parse-docker-image-name';
import debounce from 'just-debounce';
import {
    parse as parseSemver,
    isGreater as isGreaterSemver,
    transform as transformTag,
    extractTagComponents,
    isPrerelease,
    interpolateTagFilter,
} from '../../../tag';
import * as event from '../../../event';
import {
    wudWatch,
    wudTagInclude,
    wudTagExclude,
    wudTagTransform,
    wudWatchDigest,
    wudLinkTemplate,
    wudLinkChangelog,
    wudLinkUpstream,
    wudLinkDoc,
    wudDisplayName,
    wudDisplayIcon,
    wudTriggerInclude,
    wudTriggerExclude,
    dockerComposeProject,
    wudStack,
    wudWatchDelay,
    wudTagDelay,
} from './label';
import {
    getUpstreamImageRef,
    getValidUpstreamImageRef,
    isUpstreamOciOptIn,
    parseUpstreamImageRef,
} from './upstream';
import * as storeContainer from '../../../store/container';
import { isOneshot } from '../../../runtime/mode';
import {
    validate as validateContainer,
    fullName,
    Container,
    getBaselineTag,
    resolveContainerMetadata,
    hasTransitionedOutOfCooldown,
} from '../../../model/container';
import * as registry from '../../../registry';
import {
    findRegistryProvider,
    resolveRegistry,
    isRegistryRegistered,
} from '../../../registries/registryProvider';
import Registry, {
    resolveCandidateTag,
    resolveUpdateCandidatesByKind,
    isNonContainerArtifactError,
} from '../../../registries/Registry';
import { getWatchContainerGauge } from '../../../prometheus/watcher';
import Watcher, { ReconcileOptions, ContainerReport } from '../../Watcher';
import { resolveCandidateConfig, resolveDigestConfig } from '../../imageConfig';
import { ComponentConfiguration } from '../../../registry/Component';
import { Logger } from 'pino';

export interface DockerEventsRetryState {
    reconnectTimer?: NodeJS.Timeout;
    reconnectAttempts: number;
    isConnecting: boolean;
    isDeregistered: boolean;
    activeStream?: NodeJS.ReadableStream;
}

// Config constants
export const EVENTS_INITIAL_BACKOFF_MS = 1000;
export const EVENTS_MAX_BACKOFF_MS = 60000;
export const EVENTS_BACKOFF_FACTOR = 2;
export const EVENTS_JITTER_MS = 1000;
export const DESTROYED_CONTAINERS_TTL_MS = 10 * 60 * 1000;
export const DESTROYED_CONTAINERS_MAX_SIZE = 1000;
export const MAX_DOCKER_EVENT_BYTES = 1024 * 1024;

interface ContainerTagFilters {
    taginclude?: string;
    tagexclude?: string;
}

export interface DockerWatcherConfiguration extends ComponentConfiguration {
    socket: string;
    host?: string;
    port: number;
    cafile?: string;
    certfile?: string;
    keyfile?: string;
    cron: string;
    jitter: number;
    watchbydefault: boolean;
    watchall: boolean;
    watchdigest?: any;
    watchdigestdefault?: boolean;
    containerdigests?: Record<string, { watchdigest?: boolean }>;
    containertags?: Record<string, ContainerTagFilters>;
    watchevents: boolean;
    watchatstart: boolean;
    delay?: string;
    exclude?: string;
    include?: string;
}

function getContainerTagFilters(
    rules: DockerWatcherConfiguration['containertags'],
    name: string | undefined,
): ContainerTagFilters | undefined {
    return rules && name && Object.hasOwn(rules, name)
        ? rules[name]
        : undefined;
}

function resolveContainerTagFilters(
    configuredFilters: ContainerTagFilters | undefined,
    labels: Record<string, string>,
    includeTags?: string,
    excludeTags?: string,
) {
    if (!configuredFilters) {
        return {
            includeTags: includeTags === '' ? undefined : includeTags,
            excludeTags: excludeTags === '' ? undefined : excludeTags,
        };
    }

    return {
        includeTags:
            (labels[wudTagInclude] ??
                configuredFilters.taginclude ??
                includeTags) ||
            undefined,
        excludeTags:
            (labels[wudTagExclude] ??
                configuredFilters.tagexclude ??
                excludeTags) ||
            undefined,
    };
}

function removeExcludedTagResults(container: Container, log: Logger): boolean {
    const result = container.result;
    if (!result || !container.image) {
        return false;
    }

    const baseline = getBaselineTag(container);
    const candidates = Object.entries(result.candidates ?? {});
    const proposedTags = [
        result.tag,
        ...candidates.map(([, tag]) => tag),
    ].filter((tag): tag is string => Boolean(tag && tag !== baseline));
    if (proposedTags.length === 0 && candidates.length === 0) {
        return false;
    }

    const eligibleTags = new Set(
        getTagCandidates(getLookupContainer(container), proposedTags, log),
    );
    if (
        result.tag &&
        result.tag !== baseline &&
        !eligibleTags.has(result.tag)
    ) {
        // The SQLite store takes the current result from its latest history row.
        // Saving the baseline supersedes a rejected proposal without deleting history.
        container.result = { tag: baseline };
        return true;
    }

    const eligibleCandidates = candidates.filter(([, tag]) =>
        eligibleTags.has(tag),
    );
    if (eligibleCandidates.length !== candidates.length) {
        container.result = {
            ...result,
            candidates: eligibleCandidates.length
                ? Object.fromEntries(eligibleCandidates)
                : undefined,
        };
        return true;
    }
    return false;
}

// The delay before starting the watcher when the app is started
const START_WATCHER_DELAY_MS = 1000;
const STARTUP_TAG_FILTERS_TIMEOUT_MS = 3000;

// Debounce delay used when performing a watch after a docker event has been received
const DEBOUNCED_WATCH_CRON_MS = 10000;

/**
 * Return all supported registries
 */
function getRegistries() {
    return registry.getState().registry;
}

/**
 * Format error message with details for logging and error reporting.
 */
export function formatErrorMessage(e: any): string {
    if (!e) {
        return 'Unknown error';
    }
    if (typeof e === 'string') {
        return e.trim() || 'Unknown error';
    }
    // Dockerode / docker-modem error
    if (
        e.json &&
        typeof e.json.message === 'string' &&
        e.json.message.trim() !== ''
    ) {
        return e.json.message.trim();
    }
    if (e.reason && typeof e.reason === 'string' && e.reason.trim() !== '') {
        return e.statusCode
            ? `(${e.statusCode}) ${e.reason.trim()}`
            : e.reason.trim();
    }
    // Axios / HTTP response errors with registry body
    if (e.response?.data) {
        const data = e.response.data;
        if (typeof data === 'string' && data.trim() !== '') {
            return e.message ? `${e.message}: ${data.trim()}` : data.trim();
        }
        if (typeof data.message === 'string' && data.message.trim() !== '') {
            return e.message
                ? `${e.message}: ${data.message.trim()}`
                : data.message.trim();
        }
        if (Array.isArray(data.errors) && data.errors.length > 0) {
            const errDetails = data.errors
                .map(
                    (err: any) =>
                        err.message || err.code || JSON.stringify(err),
                )
                .filter(Boolean)
                .join(', ');
            if (errDetails) {
                return e.message ? `${e.message}: ${errDetails}` : errDetails;
            }
        }
    }
    // Error object message (avoid generic 'Error' or empty string)
    if (
        typeof e.message === 'string' &&
        e.message.trim() !== '' &&
        e.message.trim() !== 'Error'
    ) {
        return e.message.trim();
    }
    if (e.code && typeof e.code === 'string') {
        return `Error ${e.code}`;
    }
    if (e.name && typeof e.name === 'string' && e.name !== 'Error') {
        return e.name;
    }
    if (typeof e.toString === 'function') {
        const str = e.toString();
        if (
            str &&
            str !== '[object Object]' &&
            str !== 'Error' &&
            str !== 'Error: Error'
        ) {
            return str;
        }
    }
    return 'Unknown error';
}

/**
 * Filter candidate tags (based on tag name).
 */
export function getTagCandidates(
    container: Container,
    tags: string[],
    logContainer: any,
) {
    let filteredTags = (tags || []).filter(
        (tag) => typeof tag === 'string' && tag.trim() !== '',
    );

    // Match include tag regex
    if (container.includeTags) {
        try {
            const includePattern = interpolateTagFilter(
                container.includeTags,
                container,
            );
            const includeTagsRegex = new RegExp(includePattern);
            filteredTags = filteredTags.filter((tag) =>
                includeTagsRegex.test(tag),
            );
        } catch (e: any) {
            if (logContainer && typeof logContainer.warn === 'function') {
                logContainer.warn(
                    `Invalid includeTags regex (${container.includeTags}): ${e.message}`,
                );
            }
        }
    } else {
        // If no includeTags, filter out tags starting with "sha"
        filteredTags = filteredTags.filter((tag) => !tag.startsWith('sha'));
    }

    // Match exclude tag regex
    if (container.excludeTags) {
        try {
            const excludePattern = interpolateTagFilter(
                container.excludeTags,
                container,
            );
            const excludeTagsRegex = new RegExp(excludePattern);
            filteredTags = filteredTags.filter(
                (tag) => !excludeTagsRegex.test(tag),
            );
        } catch (e: any) {
            if (logContainer && typeof logContainer.warn === 'function') {
                logContainer.warn(
                    `Invalid excludeTags regex (${container.excludeTags}): ${e.message}`,
                );
            }
        }
    }

    // Always filter out tags ending with ".sig"
    filteredTags = filteredTags.filter((tag) => !tag.endsWith('.sig'));

    // Semver image -> find higher semver tag
    if (container.image.tag.semver) {
        if (filteredTags.length === 0) {
            logContainer.warn(
                'No tags found after filtering; check your regex filters',
            );
        }

        const currentTag = container.image.tag.value;
        const currentComponents = extractTagComponents(currentTag);

        // If user has not specified custom include regex:
        if (!container.includeTags) {
            // Retain prefix consistency
            if (currentComponents.prefix) {
                filteredTags = filteredTags.filter((tag) =>
                    tag.startsWith(currentComponents.prefix),
                );
            } else {
                // Retain only tags that start with a number (no prefix)
                filteredTags = filteredTags.filter((tag) => /^\d/.test(tag));
            }

            // Exclude pre-releases if current tag is a stable release
            if (!currentComponents.isPrerelease) {
                filteredTags = filteredTags.filter((tag) => !isPrerelease(tag));
            }

            // Default flavor/suffix matching:
            // if current tag has no flavor/distro suffix (e.g. 8, 18), only match candidate tags that also have no suffix (or matching suffix).
            if (!currentComponents.flavor) {
                filteredTags = filteredTags.filter((tag) => {
                    const tagComp = extractTagComponents(tag);
                    return !tagComp.flavor;
                });
            } else {
                filteredTags = filteredTags.filter((tag) => {
                    const tagComp = extractTagComponents(tag);
                    return tagComp.flavor === currentComponents.flavor;
                });
            }

            // Ensure we throw good errors when we've prefix-related issues
            if (filteredTags.length === 0) {
                if (currentComponents.prefix) {
                    logContainer.warn(
                        "No tags found with existing prefix: '" +
                            currentComponents.prefix +
                            "'; check your regex filters",
                    );
                } else {
                    logContainer.warn(
                        'No tags found matching current channel; check your regex filters',
                    );
                }
            }
        }

        // Keep semver only
        filteredTags = filteredTags.filter((tag) => {
            try {
                return (
                    parseSemver(
                        transformTag(container.transformTags, tag, container),
                    ) !== null
                );
            } catch {
                return false;
            }
        });

        // Keep only tags with the same number of numeric segments (when no custom includeTags regex is specified)
        if (!container.includeTags && currentComponents.version) {
            const referenceGroups = currentComponents.version.split('.').length;

            filteredTags = filteredTags.filter((tag) => {
                const tagComp = extractTagComponents(tag);
                if (!tagComp.version) return false;
                const tagGroups = tagComp.version.split('.').length;
                return tagGroups === referenceGroups;
            });
        }

        // Keep only greater semver (strict). A tag that transforms to the
        // same version as the current one (for example a rebuild suffix stripped
        // by the transform formula) is not an upgrade and must be excluded.
        filteredTags = filteredTags.filter((tag) => {
            try {
                const tagTransformed = transformTag(
                    container.transformTags,
                    tag,
                    container,
                );
                const currentTransformed = transformTag(
                    container.transformTags,
                    container.image.tag.value,
                    container,
                );
                return (
                    tagTransformed !== currentTransformed &&
                    isGreaterSemver(tagTransformed, currentTransformed)
                );
            } catch (e: any) {
                if (logContainer && typeof logContainer.debug === 'function') {
                    logContainer.debug(
                        `Error comparing semver tag ${tag}: ${e.message}`,
                    );
                }
                return false;
            }
        });

        // Apply semver sort desc
        filteredTags.sort((t1, t2) => {
            try {
                const greater = isGreaterSemver(
                    transformTag(container.transformTags, t2, container),
                    transformTag(container.transformTags, t1, container),
                );
                return greater ? 1 : -1;
            } catch {
                return 0;
            }
        });
    } else {
        // Non semver tag -> do not propose any other registry tag
        filteredTags = [];
    }
    return filteredTags;
}

/**
 * Get the Docker Registry by name.
 */
export function getRegistry(registryName: string) {
    return resolveRegistry(registryName, getRegistries());
}

/**
 * Check if a registry is supported / registered.
 */
export function hasRegistry(registryName?: string) {
    return isRegistryRegistered(registryName, getRegistries());
}

/**
 * Get old containers to prune.
 */
function getOldContainers(
    newContainers: Container[],
    containersFromTheStore: Container[],
) {
    if (!containersFromTheStore || !newContainers) {
        return [];
    }
    return containersFromTheStore.filter((containerFromStore) => {
        const isContainerStillToWatch = newContainers.find(
            (newContainer) => newContainer.id === containerFromStore.id,
        );
        return isContainerStillToWatch === undefined;
    });
}

/**
 * Prune old containers from the store.
 */
function pruneOldContainers(
    newContainers: Container[],
    containersFromTheStore: Container[],
) {
    const containersToRemove = getOldContainers(
        newContainers,
        containersFromTheStore,
    );
    containersToRemove.forEach((containerToRemove) => {
        storeContainer.deleteContainer(containerToRemove.id);
    });
}

export function getContainerName(container: any) {
    if (!container) {
        return '';
    }
    let containerName = '';
    const names = container.Names;
    if (names && names.length > 0) {
        [containerName] = names;
    } else if (container.Name) {
        containerName = container.Name;
    } else if (container.name) {
        containerName = container.name;
    }
    // Strip ugly forward slash
    containerName = containerName.replace(/\//, '');
    return containerName;
}

/**
 * Get image repo digest.
 */
export function getRepoDigest(containerImage: any): string | undefined {
    if (
        containerImage?.RepoDigests &&
        Array.isArray(containerImage.RepoDigests) &&
        containerImage.RepoDigests.length > 0
    ) {
        for (const fullDigest of containerImage.RepoDigests) {
            if (typeof fullDigest === 'string') {
                if (fullDigest.includes('@')) {
                    const digest = fullDigest.split('@')[1];
                    if (digest) {
                        if (digest.startsWith('sha256:')) {
                            return digest;
                        }
                        if (/^[a-f0-9]{64}$/i.test(digest)) {
                            return `sha256:${digest}`;
                        }
                    }
                } else if (fullDigest.startsWith('sha256:')) {
                    return fullDigest;
                } else if (/^[a-f0-9]{64}$/i.test(fullDigest)) {
                    return `sha256:${fullDigest}`;
                }
            }
        }
    }
    // Podman inspect provides Digest at image top level
    if (containerImage?.Digest && typeof containerImage.Digest === 'string') {
        if (containerImage.Digest.startsWith('sha256:')) {
            return containerImage.Digest;
        }
        if (/^[a-f0-9]{64}$/i.test(containerImage.Digest)) {
            return `sha256:${containerImage.Digest}`;
        }
    }
    return undefined;
}

export const ROLLBACK_ARCHIVE_REGEX = /-wud-old-\d+$/;

/**
 * Docker / Portainer recreate temporary rename regex pattern:
 * e.g., "a1b2c3d4e5f6_my-container" (12 hex chars followed by underscore)
 */
export const DOCKER_RECREATE_TEMP_REGEX = /^[0-9a-f]{12}_/;

/**
 * Return true if container is a rollback archive container.
 */
export function isRollbackArchive(name?: string): boolean {
    return Boolean(name && ROLLBACK_ARCHIVE_REGEX.test(name));
}

/**
 * Return the container view used for registry lookups.
 * When the container declares an upstream image, the image name, registry and
 * baseline tag are swapped for the upstream ones; the returned object is a
 * shallow copy so the container itself (what is displayed and updated) stays
 * untouched. Without an upstream, the container is returned as-is.
 */
export function getLookupContainer(container: Container): Container {
    const upstream = container?.image?.upstream;
    if (!upstream) {
        return container;
    }
    return {
        ...container,
        image: {
            ...container.image,
            name: upstream.name,
            registry: { ...upstream.registry },
            tag: {
                value: upstream.tag,
                semver: container.image.tag.semver,
            },
        },
    };
}

/**
 * Return true if container name matches Docker's recreate temporary name pattern.
 */
export function isDockerRecreateTempName(name?: string): boolean {
    return Boolean(name && DOCKER_RECREATE_TEMP_REGEX.test(name));
}

/**
 * Compare two container label maps for equality.
 */
export function areLabelsEqual(
    a?: Record<string, string>,
    b?: Record<string, string>,
): boolean {
    const aEmpty = !a || Object.keys(a).length === 0;
    const bEmpty = !b || Object.keys(b).length === 0;
    if (aEmpty && bEmpty) {
        return true;
    }
    if (aEmpty !== bEmpty) {
        return false;
    }
    const aKeys = Object.keys(a!);
    const bKeys = Object.keys(b!);
    if (aKeys.length !== bKeys.length) {
        return false;
    }
    return aKeys.every((k) => a![k] === b![k]);
}

/**
 * Helper to match a filter pattern against container name or container labels.
 * If filter starts with 'label:', pattern is tested against label key, key=value, and key:value.
 * Otherwise, pattern is tested against container name.
 */
function matchFilter(
    filter?: string,
    containerName?: string,
    containerLabels: Record<string, string> = {},
    log?: Pick<Logger, 'warn'>,
): boolean {
    if (!filter) {
        return false;
    }
    const isLabelFilter = filter.startsWith('label:');
    const pattern = isLabelFilter ? filter.slice(6) : filter;
    try {
        const regex = new RegExp(pattern);
        if (isLabelFilter) {
            if (!containerLabels || typeof containerLabels !== 'object') {
                return false;
            }
            return Object.entries(containerLabels).some(([key, value]) => {
                return (
                    regex.test(key) ||
                    regex.test(`${key}=${value}`) ||
                    regex.test(`${key}:${value}`)
                );
            });
        }
        return containerName ? regex.test(containerName) : false;
    } catch (e: any) {
        if (log && typeof log.warn === 'function') {
            log.warn(`Invalid regex pattern '${pattern}': ${e.message}`);
        }
        return false;
    }
}

/**
 * Return true if container must be watched.
 * Priority order:
 * 0. If container name matches rollback archive pattern (/-wud-old-\d+$/) or Docker recreate temporary name pattern (/^[0-9a-f]{12}_/), container is NEVER watched (return false).
 * 1. If container label wud.watch is defined and not empty, its value takes precedence (wud.watch.toLowerCase() === 'true').
 * 2. Else, if an exclude filter is configured on the watcher and the container matches it, container is NOT watched (return false).
 * 3. Else, if an include filter is configured on the watcher, container is watched if it matches (return true), otherwise NOT watched (return false).
 * 4. Else, watchByDefault applies.
 * @param wudWatchLabelValue the value of the wud.watch label
 * @param watchByDefault true if containers must be watched by default
 * @param containerName the name of the container
 * @param containerLabels the container labels
 * @param excludeFilter optional pattern to exclude containers by name or label (prefixed with label:)
 * @param includeFilter optional pattern to include containers by name or label (prefixed with label:)
 * @param log optional logger to log invalid regex warnings
 */
export function isContainerToWatch(
    wudWatchLabelValue?: string,
    watchByDefault = true,
    containerName?: string,
    containerLabels: Record<string, string> = {},
    excludeFilter?: string,
    includeFilter?: string,
    log?: Pick<Logger, 'warn'>,
) {
    if (
        containerName &&
        (ROLLBACK_ARCHIVE_REGEX.test(containerName) ||
            isDockerRecreateTempName(containerName))
    ) {
        return false;
    }
    if (wudWatchLabelValue !== undefined && wudWatchLabelValue !== '') {
        return wudWatchLabelValue.toLowerCase() === 'true';
    }
    if (
        excludeFilter &&
        matchFilter(excludeFilter, containerName, containerLabels, log)
    ) {
        return false;
    }
    if (includeFilter !== undefined && includeFilter !== '') {
        return matchFilter(includeFilter, containerName, containerLabels, log);
    }
    return watchByDefault;
}

export const isContainerIncluded = isContainerToWatch;

export type StoreReconcileReason = 'startup' | 'reconnect';

/**
 * Docker Watcher Component.
 */
export class Docker extends Watcher {
    public configuration: DockerWatcherConfiguration =
        {} as DockerWatcherConfiguration;
    public dockerApi: Dockerode;
    public watchCron: any;
    public watchCronTimeout: any;
    public watchCronDebounced: any;
    public listenDockerEventsTimeout: any;
    public dockerEventsStream: any;
    public eventsReconnectTimer?: NodeJS.Timeout;
    public eventsReconnectAttempts = 0;
    public hasConnectedEvents = false;
    public isConnectingEvents = false;
    public isDeregistered = false;
    private isWatching = false;
    private storeReconcilePromise?: Promise<void>;
    private pendingStoreReconcileReason?: StoreReconcileReason;
    private readonly pendingTagRenames = new Map<string, Promise<void>>();
    private tagRenameRevision = 0;

    private usesCentralTagFilters(container: Container): boolean {
        return Boolean(
            getContainerTagFilters(
                this.configuration.containertags,
                container.name,
            ) ||
            (container.labels &&
                (container.includeTags !==
                    (container.labels[wudTagInclude] || undefined) ||
                    container.excludeTags !==
                        (container.labels[wudTagExclude] || undefined))),
        );
    }

    private refreshStoredTagFilters(
        container: Container,
        name: string,
        labels: Record<string, string>,
        recheckResult = true,
    ): boolean {
        const { includeTags, excludeTags } = resolveContainerTagFilters(
            getContainerTagFilters(this.configuration.containertags, name),
            labels,
            labels[wudTagInclude] || undefined,
            labels[wudTagExclude] || undefined,
        );
        const filtersChanged =
            includeTags !== container.includeTags ||
            excludeTags !== container.excludeTags;
        container.includeTags = includeTags;
        container.excludeTags = excludeTags;
        const labelsRecorded = recheckResult && !container.labels;
        if (labelsRecorded) {
            container.labels = labels;
        }
        const resultChanged =
            recheckResult && removeExcludedTagResults(container, this.log);
        return filtersChanged || labelsRecorded || resultChanged;
    }

    private getLatestTagPolicyContainer(
        container: Container,
    ): Container | undefined {
        if (
            isOneshot() ||
            (!this.configuration.containertags &&
                !this.usesCentralTagFilters(container))
        ) {
            return undefined;
        }
        return storeContainer.getContainer(container.id);
    }

    private hasTagPolicyChanged(
        container: Container,
        latest: Container | undefined,
    ): boolean {
        return (
            this.pendingTagRenames.has(container.id) ||
            Boolean(
                latest &&
                (this.usesCentralTagFilters(container) ||
                    this.usesCentralTagFilters(latest)) &&
                (latest.name !== container.name ||
                    latest.includeTags !== container.includeTags ||
                    latest.excludeTags !== container.excludeTags),
            )
        );
    }

    private async refreshStartupTagFilters(
        tracked: Container[],
    ): Promise<Dockerode.ContainerInfo[] | undefined> {
        let activeContainers: Dockerode.ContainerInfo[] | undefined;
        try {
            activeContainers = await this.dockerApi.listContainers({
                all: Boolean(this.configuration.watchall),
                abortSignal: AbortSignal.timeout(
                    STARTUP_TAG_FILTERS_TIMEOUT_MS,
                ),
            });
        } catch (error) {
            this.log.warn(
                `Unable to read Docker metadata for startup tag filters: ${formatErrorMessage(error)}`,
            );
        }
        this.applyStoredTagFilters(tracked, activeContainers);
        return activeContainers;
    }

    private applyStoredTagFilters(
        tracked: Container[],
        activeContainers?: Dockerode.ContainerInfo[],
    ): void {
        const activeById = new Map(
            (activeContainers ?? []).map((container) => [
                container.Id,
                container,
            ]),
        );
        for (const container of tracked) {
            if (this.pendingTagRenames.has(container.id)) {
                continue;
            }
            const active = activeById.get(container.id);
            const currentName = getContainerName(active);
            const name =
                currentName && !isDockerRecreateTempName(currentName)
                    ? currentName
                    : container.name;
            if (
                !this.usesCentralTagFilters(container) &&
                !getContainerTagFilters(this.configuration.containertags, name)
            ) {
                continue;
            }
            const labels = active?.Labels ?? container.labels ?? {};
            const labelsChanged = !areLabelsEqual(container.labels, labels);
            if (labelsChanged) {
                container.labels = labels;
                resolveContainerMetadata(container);
            }
            const renamed = name !== container.name;
            if (renamed) {
                this.tagRenameRevision += 1;
                container.name = name;
                container.displayName = labels[wudDisplayName] || name;
            }
            if (
                this.refreshStoredTagFilters(container, name, labels) ||
                renamed ||
                labelsChanged
            ) {
                storeContainer.updateContainer(container);
            }
        }
    }

    getConfigurationSchema() {
        const containerNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
        const containerDigestsSchema = this.joi
            .object()
            .pattern(
                containerNamePattern,
                this.joi.object({ watchdigest: this.joi.boolean().strict() }),
            )
            .strict();
        const tagFilterSchema = this.joi
            .string()
            .allow('')
            .custom((value, helpers) => {
                try {
                    new RegExp(value);
                    return value;
                } catch {
                    return helpers.error('any.invalid');
                }
            });
        const containerTagsSchema = this.joi.object().pattern(
            containerNamePattern,
            this.joi.object({
                taginclude: tagFilterSchema,
                tagexclude: tagFilterSchema,
            }),
        );
        return joi.object().keys({
            socket: this.joi.string().default('/var/run/docker.sock'),
            host: this.joi.string(),
            port: this.joi.number().port().default(2375),
            cafile: this.joi.string(),
            certfile: this.joi.string(),
            keyfile: this.joi.string(),
            cron: joi.string().cron().default('0 * * * *'),
            jitter: this.joi.number().integer().min(0).default(60000),
            watchbydefault: this.joi.boolean().default(true),
            watchall: this.joi.boolean().default(false),
            watchdigest: this.joi.any(),
            watchdigestdefault: this.joi.boolean().optional(),
            containerdigests: this.joi.alternatives().try(
                containerDigestsSchema,
                this.joi.string().custom((value, helpers) => {
                    try {
                        const parsed = JSON.parse(value);
                        const validated = containerDigestsSchema.validate(
                            parsed,
                            {
                                convert: false,
                            },
                        );
                        if (validated.error) {
                            return helpers.error('any.invalid');
                        }
                        return validated.value;
                    } catch {
                        return helpers.error('any.invalid');
                    }
                }),
            ),
            containertags: this.joi.any().custom((value, helpers) => {
                try {
                    const rules =
                        typeof value === 'string' ? JSON.parse(value) : value;
                    // Joi drops __proto__ during object validation.
                    if (
                        Object.hasOwn(rules, '__proto__') ||
                        Object.values(rules).some(
                            (rule) =>
                                typeof rule === 'object' &&
                                rule !== null &&
                                Object.hasOwn(rule, '__proto__'),
                        )
                    ) {
                        return helpers.error('any.invalid');
                    }
                    const validated = containerTagsSchema.validate(rules, {
                        convert: false,
                    });
                    return validated.error
                        ? helpers.error('any.invalid')
                        : validated.value;
                } catch {
                    return helpers.error('any.invalid');
                }
            }),
            watchevents: this.joi.boolean().default(true),
            watchatstart: this.joi.boolean().default(true),
            delay: this.joi.string().optional(),
            exclude: this.joi.string().optional(),
            include: this.joi.string().optional(),
        });
    }

    /**
     * Init the Watcher.
     */
    async init() {
        this.initWatcher();
        if (this.configuration.watchdigest !== undefined) {
            this.log.warn(
                "WUD_WATCHER_{watcher_name}_WATCHDIGEST environment variable is deprecated and won't be supported in upcoming versions",
            );
        }

        // One-shot mode: run a single scan, never schedule background tasks
        if (isOneshot()) {
            this.log.info(
                'One-shot mode: cron, watch at start and docker events are disabled',
            );
            return;
        }

        const storedContainers = storeContainer.getContainers();
        // Make saved proposals safe before registry registration exposes them to the API.
        const trackedContainers = storedContainers.filter(
            (container) => container.watcher === this.name,
        );
        const startupContainers =
            trackedContainers.length > 0 &&
            (Object.keys(this.configuration.containertags ?? {}).length > 0 ||
                trackedContainers.some((container) =>
                    this.usesCentralTagFilters(container),
                ))
                ? await this.refreshStartupTagFilters(trackedContainers)
                : undefined;

        this.log.info(`Cron scheduled (${this.configuration.cron})`);
        this.watchCron = cron.schedule(
            this.configuration.cron,
            () => this.watchFromCron(),
            { maxRandomDelay: this.configuration.jitter },
        );

        // Only watch at start if the feature is enabled AND the state store is empty
        this.configuration.watchatstart =
            this.configuration.watchatstart && storedContainers.length === 0;

        // watch at startup if enabled (after all components have been registered)
        if (this.configuration.watchatstart) {
            this.watchCronTimeout = setTimeout(
                this.watchFromCron.bind(this),
                START_WATCHER_DELAY_MS,
            );
        }

        // Startup reconciliation: prune dead containers from store that no longer exist in Docker listContainers()
        this.reconcileStoreContainers('startup', startupContainers).catch(
            (e) => {
                this.log.warn(
                    `Error during startup reconciliation: ${formatErrorMessage(e)}`,
                );
            },
        );

        // listen to docker events
        if (this.configuration.watchevents) {
            this.watchCronDebounced = debounce(
                this.watchFromCron.bind(this),
                DEBOUNCED_WATCH_CRON_MS,
            );
            this.listenDockerEventsTimeout = setTimeout(
                this.listenDockerEvents.bind(this),
                START_WATCHER_DELAY_MS,
            );
        }
    }

    initWatcher() {
        const options: Dockerode.DockerOptions = {};
        if (this.configuration.host) {
            options.host = this.configuration.host;
            options.port = this.configuration.port;
            if (this.configuration.cafile) {
                options.ca = fs.readFileSync(this.configuration.cafile);
            }
            if (this.configuration.certfile) {
                options.cert = fs.readFileSync(this.configuration.certfile);
            }
            if (this.configuration.keyfile) {
                options.key = fs.readFileSync(this.configuration.keyfile);
            }
        } else {
            options.socketPath = this.configuration.socket;
        }
        this.dockerApi = new Dockerode(options);
    }

    /**
     * Return the configuration with only the connection settings in use:
     * host, port and TLS files when a host is set, otherwise the socket.
     */
    maskConfiguration(
        configuration?: ComponentConfiguration,
    ): ComponentConfiguration {
        const conf = { ...(configuration || this.configuration) };
        if (conf.host) {
            delete conf.socket;
        } else {
            delete conf.port;
            delete conf.cafile;
            delete conf.certfile;
            delete conf.keyfile;
        }
        return conf;
    }

    /**
     * Deregister the component.
     */
    async deregisterComponent() {
        this.isDeregistered = true;
        if (this.watchCron) {
            this.watchCron.stop();
            delete this.watchCron;
        }
        if (this.watchCronTimeout) {
            clearTimeout(this.watchCronTimeout);
        }
        if (this.listenDockerEventsTimeout) {
            clearTimeout(this.listenDockerEventsTimeout);
            delete this.watchCronDebounced;
        }
        if (this.eventsReconnectTimer) {
            clearTimeout(this.eventsReconnectTimer);
            this.eventsReconnectTimer = undefined;
        }
        if (this.dockerEventsStream) {
            try {
                this.dockerEventsStream.removeAllListeners();
                if (typeof this.dockerEventsStream.destroy === 'function') {
                    this.dockerEventsStream.destroy();
                }
            } catch {
                // ignore
            }
            this.dockerEventsStream = undefined;
        }
    }

    /**
     * Listen and react to docker events.
     */
    async listenDockerEvents() {
        if (!this.log || typeof this.log.info !== 'function') {
            return;
        }
        if (this.isDeregistered) {
            return;
        }

        // Clear any pending reconnect timer
        if (this.eventsReconnectTimer) {
            clearTimeout(this.eventsReconnectTimer);
            this.eventsReconnectTimer = undefined;
        }

        // Clean up previous stream if still present
        if (this.dockerEventsStream) {
            try {
                this.dockerEventsStream.removeAllListeners();
                if (typeof this.dockerEventsStream.destroy === 'function') {
                    this.dockerEventsStream.destroy();
                }
            } catch {
                // ignore
            }
            this.dockerEventsStream = undefined;
        }

        this.isConnectingEvents = true;
        this.log.info('Listening to docker events');
        const options: Dockerode.GetEventsOptions = {
            filters: {
                type: ['container'],
                event: [
                    'create',
                    'destroy',
                    'start',
                    'stop',
                    'pause',
                    'unpause',
                    'die',
                    'update',
                    'rename',
                ],
            },
        };

        try {
            this.dockerApi.getEvents(options, (err, stream) => {
                this.isConnectingEvents = false;
                if (this.isDeregistered) {
                    if (
                        stream &&
                        typeof (stream as any).destroy === 'function'
                    ) {
                        (stream as any).destroy();
                    }
                    return;
                }
                if (err) {
                    if (this.log && typeof this.log.warn === 'function') {
                        this.log.warn(
                            `Unable to listen to Docker events [${err.message}]`,
                        );
                        this.log.debug(err);
                    }
                    this.scheduleEventsReconnect();
                    return;
                }

                if (!stream) {
                    this.scheduleEventsReconnect();
                    return;
                }

                // Successful connection: reconcile if recovering from a prior stream or failed attempt
                const shouldReconcile =
                    this.hasConnectedEvents || this.eventsReconnectAttempts > 0;
                this.hasConnectedEvents = true;
                this.eventsReconnectAttempts = 0;
                this.dockerEventsStream = stream;

                // Docker sends newline-delimited JSON events. A single stream
                // chunk can contain multiple events or only part of one.
                const LF = 0x0a;
                const CR = 0x0d;
                const CR_BUFFER = Buffer.from([CR]);
                let pendingEvent = Buffer.alloc(0);
                let pendingCarriageReturn = false;
                let droppingOversizedEvent = false;
                const appendEventBytes = (bytes: Buffer) => {
                    if (!bytes.length || droppingOversizedEvent) {
                        return;
                    }
                    if (
                        pendingEvent.length + bytes.length >
                        MAX_DOCKER_EVENT_BYTES
                    ) {
                        this.log.warn('Discarding oversized Docker event');
                        pendingEvent = Buffer.alloc(0);
                        droppingOversizedEvent = true;
                        return;
                    }
                    pendingEvent = Buffer.concat([pendingEvent, bytes]);
                };
                const collectChunks = (chunk: Buffer) => {
                    let cursor = 0;
                    while (cursor < chunk.length) {
                        const newline = chunk.indexOf(LF, cursor);
                        const end = newline === -1 ? chunk.length : newline;

                        if (!droppingOversizedEvent) {
                            if (pendingCarriageReturn) {
                                pendingCarriageReturn = false;
                                if (end > cursor) {
                                    appendEventBytes(CR_BUFFER);
                                }
                            }

                            if (!droppingOversizedEvent) {
                                let fragmentEnd = end;
                                if (
                                    fragmentEnd > cursor &&
                                    chunk[fragmentEnd - 1] === CR
                                ) {
                                    fragmentEnd -= 1;
                                    if (newline === -1) {
                                        pendingCarriageReturn = true;
                                    }
                                }
                                appendEventBytes(
                                    chunk.subarray(cursor, fragmentEnd),
                                );
                            }
                        }

                        if (newline === -1) {
                            break;
                        }
                        if (!droppingOversizedEvent && pendingEvent.length) {
                            void this.onDockerEvent(pendingEvent);
                        }
                        pendingEvent = Buffer.alloc(0);
                        pendingCarriageReturn = false;
                        droppingOversizedEvent = false;
                        cursor = newline + 1;
                    }
                };

                stream.on('data', collectChunks);

                const onTerminated = (reason: string, streamErr?: any) => {
                    this.handleEventsStreamTerminated(reason, streamErr);
                };

                stream.once('error', (streamErr) =>
                    onTerminated('error', streamErr),
                );
                stream.once('end', () => onTerminated('end'));
                stream.once('close', () => onTerminated('close'));

                // Docker does not replay events missed while the stream was down
                // (e.g. while a Docker socket proxy was recreated). Reconcile the store
                // after a reconnect; init() already reconciles at startup.
                if (shouldReconcile) {
                    this.reconcileStoreContainers('reconnect').catch((e) => {
                        this.log.warn(
                            `Error during reconnect reconciliation: ${formatErrorMessage(e)}`,
                        );
                    });
                }
            });
        } catch (e: any) {
            this.isConnectingEvents = false;
            if (this.log && typeof this.log.warn === 'function') {
                this.log.warn(
                    `Failed to initiate Docker events stream [${e.message}]`,
                );
            }
            this.scheduleEventsReconnect();
        }
    }

    /**
     * Handle Docker events stream termination and trigger reconnection backoff.
     */
    handleEventsStreamTerminated(reason: string, err?: any) {
        if (this.isDeregistered) {
            return;
        }
        if (this.log && typeof this.log.warn === 'function') {
            const detail = err ? ` [${err.message || err}]` : '';
            this.log.warn(
                `Docker events stream terminated (${reason})${detail}`,
            );
            if (err && typeof this.log.debug === 'function') {
                this.log.debug(err);
            }
        }
        if (this.dockerEventsStream) {
            try {
                this.dockerEventsStream.removeAllListeners();
                if (typeof this.dockerEventsStream.destroy === 'function') {
                    this.dockerEventsStream.destroy();
                }
            } catch {
                // ignore
            }
            this.dockerEventsStream = undefined;
        }
        this.scheduleEventsReconnect();
    }

    /**
     * Schedule a reconnection attempt for Docker events stream using exponential backoff and jitter.
     */
    scheduleEventsReconnect() {
        if (this.isDeregistered) {
            return;
        }
        if (this.eventsReconnectTimer) {
            return;
        }
        const delay =
            Math.min(
                EVENTS_INITIAL_BACKOFF_MS *
                    Math.pow(
                        EVENTS_BACKOFF_FACTOR,
                        this.eventsReconnectAttempts,
                    ),
                EVENTS_MAX_BACKOFF_MS,
            ) +
            Math.random() * EVENTS_JITTER_MS;

        this.eventsReconnectAttempts++;
        if (this.log && typeof this.log.info === 'function') {
            this.log.info(
                `Scheduling Docker events reconnect attempt ${this.eventsReconnectAttempts} in ${Math.round(delay)}ms`,
            );
        }
        this.eventsReconnectTimer = setTimeout(() => {
            this.eventsReconnectTimer = undefined;
            this.listenDockerEvents();
        }, delay);
    }

    protected readonly destroyedContainers = new Map<string, number>();

    /**
     * Record a container as destroyed with timestamp, evicting expired entries and capping size.
     */
    protected recordDestroyedContainer(
        containerId: string,
        now = Date.now(),
    ): void {
        this.pruneExpiredDestroyedContainers(now);
        while (this.destroyedContainers.size >= DESTROYED_CONTAINERS_MAX_SIZE) {
            const oldestKey = this.destroyedContainers.keys().next().value;
            if (oldestKey) {
                this.destroyedContainers.delete(oldestKey);
            } else {
                break;
            }
        }
        this.destroyedContainers.set(containerId, now);
    }

    /**
     * Check if a container is recorded as destroyed and not expired.
     */
    protected isContainerDestroyed(
        containerId: string,
        now = Date.now(),
    ): boolean {
        const destroyedAt = this.destroyedContainers.get(containerId);
        if (destroyedAt === undefined) {
            return false;
        }
        if (now - destroyedAt > DESTROYED_CONTAINERS_TTL_MS) {
            this.destroyedContainers.delete(containerId);
            return false;
        }
        return true;
    }

    /**
     * Prune expired entries from destroyedContainers.
     */
    protected pruneExpiredDestroyedContainers(now = Date.now()): void {
        for (const [id, timestamp] of this.destroyedContainers.entries()) {
            if (now - timestamp > DESTROYED_CONTAINERS_TTL_MS) {
                this.destroyedContainers.delete(id);
            }
        }
    }

    /**
     * Enqueue a task for a specific container to guarantee serialized execution.
     */
    protected async enqueueContainerTask<T>(
        containerId: string,
        task: () => Promise<T>,
    ): Promise<T> {
        const previous =
            this.containerChecks.get(containerId) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(task);
        this.containerChecks.set(containerId, next);
        try {
            return await next;
        } finally {
            if (this.containerChecks.get(containerId) === next) {
                this.containerChecks.delete(containerId);
            }
        }
    }

    /**
     * Reconcile store containers against Docker: prune dead containers from store that no longer
     * exist in Docker, and reconcile active containers missing from store (e.g. created while
     * WUD was stopped or while the Docker event stream was disconnected).
     * Concurrent calls are serialized and coalesced so no state change is missed.
     */
    async reconcileStoreContainers(
        reason: StoreReconcileReason = 'startup',
        startupContainers?: Dockerode.ContainerInfo[],
    ): Promise<void> {
        if (isOneshot() || this.isDeregistered) {
            return;
        }
        if (this.storeReconcilePromise) {
            this.pendingStoreReconcileReason = reason;
            return this.storeReconcilePromise;
        }
        const run = async () => {
            try {
                let currentReason: StoreReconcileReason | undefined = reason;
                let activeContainers = startupContainers;
                while (currentReason && !this.isDeregistered && !isOneshot()) {
                    await this.executeStoreReconciliation(
                        currentReason,
                        activeContainers,
                    );
                    activeContainers = undefined;
                    currentReason = this.pendingStoreReconcileReason;
                    this.pendingStoreReconcileReason = undefined;
                }
            } finally {
                this.storeReconcilePromise = undefined;
                this.pendingStoreReconcileReason = undefined;
            }
        };
        this.storeReconcilePromise = run();
        return this.storeReconcilePromise;
    }

    /**
     * Perform a single store reconciliation pass against Docker listContainers().
     */
    private async executeStoreReconciliation(
        reason: StoreReconcileReason,
        startupContainers?: Dockerode.ContainerInfo[],
    ): Promise<void> {
        try {
            const containersInStore =
                storeContainer.getContainers({
                    watcher: this.name,
                }) || [];
            const listRevision = this.tagRenameRevision;
            const activeContainers =
                startupContainers ??
                (await this.dockerApi.listContainers({
                    all: Boolean(this.configuration.watchall),
                }));
            if (
                this.isDeregistered ||
                listRevision !== this.tagRenameRevision
            ) {
                return;
            }
            if (!startupContainers) {
                this.applyStoredTagFilters(containersInStore, activeContainers);
            }
            const activeIds = new Set(
                (activeContainers || []).map(
                    (c: Dockerode.ContainerInfo & { id?: string }) =>
                        c.Id || c.id,
                ),
            );
            const storeIds = new Set(containersInStore.map((c) => c.id));

            // Prune dead containers from store that no longer exist in Docker
            const toPrune = containersInStore.filter(
                (c) => !activeIds.has(c.id),
            );
            for (const container of toPrune) {
                if (this.isDeregistered) {
                    return;
                }
                this.log.info(
                    `Pruning dead container ${container.name} (${container.id}) from store during ${reason} reconciliation`,
                );
                await this.pruneContainerFromStore(container.id);
            }

            // Index active containers missing from store (e.g. created while WUD was stopped or disconnected)
            const toAddIds = (activeContainers || [])
                .map(
                    (c: Dockerode.ContainerInfo & { id?: string }) =>
                        c.Id || c.id,
                )
                .filter(
                    (id): id is string =>
                        typeof id === 'string' &&
                        id.length > 0 &&
                        !storeIds.has(id),
                );
            for (const containerId of toAddIds) {
                if (this.isDeregistered) {
                    return;
                }
                this.log.info(
                    `Reconciling active container ${containerId} missing from store during ${reason} reconciliation`,
                );
                await this.reconcileContainer(containerId);
            }
        } catch (e: unknown) {
            this.log.warn(
                `Failed ${reason} reconciliation of store containers: ${formatErrorMessage(e)}`,
            );
        }
    }

    /**
     * Remove a deleted or superseded container from the state store and emit removal events.
     */
    async pruneContainerFromStore(containerId: string): Promise<void> {
        const found = storeContainer.getContainer(containerId);
        if (found) {
            storeContainer.deleteContainer(containerId);
        }
    }

    /**
     * Reconcile a single container by ID without triggering a full engine sweep.
     * @param containerId The current/new container ID
     * @param options Reconcile options including superseded oldContainerId
     */
    async reconcileContainer(
        containerId: string,
        options?: ReconcileOptions,
    ): Promise<ContainerReport | undefined> {
        return this.enqueueContainerTask(containerId, () =>
            this.runReconcileContainer(containerId, options),
        );
    }

    protected async runReconcileContainer(
        containerId: string,
        options?: ReconcileOptions,
    ): Promise<ContainerReport | undefined> {
        if (this.isContainerDestroyed(containerId)) {
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        if (options?.oldContainerId && options.oldContainerId !== containerId) {
            await this.pruneContainerFromStore(options.oldContainerId);
        }

        const storedBeforeInspect = this.configuration.containertags
            ? storeContainer.getContainer(containerId)
            : undefined;
        const hasNewerTagPolicy = () =>
            this.pendingTagRenames.has(containerId) ||
            (storedBeforeInspect &&
                this.hasTagPolicyChanged(
                    storedBeforeInspect,
                    this.getLatestTagPolicyContainer(storedBeforeInspect),
                ));
        let containerInspect: Dockerode.ContainerInspectInfo;
        try {
            containerInspect = await this.dockerApi
                .getContainer(containerId)
                .inspect();
        } catch (e: any) {
            this.log.debug(
                `Unable to inspect container id=[${containerId}] during reconcile: ${e.message}`,
            );
            if (!hasNewerTagPolicy()) {
                await this.pruneContainerFromStore(containerId);
            }
            return undefined;
        }

        if (this.isContainerDestroyed(containerId)) {
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }
        if (hasNewerTagPolicy()) {
            return undefined;
        }

        const containerLabels =
            containerInspect.Config?.Labels ||
            (containerInspect as any).Labels ||
            {};
        const containerName = getContainerName(containerInspect);

        if (
            containerName &&
            (ROLLBACK_ARCHIVE_REGEX.test(containerName) ||
                isDockerRecreateTempName(containerName) ||
                containerName === 'wud-self-update')
        ) {
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        const toWatch = isContainerToWatch(
            containerLabels[wudWatch] || containerLabels['wud.watch'],
            this.configuration.watchbydefault,
            containerName,
            containerLabels,
            this.configuration.exclude,
            this.configuration.include,
            this.log,
        );

        if (!toWatch) {
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        // Prune any superseded container from store that previously had the same name on this watcher
        if (containerName) {
            const containersInStore =
                storeContainer.getContainers({
                    watcher: this.name,
                }) || [];
            for (const existing of containersInStore) {
                if (
                    existing.name === containerName &&
                    existing.id !== containerId
                ) {
                    this.log.info(
                        `Pruning superseded container ${existing.name} (${existing.id}) replaced by ${containerId}`,
                    );
                    await this.pruneContainerFromStore(existing.id);
                }
            }
        }

        let containerWithImage: Container | undefined;
        try {
            const imageDetail = await this.addImageDetailsToContainer(
                containerInspect,
                containerLabels[wudTagInclude],
                containerLabels[wudTagExclude],
                containerLabels[wudTagTransform],
                containerLabels[wudLinkTemplate],
                containerLabels[wudDisplayName],
                containerLabels[wudDisplayIcon],
                containerLabels[wudTriggerInclude],
                containerLabels[wudTriggerExclude],
                { forceRefresh: options?.forceRefresh ?? true },
            );
            containerWithImage = imageDetail || undefined;
        } catch (e: any) {
            const errorDetail = formatErrorMessage(e);
            this.log.warn(
                `Failed to fetch image detail for container ${containerName} (${containerId}) during reconcile: ${errorDetail}`,
            );
            return undefined;
        }

        if (!containerWithImage) {
            return undefined;
        }

        if (this.isContainerDestroyed(containerId)) {
            this.log.info(
                `Container ${containerId} was destroyed while reconcile was in flight, pruning from store`,
            );
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        const containerReport = await this.checkContainer(
            containerWithImage,
            true,
        );

        if (this.isContainerDestroyed(containerId)) {
            this.log.info(
                `Container ${containerId} was destroyed while checkContainer was in flight, pruning from store`,
            );
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        const containerGauge = getWatchContainerGauge();
        if (containerGauge) {
            const storeCount = storeContainer.getContainers({
                watcher: this.name,
            }).length;
            containerGauge.set(
                {
                    type: this.type,
                    name: this.name,
                },
                storeCount,
            );
        }

        return containerReport;
    }

    /**
     * Process a docker event.
     */
    async onDockerEvent(dockerEventChunk: any) {
        let dockerEvent;
        try {
            dockerEvent = JSON.parse(dockerEventChunk.toString());
        } catch (e) {
            this.log.warn(
                `Unable to parse Docker event (${e.message}): ${dockerEventChunk.toString()}`,
            );
            return;
        }
        const action = dockerEvent.Action;
        const containerId = dockerEvent.Actor?.ID || dockerEvent.id;
        const eventName = dockerEvent.Actor?.Attributes?.name
            ? dockerEvent.Actor.Attributes.name.replace(/\//, '')
            : undefined;

        // Targeted single-container reactions: destroy must always prune, even if container had a temp recreate name
        if (action === 'destroy') {
            this.recordDestroyedContainer(containerId);
            await this.pruneContainerFromStore(containerId);
            return;
        }

        // Rollback archive containers, recreate temporary containers, and self-update helper should never be processed or indexed
        if (
            eventName &&
            (ROLLBACK_ARCHIVE_REGEX.test(eventName) ||
                isDockerRecreateTempName(eventName) ||
                eventName === 'wud-self-update')
        ) {
            return;
        }

        const eventLabels = dockerEvent.Actor?.Attributes || {};
        const wudWatchAttr = eventLabels[wudWatch] || eventLabels['wud.watch'];
        if (
            wudWatchAttr !== undefined &&
            wudWatchAttr.toLowerCase() === 'false'
        ) {
            return;
        }

        if (action === 'start') {
            this.destroyedContainers.delete(containerId);
            await this.reconcileContainer(containerId);
        } else {
            const storedBeforeRename =
                action === 'rename' && eventName
                    ? storeContainer.getContainer(containerId)
                    : undefined;
            const renameAffectsTagFilters = Boolean(
                storedBeforeRename &&
                eventName &&
                (this.usesCentralTagFilters(storedBeforeRename) ||
                    getContainerTagFilters(
                        this.configuration.containertags,
                        eventName,
                    )),
            );
            if (renameAffectsTagFilters && storedBeforeRename && eventName) {
                this.tagRenameRevision += 1;
                // This policy can take effect while a registry request is queued.
                // Remove excluded proposals from the store before waiting for that request.
                const proposed = { ...storedBeforeRename };
                this.refreshStoredTagFilters(
                    proposed,
                    eventName,
                    proposed.labels ?? {},
                );
                if (proposed.result !== storedBeforeRename.result) {
                    storedBeforeRename.result = proposed.result;
                    storeContainer.updateContainer(storedBeforeRename);
                }
            }
            const task = this.enqueueContainerTask(containerId, async () => {
                if (this.isContainerDestroyed(containerId)) {
                    return;
                }
                // Update container state in db if so
                try {
                    const container =
                        await this.dockerApi.getContainer(containerId);
                    const containerInspect = await container.inspect();
                    const pendingRename =
                        this.pendingTagRenames.get(containerId);
                    if (pendingRename && pendingRename !== task) {
                        return;
                    }
                    const newStatus = containerInspect.State?.Status;
                    const newName =
                        getContainerName(containerInspect) ||
                        (dockerEvent.Actor?.Attributes?.name
                            ? dockerEvent.Actor.Attributes.name.replace(
                                  /\//,
                                  '',
                              )
                            : undefined);

                    if (
                        newName &&
                        (ROLLBACK_ARCHIVE_REGEX.test(newName) ||
                            isDockerRecreateTempName(newName))
                    ) {
                        return;
                    }
                    const containerFound =
                        storeContainer.getContainer(containerId);
                    if (containerFound) {
                        // Child logger for the container to process
                        const logContainer = this.log.child({
                            container: fullName(containerFound),
                        });
                        const oldStatus = containerFound.status;
                        const oldName = containerFound.name;
                        const oldDisplayName = containerFound.displayName;
                        const hadCentralTagFilters =
                            this.usesCentralTagFilters(containerFound);
                        let isUpdated = false;

                        if (newStatus && oldStatus !== newStatus) {
                            containerFound.status = newStatus;
                            logContainer.info(
                                `Status changed from ${oldStatus} to ${newStatus}`,
                            );
                            isUpdated = true;
                        }

                        const inspectLabels =
                            containerInspect.Config?.Labels ||
                            (containerInspect as any).Labels;
                        const explicitDisplayName =
                            inspectLabels?.[wudDisplayName] ||
                            (inspectLabels === undefined
                                ? containerFound.labels?.[wudDisplayName]
                                : undefined);

                        if (newName && oldName !== newName) {
                            if (
                                hadCentralTagFilters ||
                                getContainerTagFilters(
                                    this.configuration.containertags,
                                    newName,
                                )
                            ) {
                                this.tagRenameRevision += 1;
                            }
                            containerFound.name = newName;
                            logContainer.info(
                                `Name changed from ${oldName} to ${newName}`,
                            );
                            isUpdated = true;
                        }

                        if (explicitDisplayName) {
                            if (
                                containerFound.displayName !==
                                explicitDisplayName
                            ) {
                                containerFound.displayName =
                                    explicitDisplayName;
                                isUpdated = true;
                            }
                        } else if (newName) {
                            if (
                                oldName !== newName ||
                                oldDisplayName === oldName ||
                                (oldDisplayName !== undefined &&
                                    oldDisplayName !== newName)
                            ) {
                                if (containerFound.displayName !== newName) {
                                    containerFound.displayName = newName;
                                    isUpdated = true;
                                }
                            }
                        }

                        const labelsChanged =
                            inspectLabels &&
                            !areLabelsEqual(
                                containerFound.labels,
                                inspectLabels,
                            );
                        if (labelsChanged) {
                            containerFound.labels = inspectLabels;
                            containerFound.triggerInclude =
                                inspectLabels[wudTriggerInclude] || undefined;
                            containerFound.triggerExclude =
                                inspectLabels[wudTriggerExclude] || undefined;
                            containerFound.transformTags =
                                inspectLabels[wudTagTransform] || undefined;
                            containerFound.linkTemplate =
                                inspectLabels[wudLinkTemplate] || undefined;
                            if (inspectLabels[wudDisplayIcon]) {
                                containerFound.displayIcon =
                                    inspectLabels[wudDisplayIcon];
                            }
                            const inspectStack =
                                inspectLabels[wudStack] ||
                                inspectLabels[dockerComposeProject] ||
                                inspectLabels['com.docker.compose.project'] ||
                                undefined;
                            if (inspectStack) {
                                containerFound.stack = inspectStack;
                            }
                            const inspectDelay =
                                inspectLabels[wudWatchDelay] ||
                                inspectLabels[wudTagDelay] ||
                                undefined;
                            if (inspectDelay) {
                                containerFound.delay = inspectDelay;
                            }
                            resolveContainerMetadata(containerFound);
                            isUpdated = true;
                        }

                        const hasCentralTagFilters =
                            hadCentralTagFilters ||
                            Boolean(
                                getContainerTagFilters(
                                    this.configuration.containertags,
                                    containerFound.name,
                                ),
                            );
                        if (labelsChanged || hasCentralTagFilters) {
                            const labels =
                                inspectLabels ?? containerFound.labels ?? {};
                            if (
                                this.refreshStoredTagFilters(
                                    containerFound,
                                    containerFound.name,
                                    labels,
                                    hasCentralTagFilters,
                                )
                            ) {
                                isUpdated = true;
                            }
                        }

                        if (isUpdated) {
                            storeContainer.updateContainer(containerFound);
                        }
                    } else if (action === 'rename') {
                        // Container renamed but not yet tracked in store -> reconcile it now
                        await this.runReconcileContainer(containerId);
                    }
                } catch (e: any) {
                    this.log.debug(
                        `Unable to get container details for container id=[${containerId}] (${e.message})`,
                    );
                }
            });
            if (renameAffectsTagFilters) {
                this.pendingTagRenames.set(containerId, task);
            }
            try {
                await task;
            } finally {
                if (this.pendingTagRenames.get(containerId) === task) {
                    this.pendingTagRenames.delete(containerId);
                }
            }
        }
    }

    /**
     * Watch containers (called by cron scheduled tasks).
     */
    async watchFromCron() {
        if (!this.log || typeof this.log.info !== 'function') {
            return [];
        }
        if (this.isWatching) {
            this.log.info('Watcher is already watching => skip watchFromCron');
            return [];
        }
        this.isWatching = true;
        try {
            this.log.info(`Cron started (${this.configuration.cron})`);

            // Get container reports
            const containerReports = await this.watch();

            // Count container reports
            const containerReportsCount = containerReports.length;

            // Count container available updates
            const containerUpdatesCount = containerReports.filter(
                (containerReport) => containerReport.container.updateAvailable,
            ).length;

            // Count container errors
            const containerErrorsCount = containerReports.filter(
                (containerReport) =>
                    containerReport.container.error !== undefined,
            ).length;

            const stats = `${containerReportsCount} containers watched, ${containerErrorsCount} errors, ${containerUpdatesCount} available updates`;
            if (this.log && typeof this.log.info === 'function') {
                this.log.info(`Cron finished (${stats})`);
            }
            return containerReports;
        } finally {
            this.isWatching = false;
        }
    }

    /**
     * Watch main method.
     */
    async watch() {
        let containers: Container[] = [];

        // Dispatch event to notify start watching
        event.emitWatcherStart(this);

        // List images to watch
        try {
            containers = await this.getContainers();
        } catch (e: any) {
            const errorMessage = formatErrorMessage(e);
            this.log.warn(
                `Error when trying to get the list of the containers to watch (${errorMessage})`,
            );
            if (this.log && typeof this.log.debug === 'function') {
                this.log.debug(e);
            }
        }
        try {
            const containerReports =
                await this.processWatchContainers(containers);
            const currentReports = containerReports.filter(
                ({ container }) =>
                    !this.hasTagPolicyChanged(
                        container,
                        this.getLatestTagPolicyContainer(container),
                    ),
            );
            event.emitContainerReports(currentReports);
            return currentReports;
        } catch (e: any) {
            const errorMessage = formatErrorMessage(e);
            this.log.warn(
                `Error when processing some containers (${errorMessage})`,
            );
            if (this.log && typeof this.log.debug === 'function') {
                this.log.debug(e);
            }
            return [];
        } finally {
            // Dispatch event to notify stop watching
            event.emitWatcherStop(this);
        }
    }

    /**
     * Watch a Container.
     */
    protected async checkContainer(
        container: Container,
        freshlyInspected = false,
    ) {
        const before = this.getLatestTagPolicyContainer(container);
        if (
            this.hasTagPolicyChanged(
                freshlyInspected ? (before ?? container) : container,
                before,
            )
        ) {
            return { container: before ?? container, changed: false };
        }
        // Child logger for the container to process
        const logContainer = this.log.child({ container: fullName(container) });
        const containerWithResult = container;

        // Reset previous error if so
        delete containerWithResult.error;
        if (logContainer && typeof logContainer.debug === 'function') {
            logContainer.debug('Start watching');
        }

        try {
            containerWithResult.result = await this.findNewVersion(
                container,
                logContainer,
            );
        } catch (e: any) {
            const errorMessage = formatErrorMessage(e);
            logContainer.warn(`Error when processing (${errorMessage})`);
            if (logContainer && typeof logContainer.debug === 'function') {
                logContainer.debug(e);
            }
            containerWithResult.error = {
                message: errorMessage,
            };
        }

        try {
            const latest = this.getLatestTagPolicyContainer(container);
            if (this.hasTagPolicyChanged(before ?? container, latest)) {
                return { container: latest ?? container, changed: false };
            }
            const containerReport =
                this.mapContainerToContainerReport(containerWithResult);
            event.emitContainerReport(containerReport);
            return containerReport;
        } catch (e: any) {
            const errorMessage = formatErrorMessage(e);
            logContainer.warn(
                `Error when saving container report (${errorMessage})`,
            );
            if (logContainer && typeof logContainer.debug === 'function') {
                logContainer.debug(e);
            }
            containerWithResult.error = {
                message: errorMessage,
            };
            return {
                container: containerWithResult,
                changed: false,
            };
        }
    }

    /**
     * Get all containers to watch.
     */
    async getContainers(): Promise<Container[]> {
        const listContainersOptions: Dockerode.ContainerListOptions = {};
        if (this.configuration.watchall) {
            listContainersOptions.all = true;
        }
        let listRevision = this.tagRenameRevision;
        let containers = await this.dockerApi.listContainers(
            listContainersOptions,
        );
        if (listRevision !== this.tagRenameRevision) {
            // Docker can return names captured before a rename changed their policy.
            listRevision = this.tagRenameRevision;
            containers = await this.dockerApi.listContainers(
                listContainersOptions,
            );
            if (listRevision !== this.tagRenameRevision) {
                return [];
            }
        }

        // Filter on containers to watch
        const filteredContainers = (containers || []).filter((container) =>
            isContainerToWatch(
                container.Labels ? container.Labels[wudWatch] : undefined,
                this.configuration.watchbydefault,
                this.getContainerName(container),
                container.Labels || {},
                this.configuration.exclude,
                this.configuration.include,
                this.log,
            ),
        );
        const containerPromises = filteredContainers.map((container) => {
            const containerLabels =
                container.Labels || (container as any).labels || {};
            return this.addImageDetailsToContainer(
                container,
                containerLabels[wudTagInclude],
                containerLabels[wudTagExclude],
                containerLabels[wudTagTransform],
                containerLabels[wudLinkTemplate],
                containerLabels[wudDisplayName],
                containerLabels[wudDisplayIcon],
                containerLabels[wudTriggerInclude],
                containerLabels[wudTriggerExclude],
            ).catch((e) => {
                const containerName =
                    this.getContainerName(container) || container.Id;
                const errorDetail = formatErrorMessage(e);
                this.log.warn(
                    `Failed to fetch image detail for container ${containerName} (${container.Id}): ${errorDetail}`,
                );
                if (this.log && typeof this.log.debug === 'function') {
                    this.log.debug(e);
                }
                return e;
            });
        });
        const discoveryRevision = this.tagRenameRevision;
        const containersWithImage = (
            await Promise.all(containerPromises)
        ).filter((result) => !(result instanceof Error));

        // Return containers to process
        const containersToReturn = containersWithImage.filter(
            (imagePromise) => imagePromise !== undefined,
        );

        // Prune old containers from the store (never in one-shot mode:
        // the store is not initialized and there is no previous state)
        if (!isOneshot() && discoveryRevision === this.tagRenameRevision) {
            try {
                const containersFromTheStore = storeContainer.getContainers({
                    watcher: this.name,
                });
                pruneOldContainers(containersToReturn, containersFromTheStore);
            } catch (e: any) {
                const errorDetail = formatErrorMessage(e);
                this.log.warn(
                    `Error when trying to prune the old containers (${errorDetail})`,
                );
                if (this.log && typeof this.log.debug === 'function') {
                    this.log.debug(e);
                }
            }
        }
        this.updatePrometheusGauge(containersToReturn);

        return containersToReturn;
    }

    private updatePrometheusGauge(containersToReturn: any[]) {
        const containerGauge = getWatchContainerGauge();
        if (containerGauge) {
            getWatchContainerGauge().set(
                {
                    type: this.type,
                    name: this.name,
                },
                containersToReturn.length,
            );
        }
    }

    private resolveWatchDigest(
        containerName: string,
        labels: Record<string, string>,
        isSemver: boolean,
        registryProvider?: Registry,
        imageName?: string,
        upstreamTracked = false,
    ): boolean {
        // A locally built image tracking an upstream image can never match the
        // upstream digest (its content differs by construction), so digest
        // watching is meaningless and forced off.
        if (upstreamTracked) {
            return false;
        }
        const label = labels[wudWatchDigest];
        if (label !== undefined && label !== '') {
            return label.toLowerCase() === 'true';
        }
        const central =
            this.configuration.containerdigests?.[containerName]?.watchdigest;
        if (central !== undefined) {
            return central;
        }
        if (isSemver) {
            return false;
        }
        return (
            (registryProvider
                ? registryProvider.shouldWatchDigest(
                      undefined,
                      imageName,
                      this.configuration.watchdigestdefault,
                  )
                : this.configuration.watchdigestdefault) ?? false
        );
    }

    /**
     * Find new version for a Container.
     */

    async findNewVersion(container: Container, logContainer: Logger) {
        // Registry lookups target the upstream image when one is declared
        // (locally built derivative); otherwise the container's own image.
        const lookupContainer = getLookupContainer(container);
        const lookupImage = lookupContainer.image;
        const registryProvider = getRegistry(lookupImage.registry.name);
        // "No update" means the lookup baseline tag (the upstream tag when one
        // is tracked), so that it compares equal to the local baseline.
        const result: any = { tag: lookupImage.tag.value };
        if (!registryProvider) {
            logContainer.error(
                `Unsupported registry (${lookupImage.registry.name})`,
            );
            return result;
        } else {
            if (container.image.upstream) {
                logContainer.debug(
                    `Looking up upstream image ${lookupImage.name}:${lookupImage.tag.value} on registry ${lookupImage.registry.name} (declared by ${container.image.upstream.source === 'oci' ? 'OCI base image annotation' : 'label'})`,
                );
            }
            const watchDigest = this.resolveWatchDigest(
                container.name,
                container.labels || {},
                container.image.tag.semver,
                registryProvider,
                lookupImage.name,
                Boolean(container.image.upstream),
            );
            if (container.image.digest) {
                container.image.digest.watch = watchDigest;
            } else {
                container.image.digest = { watch: watchDigest };
            }

            if (!container.image.tag.semver && !watchDigest) {
                this.log.warn(
                    `Image ${lookupImage.name} is not a semver and digest watching is disabled so wud won't report any update. Please review the configuration to enable digest watching for this container or exclude this container from being watched`,
                );
            }

            // Get all available tags for semver update checks
            let tags: string[] = [];
            if (container.image.tag.semver || container.includeTags) {
                try {
                    tags = await registryProvider.getTags(lookupImage);
                } catch (e: any) {
                    const errorDetail = formatErrorMessage(e);
                    logContainer.warn(
                        `Failed to fetch tags for image ${lookupImage.name} from registry ${lookupImage.registry.name} (${errorDetail})`,
                    );
                    if (
                        logContainer &&
                        typeof logContainer.debug === 'function'
                    ) {
                        logContainer.debug(e);
                    }
                    if (!watchDigest) {
                        throw new Error(
                            `Failed to fetch tags from registry (${errorDetail})`,
                            { cause: e },
                        );
                    }
                }
            }

            // Get candidate tags (based on tag name)
            const tagsCandidates = getTagCandidates(
                lookupContainer,
                tags,
                logContainer,
            );

            let candidateTag: string | undefined;
            let candidateRemoteDigest: any;
            if (tagsCandidates.length > 0) {
                try {
                    const resolution = await resolveCandidateTag(
                        registryProvider,
                        lookupImage,
                        tagsCandidates,
                        logContainer,
                    );
                    candidateTag = resolution.tag;
                    candidateRemoteDigest = resolution.remoteDigest;
                } catch (e: any) {
                    const errorDetail = formatErrorMessage(e);
                    logContainer.warn(
                        `Failed to resolve candidate tags for image ${lookupImage.name} (${errorDetail})`,
                    );
                    if (
                        logContainer &&
                        typeof logContainer.debug === 'function'
                    ) {
                        logContainer.debug(e);
                    }
                    if (!watchDigest) {
                        throw new Error(
                            `Failed to resolve candidate tags (${errorDetail})`,
                            { cause: e },
                        );
                    }
                }
            }

            // Keep the best candidate per semver kind (major / minor / patch)
            if (candidateTag && container.image.tag.semver) {
                const candidatesByKind = await resolveUpdateCandidatesByKind(
                    registryProvider,
                    lookupContainer,
                    tagsCandidates,
                    candidateTag,
                    logContainer,
                );
                if (Object.keys(candidatesByKind).length > 0) {
                    result.candidates = candidatesByKind;
                }
            }

            if (candidateTag) {
                result.tag = candidateTag;
                if (candidateRemoteDigest?.digest) {
                    result.digest = candidateRemoteDigest.digest;
                    result.created = candidateRemoteDigest.created;
                    if (candidateRemoteDigest.indexDigest) {
                        result.indexDigest = candidateRemoteDigest.indexDigest;
                    }
                }
                await resolveCandidateConfig({
                    registryProvider,
                    container: lookupContainer,
                    candidateTag,
                    candidateRemoteDigest,
                    result,
                    logContainer,
                });
            }

            // Must watch digest? => Find local/remote digests on registry
            if (watchDigest && container.image.digest?.repo) {
                // If we have a tag candidate BUT we also watch digest
                // (case where local=`mongo:8` and remote=`mongo:8.0.0`),
                // Then get the digest of the tag candidate
                // Else get the digest of the same tag as the local one
                const imageToGetDigestFrom = JSON.parse(
                    JSON.stringify(container.image),
                );
                if (candidateTag) {
                    imageToGetDigestFrom.tag.value = candidateTag;
                }

                let remoteDigest = candidateRemoteDigest;
                if (!remoteDigest) {
                    try {
                        remoteDigest =
                            await registryProvider.getImageManifestDigest(
                                imageToGetDigestFrom,
                            );
                    } catch (e: any) {
                        if (isNonContainerArtifactError(e)) {
                            logContainer.warn(
                                `Image ${imageToGetDigestFrom.name}:${imageToGetDigestFrom.tag.value} is a non-container OCI artifact`,
                            );
                            return result;
                        }
                        const errorDetail = formatErrorMessage(e);
                        logContainer.warn(
                            `Failed to fetch remote image manifest for ${imageToGetDigestFrom.name}:${imageToGetDigestFrom.tag.value} (${errorDetail})`,
                        );
                        if (
                            logContainer &&
                            typeof logContainer.debug === 'function'
                        ) {
                            logContainer.debug(e);
                        }
                        throw new Error(
                            `Failed to fetch remote image manifest (${errorDetail})`,
                            { cause: e },
                        );
                    }
                }

                if (remoteDigest?.digest) {
                    result.digest = remoteDigest.digest;
                    result.created = remoteDigest.created;
                    if (remoteDigest.indexDigest) {
                        result.indexDigest = remoteDigest.indexDigest;
                    }
                }

                if (remoteDigest?.version !== 1) {
                    // Symmetrical resolution for multi-arch images:
                    // If local repo digest already matches the remote index digest OR remote leaf digest,
                    // the local container is already running the exact same image content.
                    if (
                        remoteDigest?.indexDigest &&
                        container.image.digest.repo === remoteDigest.indexDigest
                    ) {
                        container.image.digest.value = remoteDigest.digest;
                    } else if (
                        container.image.digest.repo === remoteDigest.digest
                    ) {
                        container.image.digest.value = remoteDigest.digest;
                    } else {
                        // Regular v2 manifest => Get manifest digest
                        try {
                            const digestV2 =
                                await registryProvider.getImageManifestDigest(
                                    imageToGetDigestFrom,
                                    container.image.digest.repo,
                                );
                            container.image.digest.value =
                                digestV2?.digest || container.image.digest.repo;
                        } catch (e: any) {
                            const errorDetail = formatErrorMessage(e);
                            if (
                                logContainer &&
                                typeof logContainer.debug === 'function'
                            ) {
                                logContainer.debug(
                                    `Unable to resolve manifest digest for local repo digest ${container.image.digest.repo} (${errorDetail}), falling back to repo digest`,
                                );
                            }
                            container.image.digest.value =
                                container.image.digest.repo;
                        }
                    }
                } else {
                    // Legacy v1 image => take Image digest as reference for comparison.
                    // Config.Image is empty on most modern images (deprecated since
                    // Docker moved to content-addressable image storage), so fall back
                    // to the local image Id, which is the config digest Docker itself
                    // uses to identify this image.
                    try {
                        const image = await this.dockerApi
                            .getImage(container.image.id)
                            .inspect();
                        const rawId = image.Config?.Image || image.Id;
                        container.image.digest.value =
                            rawId && /^[a-f0-9]{64}$/i.test(rawId)
                                ? `sha256:${rawId}`
                                : rawId;
                    } catch (e: any) {
                        const errorDetail = formatErrorMessage(e);
                        if (
                            logContainer &&
                            typeof logContainer.debug === 'function'
                        ) {
                            logContainer.debug(
                                `Cannot inspect local image ${container.image.id} (${errorDetail}), falling back to image id`,
                            );
                        }
                        const rawId = container.image.id;
                        container.image.digest.value =
                            rawId && /^[a-f0-9]{64}$/i.test(rawId)
                                ? `sha256:${rawId}`
                                : rawId;
                    }
                }

                // An update was found? Resolve what is actually IN it.
                // A digest-only update is unreadable on its own ("sha A -> sha B"),
                // but the remote version label and build date both live in the
                // image config blob.
                await resolveDigestConfig({
                    registryProvider,
                    container,
                    imageToGetDigestFrom,
                    remoteDigest,
                    result,
                    logContainer,
                });
            }
        }
        return result;
    }

    /**
     * Get container name.
     */
    getContainerName(container: any) {
        return getContainerName(container);
    }

    /**
     * Add image detail to Container.
     */
    async addImageDetailsToContainer(
        container: any,
        includeTags?: string,
        excludeTags?: string,
        transformTags?: string,
        linkTemplate?: string,
        displayName?: string,
        displayIcon?: string,
        triggerInclude?: string,
        triggerExclude?: string,
        options?: { forceRefresh?: boolean },
    ) {
        const containerId = container.Id || container.id;
        const labels =
            container.Config?.Labels || container.Labels || container.labels;
        const containerLabels = labels || {};
        const effectiveTransformTags =
            transformTags ?? containerLabels[wudTagTransform];
        const stack =
            containerLabels[wudStack] ||
            containerLabels[dockerComposeProject] ||
            containerLabels['com.docker.compose.project'] ||
            undefined;
        const delay =
            containerLabels[wudWatchDelay] ||
            containerLabels[wudTagDelay] ||
            this.configuration.delay;

        // Is container already in store? just return it :)
        // One-shot mode: never read from the store (not initialized).
        // stack/delay are never re-read from a previous state.
        const containerInStore = isOneshot()
            ? undefined
            : storeContainer.getContainer(containerId);
        if (containerInStore && this.pendingTagRenames.has(containerId)) {
            return containerInStore;
        }
        // A stored result describes the image that was looked up: it is stale
        // once the lookup target (upstream declaration) changes.
        let discardStoredResult = false;
        if (
            !options?.forceRefresh &&
            containerInStore !== undefined &&
            containerInStore.error === undefined
        ) {
            const storeRegistryName = containerInStore.image?.registry?.name;
            const storeUpstreamRegistryName =
                containerInStore.image?.upstream?.registry?.name;
            // The upstream image derives from labels: when the declared
            // reference changed, the lookup target changed and the container
            // must be fully re-evaluated (only when labels were provided).
            const labelsProvided =
                container.Config?.Labels !== undefined ||
                container.Labels !== undefined ||
                container.labels !== undefined;
            // Only a usable (parsable) declaration counts: an invalid one is
            // ignored at resolution time and must not invalidate the cache on
            // every cycle. An upstream resolved from the OCI annotation of the
            // image config is not visible in container labels, so the absence
            // of a declaration only means "changed" when the stored one came
            // from a label, or from an OCI annotation the container does not
            // opt in to (stored by 9.10.0, which read it unconditionally).
            const declaredUpstream = getValidUpstreamImageRef(containerLabels);
            const storedUpstream = containerInStore.image?.upstream;
            const upstreamChanged =
                labelsProvided &&
                (declaredUpstream
                    ? declaredUpstream.ref !== storedUpstream?.ref
                    : storedUpstream?.source === 'label' ||
                      (storedUpstream?.source === 'oci' &&
                          !isUpstreamOciOptIn(containerLabels)));
            if (storeRegistryName && !hasRegistry(storeRegistryName)) {
                if (this.log && typeof this.log.info === 'function') {
                    this.log.info(
                        `Container ${containerInStore.id} registry (${storeRegistryName}) is no longer registered, re-evaluating container`,
                    );
                }
            } else if (
                storeUpstreamRegistryName &&
                !hasRegistry(storeUpstreamRegistryName)
            ) {
                if (this.log && typeof this.log.info === 'function') {
                    this.log.info(
                        `Container ${containerInStore.id} upstream registry (${storeUpstreamRegistryName}) is no longer registered, re-evaluating container`,
                    );
                }
            } else if (upstreamChanged) {
                discardStoredResult = true;
                if (this.log && typeof this.log.info === 'function') {
                    this.log.info(
                        `Container ${containerInStore.id} upstream image declaration changed, re-evaluating container`,
                    );
                }
            } else {
                this.log.debug(
                    `Container ${containerInStore.id} already in store`,
                );
                let isUpdated = false;
                const hadCentralTagFilters =
                    this.usesCentralTagFilters(containerInStore);
                if (containerInStore.watcher !== this.name) {
                    containerInStore.watcher = this.name;
                    isUpdated = true;
                }
                if (storeRegistryName) {
                    const resolvedRegistry = getRegistry(storeRegistryName);
                    if (
                        resolvedRegistry?.getId &&
                        typeof resolvedRegistry.getId === 'function' &&
                        containerInStore.image.registry.name !==
                            resolvedRegistry.getId()
                    ) {
                        containerInStore.image.registry.name =
                            resolvedRegistry.getId();
                        isUpdated = true;
                    }
                }
                if (stack && !containerInStore.stack) {
                    containerInStore.stack = stack;
                    isUpdated = true;
                }
                if (delay && containerInStore.delay !== delay) {
                    containerInStore.delay = delay;
                    isUpdated = true;
                }
                const currentContainerName = this.getContainerName(container);
                const oldName = containerInStore.name;
                const oldDisplayName = containerInStore.displayName;
                if (
                    currentContainerName &&
                    oldName !== currentContainerName &&
                    !isDockerRecreateTempName(currentContainerName)
                ) {
                    if (
                        hadCentralTagFilters ||
                        getContainerTagFilters(
                            this.configuration.containertags,
                            currentContainerName,
                        )
                    ) {
                        this.tagRenameRevision += 1;
                    }
                    if (this.log && typeof this.log.info === 'function') {
                        this.log.info(
                            `Container ${containerInStore.id} renamed from ${oldName} to ${currentContainerName}`,
                        );
                    }
                    containerInStore.name = currentContainerName;
                    isUpdated = true;
                }

                const explicitDisplayName =
                    displayName ||
                    containerLabels[wudDisplayName] ||
                    (container.Config?.Labels === undefined &&
                    container.Labels === undefined &&
                    container.labels === undefined
                        ? containerInStore.labels?.[wudDisplayName]
                        : undefined);

                if (explicitDisplayName) {
                    if (containerInStore.displayName !== explicitDisplayName) {
                        containerInStore.displayName = explicitDisplayName;
                        isUpdated = true;
                    }
                } else if (
                    currentContainerName &&
                    !isDockerRecreateTempName(currentContainerName)
                ) {
                    if (
                        oldName !== currentContainerName ||
                        oldDisplayName === oldName ||
                        (oldDisplayName !== undefined &&
                            oldDisplayName !== currentContainerName)
                    ) {
                        if (
                            containerInStore.displayName !==
                            currentContainerName
                        ) {
                            containerInStore.displayName = currentContainerName;
                            isUpdated = true;
                        }
                    }
                }

                if (
                    container.Config?.Labels ||
                    container.Labels ||
                    container.labels
                ) {
                    if (
                        !areLabelsEqual(
                            containerInStore.labels,
                            containerLabels,
                        )
                    ) {
                        containerInStore.labels = containerLabels;
                        resolveContainerMetadata(containerInStore);
                        isUpdated = true;
                    }
                }

                if (triggerInclude !== containerInStore.triggerInclude) {
                    containerInStore.triggerInclude = triggerInclude;
                    isUpdated = true;
                }

                if (triggerExclude !== containerInStore.triggerExclude) {
                    containerInStore.triggerExclude = triggerExclude;
                    isUpdated = true;
                }

                const configuredFilters = getContainerTagFilters(
                    this.configuration.containertags,
                    containerInStore.name,
                );
                if (configuredFilters && !containerInStore.labels) {
                    containerInStore.labels = containerLabels;
                    isUpdated = true;
                }
                const {
                    includeTags: effectiveIncludeTags,
                    excludeTags: effectiveExcludeTags,
                } = resolveContainerTagFilters(
                    configuredFilters,
                    labels ?? containerInStore.labels ?? {},
                    includeTags,
                    excludeTags,
                );
                if (effectiveIncludeTags !== containerInStore.includeTags) {
                    containerInStore.includeTags = effectiveIncludeTags;
                    isUpdated = true;
                }

                if (effectiveExcludeTags !== containerInStore.excludeTags) {
                    containerInStore.excludeTags = effectiveExcludeTags;
                    isUpdated = true;
                }

                if (effectiveTransformTags !== containerInStore.transformTags) {
                    containerInStore.transformTags = effectiveTransformTags;
                    isUpdated = true;
                }

                if (linkTemplate !== containerInStore.linkTemplate) {
                    containerInStore.linkTemplate = linkTemplate;
                    isUpdated = true;
                }

                const effectiveDisplayIcon =
                    displayIcon || containerLabels[wudDisplayIcon];
                if (
                    effectiveDisplayIcon &&
                    effectiveDisplayIcon !== containerInStore.displayIcon
                ) {
                    containerInStore.displayIcon = effectiveDisplayIcon;
                    isUpdated = true;
                }

                if (stack && containerInStore.stack !== stack) {
                    containerInStore.stack = stack;
                    isUpdated = true;
                }

                if (delay && containerInStore.delay !== delay) {
                    containerInStore.delay = delay;
                    isUpdated = true;
                }

                const registryProvider = findRegistryProvider(
                    containerInStore.image?.registry?.url,
                    getRegistries(),
                );
                const watchDigest = this.resolveWatchDigest(
                    containerInStore.name,
                    containerLabels,
                    containerInStore.image?.tag?.semver,
                    registryProvider,
                    containerInStore.image?.name,
                    Boolean(containerInStore.image?.upstream),
                );
                if (
                    containerInStore.image?.digest &&
                    containerInStore.image.digest.watch !== watchDigest
                ) {
                    containerInStore.image.digest.watch = watchDigest;
                    isUpdated = true;
                }

                if (
                    (configuredFilters || hadCentralTagFilters) &&
                    removeExcludedTagResults(containerInStore, this.log)
                ) {
                    isUpdated = true;
                }

                if (isUpdated) {
                    storeContainer.updateContainer(containerInStore);
                }
                return containerInStore;
            }
        }

        // Get container image details
        const image = await this.dockerApi.getImage(container.Image).inspect();
        if (
            !isOneshot() &&
            (this.configuration.containertags ||
                (containerInStore &&
                    this.usesCentralTagFilters(containerInStore)))
        ) {
            const latest = storeContainer.getContainer(containerId);
            if (
                this.pendingTagRenames.has(containerId) ||
                (containerInStore &&
                    this.hasTagPolicyChanged(containerInStore, latest))
            ) {
                return latest;
            }
        }

        // Get useful properties
        const containerName = getContainerName(container);
        if (
            displayIcon &&
            (displayIcon.startsWith('hl:') || displayIcon.startsWith('hl-'))
        ) {
            this.log.warn(
                `Container ${containerName} uses deprecated icon prefix '${displayIcon}'. Please migrate to 'selfhst:' (e.g. 'selfhst:${displayIcon.replace(/^hl[:-]/, '')}') or any standard Iconify format.`,
            );
        }
        const status =
            typeof container.State === 'object' && container.State !== null
                ? container.State.Status || 'unknown'
                : container.State;
        const architecture = image.Architecture;
        const os = image.Os;
        const variant = image.Variant;
        const created = image.Created;
        const imageId = image.Id;
        const rawVersion =
            image.Config?.Labels?.['org.opencontainers.image.version'] ||
            image.ContainerConfig?.Labels?.['org.opencontainers.image.version'];
        const version =
            typeof rawVersion === 'string' && rawVersion.trim() !== ''
                ? rawVersion.trim()
                : undefined;

        // Parse image to get registry, organization...
        let imageNameToParse = container.Config?.Image || container.Image;
        let pinnedDigest: string | undefined;

        const rawNameToParse = (imageNameToParse || '').replace(/^sha256:/, '');
        const rawImageId = (image.Id || '').replace(/^sha256:/, '');
        const isImageId =
            typeof imageNameToParse === 'string' &&
            (imageNameToParse.startsWith('sha256:') ||
                /^[a-f0-9]{64}$/i.test(imageNameToParse) ||
                (rawImageId !== '' &&
                    rawNameToParse.length >= 12 &&
                    /^[a-f0-9]+$/i.test(rawNameToParse) &&
                    rawImageId.startsWith(rawNameToParse)));

        if (isImageId) {
            const validRepoTags = (image.RepoTags || []).filter(
                (tag: string) =>
                    tag && tag !== '<none>:<none>' && !tag.endsWith(':<none>'),
            );
            if (validRepoTags.length === 0) {
                let configImage = container.Config?.Image;
                if (
                    !configImage &&
                    this.dockerApi &&
                    (container.Id || container.id)
                ) {
                    try {
                        const containerInspect = await this.dockerApi
                            .getContainer(container.Id || container.id)
                            .inspect();
                        configImage = containerInspect?.Config?.Image;
                    } catch {
                        // ignore inspect error
                    }
                }
                const isConfigImageId =
                    typeof configImage === 'string' &&
                    (configImage.startsWith('sha256:') ||
                        /^[a-f0-9]{64}$/i.test(configImage) ||
                        (rawImageId !== '' &&
                            configImage.replace(/^sha256:/, '').length >= 12 &&
                            /^[a-f0-9]+$/i.test(
                                configImage.replace(/^sha256:/, ''),
                            ) &&
                            rawImageId.startsWith(
                                configImage.replace(/^sha256:/, ''),
                            )));

                if (configImage && !isConfigImageId) {
                    this.log.info(
                        `Image tags missing from daemon; recovering image name from container config [${configImage}]`,
                    );
                    imageNameToParse = configImage;
                } else {
                    this.log.warn(
                        `Cannot get a reliable tag for this image [${imageNameToParse}]`,
                    );
                    return Promise.resolve();
                }
            } else {
                // Get the first repo tag (better than nothing ;)
                [imageNameToParse] = validRepoTags;
            }
        }

        if (imageNameToParse.includes('@')) {
            const [imageRef, digest] = imageNameToParse.split('@');
            imageNameToParse = imageRef;
            if (digest && digest.includes(':')) {
                pinnedDigest = digest;
            }
        }

        const repoDigest = pinnedDigest || getRepoDigest(image);

        let parsedImage = parse(imageNameToParse);
        const tagName =
            parsedImage && parsedImage.tag ? parsedImage.tag : 'latest';

        if (!parsedImage) {
            parsedImage = {
                domain: '',
                path: imageNameToParse,
                tag: tagName,
            };
        }

        const registryProvider = findRegistryProvider(
            parsedImage.domain,
            getRegistries(),
        );

        if (!registryProvider) {
            this.log.warn(
                `${container.Image} - ${parsedImage.domain} - No Registry Provider found`,
            );
        }
        // Upstream (base) image override for locally built images
        const upstreamRef = getUpstreamImageRef(
            containerLabels,
            image.Config?.Labels ?? image.ContainerConfig?.Labels,
        );
        let upstream: Container['image']['upstream'];
        if (upstreamRef) {
            const parsedUpstream = parseUpstreamImageRef(upstreamRef.ref);
            if (!parsedUpstream) {
                this.log.warn(
                    `${containerName} - Invalid upstream image reference [${upstreamRef.ref}] => ignored`,
                );
            } else {
                upstream = {
                    ref: upstreamRef.ref,
                    source: upstreamRef.source,
                    name: parsedUpstream.path,
                    registry: {
                        name: 'unknown', // Will be overwritten by normalizeContainer
                        url: parsedUpstream.domain,
                    },
                    tag: parsedUpstream.tag || tagName,
                };
                this.log.info(
                    `${containerName} - Tracking upstream image ${upstreamRef.ref} instead of ${imageNameToParse}`,
                );
            }
        }

        // Semver detection is made on the lookup baseline tag (the upstream
        // tag when declared, the container's own tag otherwise).
        const parsedTag = parseSemver(
            transformTag(
                effectiveTransformTags,
                upstream?.tag ?? tagName,
                containerName,
            ),
        );
        const isSemver = parsedTag !== null && parsedTag !== undefined;
        const watchDigest = this.resolveWatchDigest(
            containerName,
            containerLabels,
            isSemver,
            registryProvider,
            parsedImage.path,
            Boolean(upstream),
        );

        const configuredFilters = getContainerTagFilters(
            this.configuration.containertags,
            containerName,
        );
        const normalized = this.normalizeContainer({
            id: containerId,
            name: containerName,
            status,
            watcher: this.name,
            stack,
            delay,
            ...resolveContainerTagFilters(
                configuredFilters,
                containerLabels,
                includeTags,
                excludeTags,
            ),
            transformTags: effectiveTransformTags,
            linkTemplate,
            changelogUrl: containerLabels[wudLinkChangelog],
            upstreamUrl: containerLabels[wudLinkUpstream],
            documentationUrl: containerLabels[wudLinkDoc],
            displayName,
            displayIcon,
            triggerInclude,
            triggerExclude,
            image: {
                id: imageId,
                registry: {
                    name: 'unknown', // Will be overwritten by normalizeContainer
                    url: parsedImage.domain,
                },
                name: parsedImage.path,
                tag: {
                    value: tagName,
                    semver: isSemver,
                },
                digest: {
                    watch: watchDigest,
                    repo: repoDigest,
                },
                architecture,
                os,
                variant,
                created,
                version,
                upstream,
            },
            labels: containerLabels,
            snoozedVersion: containerInStore?.snoozedVersion,
            snoozedUntil: containerInStore?.snoozedUntil,
            result: (options?.forceRefresh || discardStoredResult
                ? undefined
                : containerInStore?.result) ?? {
                tag: upstream?.tag ?? tagName,
            },
            updateAvailable: false,
            updateKind: { kind: 'unknown' },
        } as Container);
        if (
            containerInStore &&
            (configuredFilters || this.usesCentralTagFilters(containerInStore))
        ) {
            const resultChanged = removeExcludedTagResults(
                normalized,
                this.log,
            );
            if (
                resultChanged ||
                normalized.name !== containerInStore.name ||
                normalized.includeTags !== containerInStore.includeTags ||
                normalized.excludeTags !== containerInStore.excludeTags
            ) {
                if (normalized.name !== containerInStore.name) {
                    this.tagRenameRevision += 1;
                }
                storeContainer.updateContainer(normalized);
            }
        }
        return normalized;
    }

    /**
     * Process a Container with result and map to a containerReport.
     */
    mapContainerToContainerReport(containerWithResult: Container) {
        // One-shot mode: stateless, no store read/write.
        // changed === updateAvailable ("update available right now").
        if (isOneshot()) {
            return {
                container: containerWithResult,
                changed: containerWithResult.updateAvailable,
            };
        }

        const logContainer = this.log.child({
            container: fullName(containerWithResult),
        });
        const containerReport = {
            container: containerWithResult,
            changed: false,
        };

        // Find container in db & compare
        const containerInDb = storeContainer.getContainer(
            containerWithResult.id,
        );

        // Not found in DB? => Save it
        if (!containerInDb) {
            logContainer.debug('Container watched for the first time');
            containerReport.container =
                storeContainer.insertContainer(containerWithResult);
            containerReport.changed = true;

            // Found in DB? => update it
        } else {
            containerReport.container =
                storeContainer.updateContainer(containerWithResult);
            const isUpdateAvailable = Boolean(
                containerWithResult.updateAvailable,
            );
            const transitionedOutOfCooldown = hasTransitionedOutOfCooldown(
                containerInDb,
                containerWithResult,
            );
            const resultChanged = Boolean(
                containerInDb.resultChanged &&
                containerInDb.resultChanged(containerReport.container),
            );
            containerReport.changed =
                (resultChanged || transitionedOutOfCooldown) &&
                isUpdateAvailable;
        }
        return containerReport;
    }

    private normalizeContainer(container: Container) {
        const containerWithNormalizedImage = container;
        const registryProvider = findRegistryProvider(
            container.image.registry.url,
            getRegistries(),
        );
        if (!registryProvider) {
            this.log.warn(
                `${fullName(container)} - No Registry Provider found`,
            );
            containerWithNormalizedImage.image.registry.name = 'unknown';
        } else {
            containerWithNormalizedImage.image =
                registryProvider.normalizeImage(container.image);
            containerWithNormalizedImage.image.registry.name =
                registryProvider.getId();
        }
        this.normalizeUpstreamImage(containerWithNormalizedImage);
        resolveContainerMetadata(containerWithNormalizedImage);
        return validateContainer(containerWithNormalizedImage);
    }

    /**
     * Resolve the registry of the declared upstream image and normalize its
     * name the same way the registry would for a real image (e.g. `library/`
     * prefix on Docker Hub).
     */
    private normalizeUpstreamImage(container: Container) {
        const upstream = container.image?.upstream;
        if (!upstream) {
            return;
        }
        const upstreamProvider = findRegistryProvider(
            upstream.registry.url,
            getRegistries(),
        );
        if (!upstreamProvider) {
            this.log.warn(
                `${fullName(container)} - No Registry Provider found for upstream image ${upstream.ref}`,
            );
            upstream.registry.name = 'unknown';
            return;
        }
        const normalized = upstreamProvider.normalizeImage({
            ...container.image,
            name: upstream.name,
            registry: { ...upstream.registry },
            tag: { value: upstream.tag, semver: container.image.tag.semver },
            upstream: undefined,
        });
        upstream.name = normalized.name;
        upstream.registry = {
            name: upstreamProvider.getId(),
            url: normalized.registry.url,
        };
    }
}

export default Docker;
