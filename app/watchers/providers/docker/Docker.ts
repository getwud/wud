import fs from 'fs';
import Dockerode from 'dockerode';
import cron from 'node-cron';
import { isHttpError } from '../../../http/client';
import parse from '../../../model/imageRef';
import debounce from '../../debounce';
import { cronExpressionSchema } from '../../cron';
import { parse as parseSemver, transform as transformTag } from '../../../tag';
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
    wudWatchDelayPatch,
    wudWatchDelayMinor,
    wudWatchDelayMajor,
    wudWatchDelayFrom,
    wudWatchDelayStrategy,
} from './label';
import {
    getLookupContainer,
    getUpstreamImageRef,
    getValidUpstreamImageRef,
    isUpstreamOciOptIn,
    parseUpstreamImageRef,
} from './upstream';
import {
    getContainerTagFilters,
    getTagCandidates,
    removeExcludedTagResults,
    resolveContainerTagFilters,
    type ContainerTagRules,
} from './tagFilters';
import {
    ImageLabelCache,
    getImmutableImageRef,
    isImmutableSha256Ref,
    hasSensitiveLabels,
    resolveSanitizedLabels,
} from './labelSanitizer';
import { startOperation } from '../../../triggers/providers/docker/inFlight';
export { getTagCandidates } from './tagFilters';
export { getLookupContainer } from './upstream';
import * as storeContainer from '../../../store/container';
import {
    getImageVersion,
    tagSemverSource,
    wudVersionSource,
} from '../../../model/versionSource';
import { isOneshot } from '../../../runtime/mode';
import {
    validate as validateContainer,
    fullName,
    Container,
    resolveContainerMetadata,
    hasTransitionedOutOfCooldown,
    OCI_REVISION_LABEL,
    sanitizeOciRevision,
} from '../../../model/container';
import * as registry from '../../../registry';
import {
    findRegistryProvider,
    resolveRegistry,
    isRegistryRegistered,
} from '../../../registries/registryProvider';
import Registry, {
    RegistryManifest,
    isNonContainerArtifactError,
} from '../../../registries/Registry';
import { getWatchContainerGauge } from '../../../prometheus/watcher';
import Watcher, {
    ReconcileOptions,
    ContainerReport,
    createDelayConfigurationSchema,
} from '../../Watcher';
import { resolveCandidateUpdate } from '../../candidateResolution';
import { prepareVersionSource, resolveDigestConfig } from '../../imageConfig';
import { resolveLocalManifestDigest } from '../../localManifestDigest';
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

function imageVersion(
    image: Dockerode.ImageInspectInfo,
    ref: string,
    source?: string,
): string | undefined {
    if (source !== undefined) {
        return isImmutableSha256Ref(ref) && ref === image.Id
            ? getImageVersion(source, image.Config)
            : undefined;
    }
    const raw =
        image.Config?.Labels?.['org.opencontainers.image.version'] ||
        image.ContainerConfig?.Labels?.['org.opencontainers.image.version'];
    return typeof raw === 'string' ? raw.trim() || undefined : undefined;
}

function imageRevision(image: Dockerode.ImageInspectInfo): string | undefined {
    const raw =
        image.Config?.Labels?.[OCI_REVISION_LABEL] ||
        image.ContainerConfig?.Labels?.[OCI_REVISION_LABEL];
    return sanitizeOciRevision(raw);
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
    containertags?: ContainerTagRules;
    watchevents: boolean;
    watchatstart: boolean;
    delay?: string;
    delaypatch?: string;
    delayminor?: string;
    delaymajor?: string;
    delayfrom?: string;
    delaystrategy?: string;
    delaymaxcandidates?: number;
    exclude?: string;
    include?: string;
}

// The delay before starting the watcher when the app is started
const START_WATCHER_DELAY_MS = 1000;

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
    // HTTP response errors with registry body
    const responseData = isHttpError(e) ? e.data : e.response?.data;
    if (responseData) {
        const data = responseData;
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
    return containersToRemove;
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
    private readonly pendingTagRenames = new Map<string, symbol>();
    private readonly tagPolicyVersions = new Map<string, symbol>();
    private readonly tagPolicyListings = new Set<Map<string, symbol>>();
    private readonly inspectedTagPolicies = new WeakMap<
        Container,
        symbol | undefined
    >();
    private readonly abortedContainerReports = new WeakSet<ContainerReport>();
    private readonly imageLabelCache = new ImageLabelCache();

    /**
     * Return true when a reconciled report is still valid to emit as a batch report.
     */
    private isReconciledReportCurrent(report: ContainerReport): boolean {
        const { container } = report;
        return (
            !this.abortedContainerReports.has(report) &&
            !this.isContainerDestroyed(container.id) &&
            !this.pendingTagRenames.has(container.id) &&
            !this.hasDifferentTagPolicy(
                container,
                this.getLatestTagPolicyContainer(container),
            )
        );
    }

    /**
     * Emit container reports for batch-mode triggers when the watcher is active and reports remain current.
     */
    private emitReconciledContainerReports(reports: ContainerReport[]): void {
        if (this.isDeregistered || reports.length === 0) {
            return;
        }
        const currentReports = reports.filter((report) =>
            this.isReconciledReportCurrent(report),
        );
        if (currentReports.length > 0) {
            event.emitContainerReports(currentReports);
        }
    }

    private async observeTagPolicyList<T>(
        read: (versions: ReadonlyMap<string, symbol>) => Promise<T>,
    ): Promise<T> {
        const versions = new Map(this.tagPolicyVersions);
        this.tagPolicyListings.add(versions);
        try {
            return await read(versions);
        } finally {
            this.tagPolicyListings.delete(versions);
        }
    }

    private forgetTagPolicy(id: string): void {
        const version = this.tagPolicyVersions.get(id);
        if (version) {
            // A list started before the first rename otherwise sees undefined both
            // before that rename and after the tracked row has been removed.
            for (const observed of this.tagPolicyListings) {
                if (!observed.has(id)) {
                    observed.set(id, version);
                }
            }
            this.tagPolicyVersions.delete(id);
        }
    }

    private hasConfiguredTagFilters(): boolean {
        return Object.keys(this.configuration.containertags ?? {}).length > 0;
    }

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

    private isTagPolicyStale(id: string, version: symbol | undefined): boolean {
        return (
            this.pendingTagRenames.has(id) ||
            this.tagPolicyVersions.get(id) !== version
        );
    }

    private getLatestTagPolicyContainer(
        container: Container,
    ): Container | undefined {
        if (
            isOneshot() ||
            (!this.hasConfiguredTagFilters() &&
                !this.usesCentralTagFilters(container))
        ) {
            return undefined;
        }
        return storeContainer.getContainer(container.id);
    }

    private hasDifferentTagPolicy(
        container: Container,
        latest?: Container,
    ): boolean {
        return Boolean(
            latest &&
            (this.usesCentralTagFilters(container) ||
                this.usesCentralTagFilters(latest)) &&
            (latest.name !== container.name ||
                latest.includeTags !== container.includeTags ||
                latest.excludeTags !== container.excludeTags),
        );
    }

    private refreshStoredTagFilters(
        container: Container,
        labels: Record<string, string> | undefined,
        recheckResult: boolean,
    ): boolean {
        const { includeTags, excludeTags } = resolveContainerTagFilters(
            getContainerTagFilters(
                this.configuration.containertags,
                container.name,
            ),
            labels ?? {},
            labels ? labels[wudTagInclude] : container.includeTags,
            labels ? labels[wudTagExclude] : container.excludeTags,
        );
        const filtersChanged =
            includeTags !== container.includeTags ||
            excludeTags !== container.excludeTags;
        container.includeTags = includeTags;
        container.excludeTags = excludeTags;
        const resultChanged =
            recheckResult && removeExcludedTagResults(container, this.log);
        return filtersChanged || resultChanged;
    }

    private async applyContainerLabels(
        container: Container,
        labels: Record<string, string>,
    ): Promise<void> {
        if (container.labels?.[wudVersionSource] !== labels[wudVersionSource]) {
            await this.refreshStoredVersion(
                container,
                labels[wudVersionSource],
            );
        }
        const oldLinks = [
            container.documentationUrl,
            container.upstreamUrl,
            container.changelogUrl,
        ];
        const hadDisplayIcon = Boolean(
            container.labels?.[wudDisplayIcon] || container.displayIcon,
        );
        container.labels = labels;
        container.triggerInclude = labels[wudTriggerInclude] || undefined;
        container.triggerExclude = labels[wudTriggerExclude] || undefined;
        container.transformTags = labels[wudTagTransform] || undefined;
        container.linkTemplate = labels[wudLinkTemplate] || undefined;
        container.changelogUrl = labels[wudLinkChangelog] || undefined;
        container.upstreamUrl = labels[wudLinkUpstream] || undefined;
        container.documentationUrl = labels[wudLinkDoc] || undefined;
        if (
            !container.linkTemplate &&
            container.link !== undefined &&
            oldLinks.includes(container.link)
        ) {
            delete container.link;
        }
        container.displayIcon =
            labels[wudDisplayIcon] ||
            (hadDisplayIcon ? 'mdi:docker' : container.displayIcon);
        container.stack =
            labels[wudStack] ||
            labels[dockerComposeProject] ||
            labels['com.docker.compose.project'] ||
            undefined;
        const delays = this.resolveContainerDelays(
            {
                delay: labels[wudWatchDelay] || labels[wudTagDelay],
                delayPatch: labels[wudWatchDelayPatch],
                delayMinor: labels[wudWatchDelayMinor],
                delayMajor: labels[wudWatchDelayMajor],
                delayFrom: labels[wudWatchDelayFrom],
                delayStrategy: labels[wudWatchDelayStrategy],
            },
            this.configuration,
        );
        container.delay = delays.delay;
        container.delayPatch = delays.delayPatch;
        container.delayMinor = delays.delayMinor;
        container.delayMajor = delays.delayMajor;
        container.delayFrom = delays.delayFrom;
        container.delayStrategy = delays.delayStrategy;
        if (container.result) {
            delete container.result.changelogUrl;
        }
        resolveContainerMetadata(container);
    }

    private async applyLiveTagFilters(
        activeContainers: Dockerode.ContainerInfo[],
        storedIds: Set<string>,
        observedVersions: ReadonlyMap<string, symbol>,
    ): Promise<void> {
        for (const active of activeContainers) {
            if (this.isDeregistered) {
                return;
            }
            const id = active.Id;
            if (
                !storedIds.has(id) ||
                this.isTagPolicyStale(id, observedVersions.get(id))
            ) {
                continue;
            }
            const container = storeContainer.getContainer(id);
            if (!container) {
                continue;
            }
            const activeName = this.getContainerName(active);
            const name =
                activeName && !isDockerRecreateTempName(activeName)
                    ? activeName
                    : container.name;
            const sanitizedActiveLabels =
                active.Labels != null
                    ? (
                          await resolveSanitizedLabels({
                              dockerApi: this.dockerApi,
                              containerLabels: active.Labels,
                              imageRef: getImmutableImageRef(active),
                              cache: this.imageLabelCache,
                              log: this.log,
                              containerName: name,
                          })
                      ).labels
                    : undefined;
            if (
                this.isDeregistered ||
                this.isTagPolicyStale(id, observedVersions.get(id))
            ) {
                continue;
            }
            const latestContainer = storeContainer.getContainer(id);
            if (!latestContainer) {
                continue;
            }
            const labels = sanitizedActiveLabels ?? latestContainer.labels;
            if (
                !this.usesCentralTagFilters(latestContainer) &&
                !getContainerTagFilters(
                    this.configuration.containertags,
                    name,
                ) &&
                (latestContainer.labels ||
                    !sanitizedActiveLabels ||
                    (!latestContainer.includeTags &&
                        !latestContainer.excludeTags))
            ) {
                continue;
            }
            const labelsChanged =
                sanitizedActiveLabels != null &&
                (!latestContainer.labels ||
                    !areLabelsEqual(
                        latestContainer.labels,
                        sanitizedActiveLabels,
                    ));
            const renamed = name !== latestContainer.name;
            if (labelsChanged) {
                await this.applyContainerLabels(
                    latestContainer,
                    sanitizedActiveLabels,
                );
            }
            if (renamed || labelsChanged) {
                latestContainer.name = name;
                latestContainer.displayName = labels?.[wudDisplayName] || name;
            }
            if (
                this.refreshStoredTagFilters(latestContainer, labels, true) ||
                renamed ||
                labelsChanged
            ) {
                this.tagPolicyVersions.set(id, Symbol());
                storeContainer.updateContainer(
                    latestContainer,
                    labelsChanged ? { refreshLabels: true } : undefined,
                );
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
            this.joi
                .object({
                    taginclude: tagFilterSchema,
                    tagexclude: tagFilterSchema,
                })
                .min(1),
        );
        return this.joi.object().keys({
            socket: this.joi.string().default('/var/run/docker.sock'),
            host: this.joi.string(),
            port: this.joi.number().port().default(2375),
            cafile: this.joi.string(),
            certfile: this.joi.string(),
            keyfile: this.joi.string(),
            cron: cronExpressionSchema().default('0 * * * *'),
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
            ...createDelayConfigurationSchema(this.joi),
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
        // Refresh stored rules before the API opens, without waiting on Docker.
        for (const container of storedContainers) {
            if (
                container.watcher === this.name &&
                this.usesCentralTagFilters(container) &&
                this.refreshStoredTagFilters(container, container.labels, true)
            ) {
                storeContainer.updateContainer(container);
            }
        }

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
        this.reconcileStoreContainers().catch((e) => {
            this.log.warn(
                `Error during startup reconciliation: ${formatErrorMessage(e)}`,
            );
        });

        // When watchatstart is disabled (e.g. store already populated from a previous run),
        // sweep stored containers to strip any image-inherited sensitive labels immediately.
        if (!this.configuration.watchatstart) {
            this.sanitizeStoredContainers().catch((e) => {
                this.log.warn(
                    `Error during startup label sanitization sweep: ${formatErrorMessage(e)}`,
                );
            });
        }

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
                while (currentReason && !this.isDeregistered && !isOneshot()) {
                    const passReason = currentReason;
                    await this.observeTagPolicyList((versions) =>
                        this.executeStoreReconciliation(passReason, versions),
                    );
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
        observedVersions: ReadonlyMap<string, symbol>,
    ): Promise<void> {
        try {
            const containersInStore =
                storeContainer.getContainers({
                    watcher: this.name,
                }) || [];
            const activeContainers = await this.dockerApi.listContainers({
                all: Boolean(this.configuration.watchall),
            });
            if (this.isDeregistered) {
                return;
            }
            const activeIds = new Set(
                (activeContainers || []).map(
                    (c: Dockerode.ContainerInfo & { id?: string }) =>
                        c.Id || c.id,
                ),
            );
            const storeIds = new Set(containersInStore.map((c) => c.id));
            await this.applyLiveTagFilters(
                activeContainers || [],
                storeIds,
                observedVersions,
            );

            // Prune dead containers from store that no longer exist in Docker
            const toPrune = containersInStore.filter(
                (c) =>
                    !activeIds.has(c.id) &&
                    !this.isTagPolicyStale(c.id, observedVersions.get(c.id)),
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
            const reconciledReports: ContainerReport[] = [];
            for (const containerId of toAddIds) {
                if (this.isDeregistered) {
                    return;
                }
                this.log.info(
                    `Reconciling active container ${containerId} missing from store during ${reason} reconciliation`,
                );
                const report = await this.reconcileContainer(containerId);
                if (report) {
                    reconciledReports.push(report);
                }
            }
            this.emitReconciledContainerReports(reconciledReports);
        } catch (e: unknown) {
            this.log.warn(
                `Failed ${reason} reconciliation of store containers: ${formatErrorMessage(e)}`,
            );
        }
    }

    /**
     * Sweep stored containers for this watcher and strip any image-inherited sensitive labels.
     * Ensures pre-existing store rows are cleaned immediately when watchatstart is disabled.
     */
    async sanitizeStoredContainers(): Promise<void> {
        if (isOneshot() || this.isDeregistered) {
            return;
        }
        const containersInStore =
            storeContainer.getContainers({
                watcher: this.name,
            }) || [];

        for (const stored of containersInStore) {
            if (this.isDeregistered) {
                return;
            }
            if (!hasSensitiveLabels(stored.labels)) {
                continue;
            }

            let rawLabels: Record<string, string> = stored.labels || {};
            let imageRef: string | undefined = stored.image?.id;

            if (
                this.dockerApi &&
                typeof this.dockerApi.getContainer === 'function'
            ) {
                try {
                    const containerInspect = await this.dockerApi
                        .getContainer(stored.id)
                        .inspect();
                    rawLabels =
                        containerInspect.Config?.Labels ||
                        (
                            containerInspect as Dockerode.ContainerInspectInfo & {
                                Labels?: Record<string, string>;
                            }
                        ).Labels ||
                        {};
                    imageRef =
                        getImmutableImageRef(containerInspect) || imageRef;
                } catch (e: unknown) {
                    const statusCode = (e as { statusCode?: number })
                        ?.statusCode;
                    if (statusCode === 404) {
                        continue;
                    }
                    this.log.debug(
                        `Unable to inspect stored container ${stored.name} (${stored.id}) during startup label sweep: ${formatErrorMessage(e)}`,
                    );
                }
            }

            const sanitized = await resolveSanitizedLabels({
                dockerApi: this.dockerApi,
                containerLabels: rawLabels,
                imageRef,
                cache: this.imageLabelCache,
                log: this.log,
                containerName: stored.name,
            });

            const toWatch = isContainerToWatch(
                sanitized.labels[wudWatch] || sanitized.labels['wud.watch'],
                this.configuration.watchbydefault,
                stored.name,
                sanitized.labels,
                this.configuration.exclude,
                this.configuration.include,
                this.log,
            );
            if (!toWatch) {
                this.log.info(
                    `Pruning container ${stored.name} (${stored.id}) from store after startup label sanitization`,
                );
                await this.pruneContainerFromStore(stored.id);
                continue;
            }

            const labelsChanged = !areLabelsEqual(
                stored.labels,
                sanitized.labels,
            );
            const source = sanitized.labels[wudVersionSource];
            const recheck =
                source !== undefined ||
                stored.labels?.[wudVersionSource] !== undefined;
            if (recheck) {
                // Older stores may have kept an unrecognized selector alongside default OCI values.
                await this.refreshStoredVersion(stored, source);
            }
            if (labelsChanged) {
                this.applySanitizedLabelsToStoredContainer(
                    stored,
                    sanitized.labels,
                );
            }
            if (labelsChanged || recheck) {
                storeContainer.updateContainer(stored);
            }
        }
    }

    private async refreshStoredVersion(container: Container, source?: string) {
        if (container.result) delete container.result.version;
        const id = container.image.id;
        delete container.image.version;
        if (!isImmutableSha256Ref(id)) return;
        try {
            const image = await this.dockerApi.getImage(id).inspect();
            if (image.Id === id)
                container.image.version = imageVersion(image, id, source);
        } catch {
            this.log.debug('Cannot verify stored image version');
        }
    }

    /**
     * Synchronize derived fields on a stored container after its sanitized labels change,
     * clearing stale fields when the corresponding labels are absent.
     */
    private applySanitizedLabelsToStoredContainer(
        containerFound: Container,
        sanitizedLabels: Record<string, string>,
    ): void {
        containerFound.labels = sanitizedLabels;
        containerFound.triggerInclude =
            sanitizedLabels[wudTriggerInclude] || undefined;
        containerFound.triggerExclude =
            sanitizedLabels[wudTriggerExclude] || undefined;
        containerFound.includeTags =
            sanitizedLabels[wudTagInclude] || undefined;
        containerFound.excludeTags =
            sanitizedLabels[wudTagExclude] || undefined;
        containerFound.transformTags =
            sanitizedLabels[wudTagTransform] || undefined;
        containerFound.linkTemplate =
            sanitizedLabels[wudLinkTemplate] || undefined;
        containerFound.displayIcon =
            sanitizedLabels[wudDisplayIcon] || 'mdi:docker';
        containerFound.displayName =
            sanitizedLabels[wudDisplayName] || containerFound.name;
        containerFound.stack =
            sanitizedLabels[wudStack] ||
            sanitizedLabels[dockerComposeProject] ||
            sanitizedLabels['com.docker.compose.project'] ||
            undefined;
        const delays = this.resolveContainerDelays(
            {
                delay:
                    sanitizedLabels[wudWatchDelay] ||
                    sanitizedLabels[wudTagDelay],
                delayPatch: sanitizedLabels[wudWatchDelayPatch],
                delayMinor: sanitizedLabels[wudWatchDelayMinor],
                delayMajor: sanitizedLabels[wudWatchDelayMajor],
                delayFrom: sanitizedLabels[wudWatchDelayFrom],
                delayStrategy: sanitizedLabels[wudWatchDelayStrategy],
            },
            this.configuration,
        );
        containerFound.delay = delays.delay;
        containerFound.delayPatch = delays.delayPatch;
        containerFound.delayMinor = delays.delayMinor;
        containerFound.delayMajor = delays.delayMajor;
        containerFound.delayFrom = delays.delayFrom;
        containerFound.delayStrategy = delays.delayStrategy;
        containerFound.changelogUrl = undefined;
        containerFound.upstreamUrl = undefined;
        containerFound.documentationUrl = undefined;
        if (containerFound.result) {
            delete containerFound.result.changelogUrl;
        }
        resolveContainerMetadata(containerFound);
    }

    /**
     * Remove a deleted or superseded container from the state store and emit removal events.
     */
    async pruneContainerFromStore(containerId: string): Promise<void> {
        const found = storeContainer.getContainer(containerId);
        if (found) {
            storeContainer.deleteContainer(containerId);
        }
        this.forgetTagPolicy(containerId);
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

        const observedVersion = this.tagPolicyVersions.get(containerId);
        const storedBeforeInspect = this.hasConfiguredTagFilters()
            ? storeContainer.getContainer(containerId)
            : undefined;
        let containerInspect: Dockerode.ContainerInspectInfo;
        try {
            containerInspect = await this.dockerApi
                .getContainer(containerId)
                .inspect();
        } catch (e: any) {
            this.log.debug(
                `Unable to inspect container id=[${containerId}] during reconcile: ${e.message}`,
            );
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        if (this.isContainerDestroyed(containerId)) {
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }
        const containerName = getContainerName(containerInspect);
        if (
            this.isTagPolicyStale(containerId, observedVersion) ||
            (storedBeforeInspect &&
                (this.usesCentralTagFilters(storedBeforeInspect) ||
                    getContainerTagFilters(
                        this.configuration.containertags,
                        containerName,
                    )) &&
                !storeContainer.getContainer(containerId))
        ) {
            return undefined;
        }

        const rawContainerLabels =
            containerInspect.Config?.Labels ||
            (
                containerInspect as Dockerode.ContainerInspectInfo & {
                    Labels?: Record<string, string>;
                }
            ).Labels ||
            {};

        if (
            containerName &&
            (ROLLBACK_ARCHIVE_REGEX.test(containerName) ||
                isDockerRecreateTempName(containerName) ||
                containerName === 'wud-self-update')
        ) {
            await this.pruneContainerFromStore(containerId);
            return undefined;
        }

        const sanitizedResult = await resolveSanitizedLabels({
            dockerApi: this.dockerApi,
            containerLabels: rawContainerLabels,
            imageRef: getImmutableImageRef(containerInspect),
            cache: this.imageLabelCache,
            log: this.log,
            containerName,
        });
        const containerLabels = sanitizedResult.labels;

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
                {
                    forceRefresh: options?.forceRefresh ?? true,
                    sanitizedLabels: containerLabels,
                },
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

        const containerReport = await this.checkContainer(containerWithImage);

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

        if (action !== 'start') {
            const eventLabels = dockerEvent.Actor?.Attributes || {};
            const wudWatchAttr =
                eventLabels[wudWatch] || eventLabels['wud.watch'];
            if (
                wudWatchAttr !== undefined &&
                wudWatchAttr.toLowerCase() === 'false'
            ) {
                return;
            }
        }

        if (action === 'start') {
            this.destroyedContainers.delete(containerId);
            const containerReport = await this.reconcileContainer(containerId);
            if (containerReport) {
                this.emitReconciledContainerReports([containerReport]);
            }
        } else {
            const storedBeforeRename =
                action === 'rename'
                    ? storeContainer.getContainer(containerId)
                    : undefined;
            const pendingRename =
                action === 'rename' &&
                ((storedBeforeRename &&
                    this.usesCentralTagFilters(storedBeforeRename)) ||
                    getContainerTagFilters(
                        this.configuration.containertags,
                        eventName,
                    ) ||
                    (!eventName && this.hasConfiguredTagFilters()))
                    ? Symbol()
                    : undefined;
            if (pendingRename) {
                this.tagPolicyVersions.set(containerId, pendingRename);
                this.pendingTagRenames.set(containerId, pendingRename);
            }
            const task = this.enqueueContainerTask(containerId, async () => {
                if (this.isContainerDestroyed(containerId)) {
                    return;
                }
                // Update container state in db if so
                try {
                    const observedVersion =
                        this.tagPolicyVersions.get(containerId);
                    const container = this.dockerApi.getContainer(containerId);
                    const containerInspect = await container.inspect();
                    const latestRename =
                        this.pendingTagRenames.get(containerId);
                    if (
                        (latestRename && latestRename !== pendingRename) ||
                        observedVersion !==
                            this.tagPolicyVersions.get(containerId)
                    ) {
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

                        const rawInspectLabels =
                            containerInspect.Config?.Labels ||
                            (
                                containerInspect as Dockerode.ContainerInspectInfo & {
                                    Labels?: Record<string, string>;
                                }
                            ).Labels;
                        const inspectLabels =
                            rawInspectLabels !== undefined
                                ? (
                                      await resolveSanitizedLabels({
                                          dockerApi: this.dockerApi,
                                          containerLabels: rawInspectLabels,
                                          imageRef:
                                              getImmutableImageRef(
                                                  containerInspect,
                                              ),
                                          cache: this.imageLabelCache,
                                          log: this.log,
                                          containerName:
                                              newName || containerFound.name,
                                      })
                                  ).labels
                                : undefined;
                        const explicitDisplayName =
                            inspectLabels?.[wudDisplayName] ||
                            (inspectLabels === undefined
                                ? containerFound.labels?.[wudDisplayName]
                                : undefined);

                        if (newName && oldName !== newName) {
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

                        const hasCentralTagFilters =
                            hadCentralTagFilters ||
                            Boolean(
                                getContainerTagFilters(
                                    this.configuration.containertags,
                                    containerFound.name,
                                ),
                            );
                        const labelsChanged =
                            inspectLabels != null &&
                            ((hasCentralTagFilters && !containerFound.labels) ||
                                !areLabelsEqual(
                                    containerFound.labels,
                                    inspectLabels,
                                ));
                        if (labelsChanged) {
                            await this.applyContainerLabels(
                                containerFound,
                                inspectLabels,
                            );
                            isUpdated = true;
                        }

                        if (labelsChanged || hasCentralTagFilters) {
                            const filtersChanged = this.refreshStoredTagFilters(
                                containerFound,
                                inspectLabels ?? containerFound.labels,
                                hasCentralTagFilters,
                            );
                            isUpdated = filtersChanged || isUpdated;
                            if (
                                hasCentralTagFilters &&
                                (filtersChanged ||
                                    oldName !== containerFound.name)
                            ) {
                                this.tagPolicyVersions.set(
                                    containerId,
                                    Symbol(),
                                );
                            }
                        }

                        if (isUpdated) {
                            if (labelsChanged && hasCentralTagFilters) {
                                storeContainer.updateContainer(containerFound, {
                                    refreshLabels: true,
                                });
                            } else {
                                storeContainer.updateContainer(containerFound);
                            }
                        }
                    } else if (action === 'rename') {
                        // This task owns the rename and can now reconcile the inspected ID.
                        if (pendingRename) {
                            this.pendingTagRenames.delete(containerId);
                        }
                        const containerReport =
                            await this.runReconcileContainer(containerId);
                        if (containerReport) {
                            this.emitReconciledContainerReports([
                                containerReport,
                            ]);
                        }
                    }
                } catch (e: any) {
                    this.log.debug(
                        `Unable to get container details for container id=[${containerId}] (${e.message})`,
                    );
                }
            });
            try {
                await task;
            } finally {
                if (
                    pendingRename &&
                    this.pendingTagRenames.get(containerId) === pendingRename
                ) {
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

        const scan = startOperation();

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
                    !(
                        this.isContainerDestroyed(container.id) &&
                        this.usesCentralTagFilters(container)
                    ) &&
                    !this.pendingTagRenames.has(container.id) &&
                    !this.hasDifferentTagPolicy(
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
            scan.done();
        }
    }

    /**
     * Watch a Container.
     */
    protected async checkContainer(container: Container) {
        const abortReport = (report: ContainerReport): ContainerReport => {
            this.abortedContainerReports.add(report);
            return report;
        };
        const discardedReport = (): ContainerReport => ({
            container: {
                ...container,
                result: undefined,
                updateAvailable: false,
                updateKind: { kind: 'unknown' },
            },
            changed: false,
        });
        if (
            this.isContainerDestroyed(container.id) &&
            this.usesCentralTagFilters(container)
        ) {
            return abortReport(discardedReport());
        }
        const observedVersion = this.tagPolicyVersions.get(container.id);
        const before = this.getLatestTagPolicyContainer(container);
        const inspected = this.inspectedTagPolicies.has(container);
        if (
            this.pendingTagRenames.has(container.id) ||
            (inspected
                ? this.inspectedTagPolicies.get(container) !== observedVersion
                : this.hasDifferentTagPolicy(container, before))
        ) {
            return abortReport({
                container: before ?? container,
                changed: false,
            });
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
            if (
                this.isContainerDestroyed(container.id) &&
                this.usesCentralTagFilters(container)
            ) {
                return abortReport(discardedReport());
            }
            const latest = this.getLatestTagPolicyContainer(container);
            if (
                this.isTagPolicyStale(container.id, observedVersion) ||
                (before && !latest && this.usesCentralTagFilters(before)) ||
                this.hasDifferentTagPolicy(before ?? container, latest)
            ) {
                return abortReport({
                    container: latest ?? container,
                    changed: false,
                });
            }
            if (this.hasDifferentTagPolicy(container, latest)) {
                this.tagPolicyVersions.set(container.id, Symbol());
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
            return abortReport({
                container: containerWithResult,
                changed: false,
            });
        }
    }

    /**
     * Get all containers to watch.
     */
    async getContainers(): Promise<Container[]> {
        return this.observeTagPolicyList((versions) =>
            this.getContainersForWatch(versions),
        );
    }

    private async getContainersForWatch(
        observedVersions: ReadonlyMap<string, symbol>,
    ): Promise<Container[]> {
        const listContainersOptions: Dockerode.ContainerListOptions = {};
        if (this.configuration.watchall) {
            listContainersOptions.all = true;
        }
        const containers = await this.dockerApi.listContainers(
            listContainersOptions,
        );
        // Sanitize labels against immutable image labels before evaluating watch rules
        const containerPromises = (containers || []).map(async (container) => {
            if (
                this.isContainerDestroyed(container.Id) &&
                getContainerTagFilters(
                    this.configuration.containertags,
                    this.getContainerName(container),
                )
            ) {
                return undefined;
            }
            if (
                !isOneshot() &&
                this.isTagPolicyStale(
                    container.Id,
                    observedVersions.get(container.Id),
                )
            ) {
                return storeContainer.getContainer(container.Id);
            }
            const rawLabels =
                container.Labels ||
                (
                    container as Dockerode.ContainerInfo & {
                        labels?: Record<string, string>;
                    }
                ).labels ||
                {};
            const sanitized = await resolveSanitizedLabels({
                dockerApi: this.dockerApi,
                containerLabels: rawLabels,
                imageRef: getImmutableImageRef(container),
                cache: this.imageLabelCache,
                log: this.log,
                containerName: this.getContainerName(container),
            });
            const sanitizedLabels = sanitized.labels;
            if (
                !isOneshot() &&
                this.isTagPolicyStale(
                    container.Id,
                    observedVersions.get(container.Id),
                )
            ) {
                return storeContainer.getContainer(container.Id);
            }
            if (
                !isContainerToWatch(
                    sanitizedLabels[wudWatch],
                    this.configuration.watchbydefault,
                    this.getContainerName(container),
                    sanitizedLabels,
                    this.configuration.exclude,
                    this.configuration.include,
                    this.log,
                )
            ) {
                return undefined;
            }
            return this.addImageDetailsToContainer(
                container,
                sanitizedLabels[wudTagInclude],
                sanitizedLabels[wudTagExclude],
                sanitizedLabels[wudTagTransform],
                sanitizedLabels[wudLinkTemplate],
                sanitizedLabels[wudDisplayName],
                sanitizedLabels[wudDisplayIcon],
                sanitizedLabels[wudTriggerInclude],
                sanitizedLabels[wudTriggerExclude],
                { sanitizedLabels },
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
        const containersWithImage = (
            await Promise.all(containerPromises)
        ).filter((result) => !(result instanceof Error));

        // Return containers to process
        const containersToReturn = containersWithImage.filter(
            (imagePromise) => imagePromise !== undefined,
        );

        // Prune old containers from the store (never in one-shot mode:
        // the store is not initialized and there is no previous state)
        if (!isOneshot()) {
            try {
                const containersFromTheStore = storeContainer.getContainers({
                    watcher: this.name,
                });
                const pruned = pruneOldContainers(
                    containersToReturn,
                    containersFromTheStore.filter(
                        ({ id }) =>
                            !this.isTagPolicyStale(
                                id,
                                observedVersions.get(id),
                            ),
                    ),
                );
                for (const { id } of pruned) {
                    this.forgetTagPolicy(id);
                }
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
        const source = prepareVersionSource(container);
        const selectVersion = source !== undefined;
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
            let candidateRemoteDigest: RegistryManifest | undefined;
            if (tagsCandidates.length > 0) {
                try {
                    const resolution = await resolveCandidateUpdate({
                        registryProvider,
                        container: lookupContainer,
                        tagsCandidates,
                        result,
                        logContainer,
                        selectVersion,
                        maxCandidates: this.configuration.delaymaxcandidates,
                    });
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
                        logContainer.debug(this.errorForRegistryLog(e));
                    }
                    if (!watchDigest) {
                        throw new Error(
                            `Failed to resolve candidate tags (${errorDetail})`,
                            { cause: e },
                        );
                    }
                }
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
                                undefined,
                                selectVersion,
                                { compareInstalled: !candidateTag },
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
                            logContainer.debug(this.errorForRegistryLog(e));
                        }
                        throw new Error(
                            `Failed to fetch remote image manifest (${errorDetail})`,
                            { cause: e },
                        );
                    }
                }

                if (remoteDigest?.digest) {
                    result.digest = remoteDigest.digest;
                    result.created = remoteDigest.created ?? result.created;
                    if (remoteDigest.indexDigest) {
                        result.indexDigest = remoteDigest.indexDigest;
                    }
                }

                let installedDigest: RegistryManifest | undefined;
                if (remoteDigest?.version !== 1) {
                    const localResolution = await resolveLocalManifestDigest(
                        registryProvider,
                        container,
                        imageToGetDigestFrom,
                        remoteDigest,
                        result,
                        candidateTag,
                        logContainer,
                        source === tagSemverSource,
                    );
                    if (!localResolution.resolved) {
                        return result;
                    }
                    if (source === tagSemverSource) {
                        const installed = localResolution.installedDigest;
                        const config = installed?.versionTarget?.config;
                        const id = container.image.id;
                        if (
                            isImmutableSha256Ref(id) &&
                            (!config ||
                                config.digest === id ||
                                installed.digest === id)
                        )
                            installedDigest = installed;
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
                    installedDigest,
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
        options?: {
            forceRefresh?: boolean;
            sanitizedLabels?: Record<string, string>;
        },
    ): Promise<Container | undefined> {
        const containerId = container.Id || container.id;
        if (
            this.isContainerDestroyed(containerId) &&
            getContainerTagFilters(
                this.configuration.containertags,
                this.getContainerName(container),
            )
        ) {
            return undefined;
        }
        const rawContainerLabels: Record<string, string> =
            container.Config?.Labels ||
            container.Labels ||
            container.labels ||
            {};
        let containerLabels: Record<string, string>;
        if (options?.sanitizedLabels !== undefined) {
            containerLabels = options.sanitizedLabels;
        } else {
            const sanitized = await resolveSanitizedLabels({
                dockerApi: this.dockerApi,
                containerLabels: rawContainerLabels,
                imageRef: getImmutableImageRef(container),
                cache: this.imageLabelCache,
                log: this.log,
                containerName: getContainerName(container),
            });
            containerLabels = sanitized.labels;
            if (sanitized.strippedKeys.length > 0) {
                const strippedSet = new Set(sanitized.strippedKeys);
                const clearIfStripped = (
                    arg: string | undefined,
                    key: string,
                ): string | undefined =>
                    arg !== undefined &&
                    strippedSet.has(key) &&
                    rawContainerLabels[key] === arg &&
                    containerLabels[key] === undefined
                        ? undefined
                        : arg;
                includeTags = clearIfStripped(includeTags, wudTagInclude);
                excludeTags = clearIfStripped(excludeTags, wudTagExclude);
                transformTags = clearIfStripped(transformTags, wudTagTransform);
                linkTemplate = clearIfStripped(linkTemplate, wudLinkTemplate);
                displayName = clearIfStripped(displayName, wudDisplayName);
                displayIcon = clearIfStripped(displayIcon, wudDisplayIcon);
                triggerInclude = clearIfStripped(
                    triggerInclude,
                    wudTriggerInclude,
                );
                triggerExclude = clearIfStripped(
                    triggerExclude,
                    wudTriggerExclude,
                );
            }
        }
        const effectiveTransformTags =
            transformTags ?? containerLabels[wudTagTransform];
        const source = containerLabels[wudVersionSource];
        const stack =
            containerLabels[wudStack] ||
            containerLabels[dockerComposeProject] ||
            containerLabels['com.docker.compose.project'] ||
            undefined;
        const {
            delay,
            delayPatch,
            delayMinor,
            delayMajor,
            delayFrom,
            delayStrategy,
        } = this.resolveContainerDelays(
            {
                delay:
                    containerLabels[wudWatchDelay] ||
                    containerLabels[wudTagDelay],
                delayPatch: containerLabels[wudWatchDelayPatch],
                delayMinor: containerLabels[wudWatchDelayMinor],
                delayMajor: containerLabels[wudWatchDelayMajor],
                delayFrom: containerLabels[wudWatchDelayFrom],
                delayStrategy: containerLabels[wudWatchDelayStrategy],
            },
            this.configuration,
        );

        // Is container already in store? just return it :)
        // One-shot mode: never read from the store (not initialized).
        // stack/delay are never re-read from a previous state.
        const containerInStore = isOneshot()
            ? undefined
            : storeContainer.getContainer(containerId);
        const observedVersion = this.tagPolicyVersions.get(containerId);
        if (
            !options?.forceRefresh &&
            containerInStore &&
            this.pendingTagRenames.has(containerId)
        ) {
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
                options?.sanitizedLabels !== undefined ||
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
            } else if (
                labelsProvided &&
                (source !== containerInStore.labels?.[wudVersionSource] ||
                    (source !== undefined &&
                        getImmutableImageRef(container) !==
                            containerInStore.image.id))
            ) {
                discardStoredResult = true;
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
                if (labelsProvided) {
                    if (containerInStore.stack !== stack) {
                        containerInStore.stack = stack;
                        isUpdated = true;
                    }
                    if (containerInStore.delay !== delay) {
                        containerInStore.delay = delay;
                        isUpdated = true;
                    }
                    if (containerInStore.delayPatch !== delayPatch) {
                        containerInStore.delayPatch = delayPatch;
                        isUpdated = true;
                    }
                    if (containerInStore.delayMinor !== delayMinor) {
                        containerInStore.delayMinor = delayMinor;
                        isUpdated = true;
                    }
                    if (containerInStore.delayMajor !== delayMajor) {
                        containerInStore.delayMajor = delayMajor;
                        isUpdated = true;
                    }
                } else {
                    if (stack && !containerInStore.stack) {
                        containerInStore.stack = stack;
                        isUpdated = true;
                    }
                    if (delay && containerInStore.delay !== delay) {
                        containerInStore.delay = delay;
                        isUpdated = true;
                    }
                    if (
                        delayPatch !== undefined &&
                        containerInStore.delayPatch !== delayPatch
                    ) {
                        containerInStore.delayPatch = delayPatch;
                        isUpdated = true;
                    }
                    if (
                        delayMinor !== undefined &&
                        containerInStore.delayMinor !== delayMinor
                    ) {
                        containerInStore.delayMinor = delayMinor;
                        isUpdated = true;
                    }
                    if (
                        delayMajor !== undefined &&
                        containerInStore.delayMajor !== delayMajor
                    ) {
                        containerInStore.delayMajor = delayMajor;
                        isUpdated = true;
                    }
                }
                if (containerInStore.delayFrom !== delayFrom) {
                    containerInStore.delayFrom = delayFrom;
                    isUpdated = true;
                }
                if (containerInStore.delayStrategy !== delayStrategy) {
                    containerInStore.delayStrategy = delayStrategy;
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
                        this.tagPolicyVersions.set(containerId, Symbol());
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

                const configuredFilters = getContainerTagFilters(
                    this.configuration.containertags,
                    containerInStore.name,
                );
                const refreshLabels = Boolean(
                    (configuredFilters || hadCentralTagFilters) &&
                    labelsProvided &&
                    (!containerInStore.labels ||
                        !areLabelsEqual(
                            containerInStore.labels,
                            containerLabels,
                        )),
                );
                if (refreshLabels) {
                    await this.applyContainerLabels(
                        containerInStore,
                        containerLabels,
                    );
                    isUpdated = true;
                } else if (labelsProvided) {
                    if (
                        !areLabelsEqual(
                            containerInStore.labels,
                            containerLabels,
                        )
                    ) {
                        const prevDocUrl = containerInStore.documentationUrl;
                        const prevUpstreamUrl = containerInStore.upstreamUrl;
                        const prevChangelogUrl = containerInStore.changelogUrl;
                        containerInStore.labels = containerLabels;
                        containerInStore.linkTemplate =
                            linkTemplate ??
                            (containerLabels[wudLinkTemplate] || undefined);
                        containerInStore.changelogUrl =
                            containerLabels[wudLinkChangelog] || undefined;
                        containerInStore.upstreamUrl =
                            containerLabels[wudLinkUpstream] || undefined;
                        containerInStore.documentationUrl =
                            containerLabels[wudLinkDoc] || undefined;
                        if (
                            !containerInStore.linkTemplate &&
                            containerInStore.link !== undefined &&
                            (containerInStore.link === prevDocUrl ||
                                containerInStore.link === prevUpstreamUrl ||
                                containerInStore.link === prevChangelogUrl)
                        ) {
                            delete containerInStore.link;
                        }
                        if (containerInStore.result) {
                            delete containerInStore.result.changelogUrl;
                        }
                        resolveContainerMetadata(containerInStore);
                        isUpdated = true;
                    }
                }

                const effectiveTriggerInclude =
                    triggerInclude ??
                    (refreshLabels
                        ? containerInStore.triggerInclude
                        : undefined);
                const effectiveTriggerExclude =
                    triggerExclude ??
                    (refreshLabels
                        ? containerInStore.triggerExclude
                        : undefined);
                if (
                    effectiveTriggerInclude !== containerInStore.triggerInclude
                ) {
                    containerInStore.triggerInclude = effectiveTriggerInclude;
                    isUpdated = true;
                }

                if (
                    effectiveTriggerExclude !== containerInStore.triggerExclude
                ) {
                    containerInStore.triggerExclude = effectiveTriggerExclude;
                    isUpdated = true;
                }

                const {
                    includeTags: effectiveIncludeTags,
                    excludeTags: effectiveExcludeTags,
                } = resolveContainerTagFilters(
                    configuredFilters,
                    labelsProvided
                        ? containerLabels
                        : (containerInStore.labels ?? {}),
                    includeTags,
                    excludeTags,
                );
                if (
                    (configuredFilters || hadCentralTagFilters) &&
                    (effectiveIncludeTags !== containerInStore.includeTags ||
                        effectiveExcludeTags !== containerInStore.excludeTags)
                ) {
                    this.tagPolicyVersions.set(containerId, Symbol());
                }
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

                const effectiveLinkTemplate =
                    linkTemplate ??
                    (refreshLabels ? containerInStore.linkTemplate : undefined);
                if (effectiveLinkTemplate !== containerInStore.linkTemplate) {
                    containerInStore.linkTemplate = effectiveLinkTemplate;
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
                } else if (
                    labelsProvided &&
                    !effectiveDisplayIcon &&
                    containerInStore.displayIcon !== 'mdi:docker'
                ) {
                    containerInStore.displayIcon = 'mdi:docker';
                    isUpdated = true;
                }

                if (labelsProvided) {
                    if (containerInStore.stack !== stack) {
                        containerInStore.stack = stack;
                        isUpdated = true;
                    }
                    if (containerInStore.delay !== delay) {
                        containerInStore.delay = delay;
                        isUpdated = true;
                    }
                    if (containerInStore.delayPatch !== delayPatch) {
                        containerInStore.delayPatch = delayPatch;
                        isUpdated = true;
                    }
                    if (containerInStore.delayMinor !== delayMinor) {
                        containerInStore.delayMinor = delayMinor;
                        isUpdated = true;
                    }
                    if (containerInStore.delayMajor !== delayMajor) {
                        containerInStore.delayMajor = delayMajor;
                        isUpdated = true;
                    }
                } else {
                    if (stack && containerInStore.stack !== stack) {
                        containerInStore.stack = stack;
                        isUpdated = true;
                    }
                    if (delay && containerInStore.delay !== delay) {
                        containerInStore.delay = delay;
                        isUpdated = true;
                    }
                    if (
                        delayPatch !== undefined &&
                        containerInStore.delayPatch !== delayPatch
                    ) {
                        containerInStore.delayPatch = delayPatch;
                        isUpdated = true;
                    }
                    if (
                        delayMinor !== undefined &&
                        containerInStore.delayMinor !== delayMinor
                    ) {
                        containerInStore.delayMinor = delayMinor;
                        isUpdated = true;
                    }
                    if (
                        delayMajor !== undefined &&
                        containerInStore.delayMajor !== delayMajor
                    ) {
                        containerInStore.delayMajor = delayMajor;
                        isUpdated = true;
                    }
                }
                if (containerInStore.delayFrom !== delayFrom) {
                    containerInStore.delayFrom = delayFrom;
                    isUpdated = true;
                }
                if (containerInStore.delayStrategy !== delayStrategy) {
                    containerInStore.delayStrategy = delayStrategy;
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
                    if (refreshLabels) {
                        this.tagPolicyVersions.set(containerId, Symbol());
                        return storeContainer.updateContainer(
                            containerInStore,
                            { refreshLabels: true },
                        );
                    }
                    return storeContainer.updateContainer(containerInStore);
                }
                return containerInStore;
            }
        }

        // Get container image details (prefer immutable ImageID over mutable tag)
        const imageRefToInspect =
            getImmutableImageRef(container) || container.Image;
        const image = await this.dockerApi
            .getImage(imageRefToInspect)
            .inspect();
        const containerName = getContainerName(container);
        const hasTagPolicy =
            getContainerTagFilters(
                this.configuration.containertags,
                containerName,
            ) ||
            (containerInStore && this.usesCentralTagFilters(containerInStore));
        if (this.isContainerDestroyed(containerId) && hasTagPolicy) {
            return undefined;
        }
        if (!isOneshot()) {
            if (this.tagPolicyVersions.get(containerId) !== observedVersion) {
                return storeContainer.getContainer(containerId);
            }
            if (
                containerInStore &&
                hasTagPolicy &&
                !storeContainer.getContainer(containerId)
            ) {
                return undefined;
            }
        }

        // Get useful properties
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
        const version = imageVersion(image, imageRefToInspect, source);
        const revision = imageRevision(image);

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
                    return undefined;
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
            delayPatch,
            delayMinor,
            delayMajor,
            delayFrom,
            delayStrategy,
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
                revision,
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
        if (options?.forceRefresh) {
            this.inspectedTagPolicies.set(normalized, observedVersion);
            return normalized;
        }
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
                this.tagPolicyVersions.set(containerId, Symbol());
                return storeContainer.updateContainer(normalized);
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
            // Evaluate the stored container: the store carries state the
            // watcher does not compute, such as the first detection time.
            const isUpdateAvailable = Boolean(
                containerReport.container.updateAvailable,
            );
            const transitionedOutOfCooldown = hasTransitionedOutOfCooldown(
                containerInDb,
                containerReport.container,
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
