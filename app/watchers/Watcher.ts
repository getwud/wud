import cron from 'node-cron';
import type Joi from 'joi';
import type { Logger } from 'pino';
import { cronExpressionSchema } from './cron';
import { isHttpError } from '../http/client';
import Component, { ComponentConfiguration } from '../registry/Component';
import {
    Container,
    ContainerDelayFrom,
    ContainerDelayStrategy,
    ContainerResult,
    CONTAINER_DELAY_FROM,
    CONTAINER_DELAY_STRATEGIES,
    fullName,
    hasTransitionedOutOfCooldown,
    parseDelayFrom,
    parseDelayStrategy,
    parseDurationMs,
    validate as validateContainer,
} from '../model/container';
import { isOneshot } from '../runtime/mode';
import * as event from '../event';
import * as storeContainer from '../store/container';
import { getRegistries, getRegistry } from '../registry';
import { findRegistryProvider } from '../registries/registryProvider';
import type Registry from '../registries/Registry';
import {
    isNonContainerArtifactError,
    type RegistryManifest,
} from '../registries/Registry';
import { getWatchContainerGauge } from '../prometheus/watcher';
import { resolveCandidateUpdate } from './candidateResolution';
import { prepareVersionSource, resolveDigestConfig } from './imageConfig';
import { resolveLocalManifestDigest } from './localManifestDigest';
import { getTagCandidates, type TagCandidateLogger } from './tagCandidates';

export const DEFAULT_DELAY_MAX_CANDIDATES = 20;
export const MAX_DELAY_MAX_CANDIDATES = 100;
export const START_WATCHER_DELAY_MS = 1000;

export interface DelayConfiguration {
    delay?: string;
    delaypatch?: string;
    delayminor?: string;
    delaymajor?: string;
    delayfrom?: string;
    delaystrategy?: string;
    delaymaxcandidates?: number;
}

export interface CommonWatcherConfiguration
    extends ComponentConfiguration, DelayConfiguration {
    cron: string;
    jitter: number;
    watchbydefault: boolean;
    watchdigestdefault?: boolean;
    watchatstart: boolean;
}

export interface ScheduleWatchCronOptions {
    storeEmpty?: boolean;
}

export interface WatchDigestResolutionOptions {
    watchDigestLabel?: string;
    isSemver?: boolean;
    registryProvider?: Registry;
    registryUrl?: string;
    imageName?: string;
    centralOverride?: boolean;
    upstreamTracked?: boolean;
}

export interface ContainerDelayLabels {
    delay?: string;
    delayPatch?: string;
    delayMinor?: string;
    delayMajor?: string;
    delayFrom?: string;
    delayStrategy?: string;
}

export interface ResolvedContainerDelays {
    delay?: string;
    delayPatch?: string;
    delayMinor?: string;
    delayMajor?: string;
    delayFrom?: ContainerDelayFrom;
    delayStrategy?: ContainerDelayStrategy;
}

/**
 * Shared Joi schema keys for watcher-level cool-down configuration.
 * `delay` stays permissive for 100% backward compatibility, while the new
 * per-SemVer-kind options (`delaypatch`, `delayminor`, `delaymajor`) validate
 * duration strings via `parseDurationMs`.
 */
export function createDelayConfigurationSchema(joiInstance: typeof Joi) {
    const durationSchema = joiInstance
        .string()
        .trim()
        .custom((value: string, helpers: Joi.CustomHelpers) => {
            if (parseDurationMs(value) === undefined) {
                return helpers.error('any.invalid');
            }
            return value;
        })
        .optional();

    return {
        delay: joiInstance.string().optional(),
        delaypatch: durationSchema,
        delayminor: durationSchema,
        delaymajor: durationSchema,
        delayfrom: joiInstance
            .string()
            .lowercase()
            .valid(...CONTAINER_DELAY_FROM)
            .optional(),
        delaystrategy: joiInstance
            .string()
            .lowercase()
            .valid(...CONTAINER_DELAY_STRATEGIES)
            .optional(),
        delaymaxcandidates: joiInstance
            .number()
            .integer()
            .min(1)
            .max(MAX_DELAY_MAX_CANDIDATES)
            .optional(),
    };
}

/**
 * Shared Joi schema keys common to all watchers (cron, jitter, watch defaults,
 * watchatstart, and cool-down delay options).
 */
export function createCommonWatcherSchema(joiInstance: typeof Joi) {
    return {
        cron: cronExpressionSchema().default('0 * * * *'),
        jitter: joiInstance.number().integer().min(0).default(60000),
        watchbydefault: joiInstance.boolean().default(true),
        watchdigestdefault: joiInstance.boolean().optional(),
        watchatstart: joiInstance.boolean().default(true),
        ...createDelayConfigurationSchema(joiInstance),
    };
}

/**
 * Return containers present in the store that are no longer discovered.
 */
export function getOldContainers(
    newContainers: Container[],
    containersFromTheStore: Container[],
): Container[] {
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
 * Delete containers that are no longer discovered from the store.
 */
export function pruneOldContainers(
    newContainers: Container[],
    containersFromTheStore: Container[],
    onPrune?: (container: Container) => void,
): Container[] {
    const containersToRemove = getOldContainers(
        newContainers,
        containersFromTheStore,
    );
    containersToRemove.forEach((containerToRemove) => {
        onPrune?.(containerToRemove);
        storeContainer.deleteContainer(containerToRemove.id);
    });
    return containersToRemove;
}

export interface ReconcileOptions {
    /** Previous container ID that was superseded or replaced */
    oldContainerId?: string;
    /** Force image inspection even if record exists in store */
    forceRefresh?: boolean;
}

export interface ContainerReport {
    container: Container;
    changed: boolean;
    /** True when this check failed while the previous one did not. */
    errorChanged?: boolean;
}

export interface StoredContainerFieldUpdates {
    watcher?: string;
    resolveRegistryAlias?: boolean;
    includeTags?: string;
    excludeTags?: string;
    transformTags?: string;
    linkTemplate?: string;
    displayName?: string;
    displayIcon?: string;
    triggerInclude?: string;
    triggerExclude?: string;
    stack?: string;
    delay?: string;
    delayPatch?: string;
    delayMinor?: string;
    delayMajor?: string;
    delayFrom?: ContainerDelayFrom;
    delayStrategy?: ContainerDelayStrategy;
    watchDigest?: boolean;
    isSemver?: boolean;
    imageVersion?: string;
}

/**
 * Watcher abstract class.
 */
abstract class Watcher extends Component {
    public configuration: CommonWatcherConfiguration =
        {} as CommonWatcherConfiguration;
    public watchCron?: ReturnType<typeof cron.schedule>;
    public watchCronTimeout?: ReturnType<typeof setTimeout>;
    protected isWatching = false;

    /** HTTP errors carry response metadata; never serialize raw objects to a watcher log. */
    protected errorForRegistryLog(error: unknown) {
        if (isHttpError(error)) {
            return `Registry request failed (HTTP ${error.status})`;
        }
        return error;
    }

    /**
     * Schedule the periodic watch cron job and optional startup watch.
     * Returns false when running in one-shot mode (nothing scheduled).
     */
    protected scheduleWatchCron(options?: ScheduleWatchCronOptions): boolean {
        if (isOneshot()) {
            this.log.info(
                'One-shot mode: cron and watch at start are disabled',
            );
            return false;
        }

        this.log.info(`Cron scheduled (${this.configuration.cron})`);
        this.watchCron = cron.schedule(
            this.configuration.cron,
            () => this.watchFromCron(),
            { maxRandomDelay: this.configuration.jitter },
        );

        const storeEmpty =
            options?.storeEmpty ?? storeContainer.getContainers().length === 0;
        this.configuration.watchatstart =
            this.configuration.watchatstart && storeEmpty;

        if (this.configuration.watchatstart) {
            this.watchCronTimeout = setTimeout(
                this.watchFromCron.bind(this),
                START_WATCHER_DELAY_MS,
            );
        }
        return true;
    }

    /**
     * Stop the scheduled watch cron job and clear any pending startup timer.
     */
    protected stopWatchCron(): void {
        if (this.watchCron) {
            this.watchCron.stop();
            delete this.watchCron;
        }
        if (this.watchCronTimeout) {
            clearTimeout(this.watchCronTimeout);
            this.watchCronTimeout = undefined;
        }
    }

    /**
     * Deregister the watcher component.
     */
    async deregisterComponent(): Promise<void> {
        this.stopWatchCron();
    }

    /**
     * Watch containers (called by cron scheduled tasks).
     */
    async watchFromCron(): Promise<ContainerReport[]> {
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
            const containerReports = await this.watch();

            const total = containerReports.length;
            const updates = containerReports.filter(
                (r) => r.container.updateAvailable,
            ).length;
            const errors = containerReports.filter(
                (r) => r.container.error !== undefined,
            ).length;

            if (this.log && typeof this.log.info === 'function') {
                this.log.info(
                    `Cron finished (${total} containers watched, ${errors} errors, ${updates} available updates)`,
                );
            }
            return containerReports;
        } finally {
            this.isWatching = false;
        }
    }

    protected formatWatchError(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }

    protected filterWatchReports(
        reports: ContainerReport[],
    ): ContainerReport[] {
        return reports;
    }

    protected afterWatchReports(_containers: Container[]): void {
        void _containers;
    }

    /**
     * Watch main method.
     */
    async watch(): Promise<ContainerReport[]> {
        let containers: Container[] = [];

        event.emitWatcherStart(this);

        try {
            containers = await this.getContainers();
        } catch (e: unknown) {
            this.log.warn(
                `Error when trying to get the list of containers to watch (${this.formatWatchError(e)})`,
            );
            if (this.log && typeof this.log.debug === 'function') {
                this.log.debug(e);
            }
        }

        try {
            const containerReports =
                await this.processWatchContainers(containers);
            const filteredReports = this.filterWatchReports(containerReports);
            event.emitContainerReports(filteredReports);
            this.afterWatchReports(containers);
            return filteredReports;
        } catch (e: unknown) {
            this.log.warn(
                `Error when processing some containers (${this.formatWatchError(e)})`,
            );
            if (this.log && typeof this.log.debug === 'function') {
                this.log.debug(e);
            }
            return [];
        } finally {
            event.emitWatcherStop(this);
        }
    }

    abstract getContainers(): Promise<Container[]>;

    protected getLookupContainer(container: Container): Container {
        return container;
    }

    protected getVersionSelectionMode(
        source: string | undefined,
    ): boolean | 'single-platform' {
        return source !== undefined ? 'single-platform' : false;
    }

    protected getLocalVersionSelectionMode(
        _source: string | undefined,
        selectVersion: boolean | 'single-platform',
    ): boolean | 'single-platform' {
        return selectVersion;
    }

    protected resolveRegistryForLookup(
        registryName: string,
    ): Registry | undefined {
        try {
            return getRegistry(registryName);
        } catch {
            throw new Error(`Unsupported registry (${registryName})`);
        }
    }

    protected getWatchDigestLabel(_container: Container): string | undefined {
        void _container;
        return undefined;
    }

    protected resolveContainerWatchDigest(
        container: Container,
        lookupImage: Container['image'],
        registryProvider: Registry,
    ): boolean {
        return this.resolveWatchDigest({
            watchDigestLabel: this.getWatchDigestLabel(container),
            isSemver: container.image.tag.semver,
            registryProvider,
            imageName: lookupImage.name,
        });
    }

    protected isInstalledImageCurrent(
        _container: Container,
        _selectVersion: boolean | 'single-platform',
    ): boolean {
        void _container;
        void _selectVersion;
        return true;
    }

    protected resolveInstalledDigestForConfig(
        _container: Container,
        installedDigest: RegistryManifest | undefined,
        remoteDigest: RegistryManifest | undefined,
        _source: string | undefined,
        currentImage: boolean,
    ): RegistryManifest | undefined {
        return currentImage ? (installedDigest ?? remoteDigest) : undefined;
    }

    protected async resolveLegacyV1Digest(
        container: Container,
        _logContainer: Logger,
    ): Promise<string | undefined> {
        void _logContainer;
        return container.image.digest.repo;
    }

    protected getTagCandidates(
        container: Container,
        tags: string[],
        logContainer: TagCandidateLogger,
    ): string[] {
        return getTagCandidates(container, tags, logContainer);
    }

    /**
     * Find a new version for a container using the shared WUD registry pipeline.
     */
    async findNewVersion(
        container: Container,
        logContainer: Logger = this.log.child({
            container: fullName(container),
        }) as Logger,
    ): Promise<ContainerResult> {
        const lookupContainer = this.getLookupContainer(container);
        const lookupImage = lookupContainer.image;
        const source = prepareVersionSource(container);
        const selectVersion = this.getVersionSelectionMode(source);
        const result: ContainerResult = { tag: lookupImage.tag.value };
        const registryProvider = this.resolveRegistryForLookup(
            lookupImage.registry.name,
        );
        if (!registryProvider) {
            logContainer.error(
                `Unsupported registry (${lookupImage.registry.name})`,
            );
            return result;
        }

        if (container.image.upstream) {
            logContainer.debug(
                `Looking up upstream image ${lookupImage.name}:${lookupImage.tag.value} on registry ${lookupImage.registry.name} (declared by ${container.image.upstream.source === 'oci' ? 'OCI base image annotation' : 'label'})`,
            );
        }

        const watchDigest = this.resolveContainerWatchDigest(
            container,
            lookupImage,
            registryProvider,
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

        let tags: string[] = [];
        if (container.image.tag.semver || container.includeTags) {
            try {
                tags = await registryProvider.getTags(lookupImage);
            } catch (e: unknown) {
                const errorDetail = this.formatWatchError(e);
                logContainer.warn(
                    `Failed to fetch tags for image ${lookupImage.name} from registry ${lookupImage.registry.name} (${errorDetail})`,
                );
                if (logContainer && typeof logContainer.debug === 'function') {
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

        const tagsCandidates = this.getTagCandidates(
            lookupContainer,
            tags,
            logContainer,
        );

        const currentImage = this.isInstalledImageCurrent(
            container,
            selectVersion,
        );
        if (!currentImage) {
            delete container.image.version;
        }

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
            } catch (e: unknown) {
                const errorDetail = this.formatWatchError(e);
                logContainer.warn(
                    `Failed to resolve candidate tags for image ${lookupImage.name} (${errorDetail})`,
                );
                if (logContainer && typeof logContainer.debug === 'function') {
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

        if (watchDigest && container.image.digest?.repo) {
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
                } catch (e: unknown) {
                    if (isNonContainerArtifactError(e)) {
                        logContainer.warn(
                            `Image ${imageToGetDigestFrom.name}:${imageToGetDigestFrom.tag.value} is a non-container OCI artifact`,
                        );
                        return result;
                    }
                    const errorDetail = this.formatWatchError(e);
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
                    this.getLocalVersionSelectionMode(source, selectVersion),
                );
                if (!localResolution.resolved) {
                    return result;
                }
                installedDigest = this.resolveInstalledDigestForConfig(
                    container,
                    localResolution.installedDigest,
                    remoteDigest,
                    source,
                    currentImage,
                );
            } else {
                container.image.digest.value = await this.resolveLegacyV1Digest(
                    container,
                    logContainer,
                );
            }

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

        return result;
    }

    /**
     * Synchronize common metadata/delay/digest fields onto a stored container.
     * Returns true when at least one field changed.
     */
    protected syncStoredContainerFields(
        containerInStore: Container,
        updates: StoredContainerFieldUpdates,
    ): boolean {
        let isUpdated = false;
        const syncField = <
            K extends keyof Container & keyof StoredContainerFieldUpdates,
        >(
            key: K,
        ) => {
            if (
                Object.prototype.hasOwnProperty.call(updates, key) &&
                containerInStore[key] !== updates[key]
            ) {
                (containerInStore as Record<K, Container[K]>)[key] = updates[
                    key
                ] as Container[K];
                isUpdated = true;
            }
        };

        syncField('watcher');
        if (updates.resolveRegistryAlias) {
            const storeRegistryName = containerInStore.image?.registry?.name;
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
        }

        syncField('includeTags');
        syncField('excludeTags');
        syncField('transformTags');
        syncField('linkTemplate');
        syncField('displayName');
        syncField('displayIcon');
        syncField('triggerInclude');
        syncField('triggerExclude');
        syncField('stack');
        syncField('delay');
        syncField('delayPatch');
        syncField('delayMinor');
        syncField('delayMajor');
        syncField('delayFrom');
        syncField('delayStrategy');

        if (
            Object.prototype.hasOwnProperty.call(updates, 'isSemver') &&
            updates.isSemver !== undefined &&
            containerInStore.image?.tag &&
            containerInStore.image.tag.semver !== updates.isSemver
        ) {
            containerInStore.image.tag.semver = updates.isSemver;
            isUpdated = true;
        }
        if (
            Object.prototype.hasOwnProperty.call(updates, 'imageVersion') &&
            containerInStore.image &&
            containerInStore.image.version !== updates.imageVersion
        ) {
            containerInStore.image.version = updates.imageVersion;
            isUpdated = true;
        }
        if (
            Object.prototype.hasOwnProperty.call(updates, 'watchDigest') &&
            updates.watchDigest !== undefined &&
            containerInStore.image?.digest &&
            containerInStore.image.digest.watch !== updates.watchDigest
        ) {
            containerInStore.image.digest.watch = updates.watchDigest;
            isUpdated = true;
        }

        return isUpdated;
    }

    /**
     * Reconcile a single container by ID without triggering a full engine sweep.
     * @param containerId The current/new container ID
     * @param options Reconcile options including superseded oldContainerId
     */
    async reconcileContainer(
        _containerId: string,
        _options?: ReconcileOptions,
    ): Promise<ContainerReport | undefined> {
        void _containerId;
        void _options;
        return undefined;
    }

    /**
     * Resolve the cool-down start point from a label or watcher setting.
     * An unknown value is ignored (default start point) rather than failing container validation.
     * One-shot runs have no store to remember the first detection, so 'detected' falls back to the default.
     */
    resolveDelayFrom(value: string | undefined) {
        const delayFrom = parseDelayFrom(value);
        if (value && !delayFrom) {
            this.log?.warn(
                `Ignoring unknown delay.from value "${value}" (expected one of: created, detected)`,
            );
        }
        if (delayFrom === 'detected' && isOneshot()) {
            return undefined;
        }
        return delayFrom;
    }

    /**
     * Resolve the cool-down strategy from a label or watcher setting.
     * An unknown value is ignored (default strategy) rather than failing container validation.
     */
    resolveDelayStrategy(
        value: string | undefined,
    ): ContainerDelayStrategy | undefined {
        const delayStrategy = parseDelayStrategy(value);
        if (value && value.trim() !== '' && !delayStrategy) {
            this.log?.warn(
                `Ignoring unknown delay.strategy value "${value}" (expected one of: latest, matured)`,
            );
        }
        return delayStrategy;
    }

    /**
     * Validate a single duration label value.
     * Logs a warning and returns undefined when the value is non-empty but cannot be parsed.
     */
    resolveDelayValue(
        rawValue: string | undefined,
        labelName: string,
    ): string | undefined {
        if (rawValue === undefined || rawValue === null) {
            return undefined;
        }
        const trimmed = String(rawValue).trim();
        if (trimmed === '') {
            return undefined;
        }
        if (parseDurationMs(trimmed) === undefined) {
            this.log?.warn(
                `Ignoring invalid ${labelName} value "${rawValue}" (expected duration e.g. 0s, 30m, 24h, 3d, 1w)`,
            );
            return undefined;
        }
        return trimmed;
    }

    /**
     * Resolve effective container delay properties from container labels/annotations
     * and watcher-level defaults.
     *
     * Precedence rules:
     * - Specific container labels (`delayPatch`, `delayMinor`, `delayMajor`) always win.
     * - A valid container-level generic delay (`watch.delay` / `tag.delay`) overrides
     *   watcher-level `delaypatch` / `delayminor` / `delaymajor` so the container is not
     *   silently overridden by watcher per-kind defaults.
     * - Otherwise, inherit watcher-level `delay` and any non-overridden `delay{patch,minor,major}`.
     */
    resolveContainerDelays(
        labels: ContainerDelayLabels,
        config: DelayConfiguration,
    ): ResolvedContainerDelays {
        const labelDelay = this.resolveDelayValue(labels.delay, 'watch.delay');
        const labelDelayPatch = this.resolveDelayValue(
            labels.delayPatch,
            'watch.delay.patch',
        );
        const labelDelayMinor = this.resolveDelayValue(
            labels.delayMinor,
            'watch.delay.minor',
        );
        const labelDelayMajor = this.resolveDelayValue(
            labels.delayMajor,
            'watch.delay.major',
        );

        const inheritWatcherPerKind = labelDelay === undefined;
        const delayFrom = this.resolveDelayFrom(
            labels.delayFrom || config.delayfrom,
        );
        const labelDelayStrategy = this.resolveDelayStrategy(
            labels.delayStrategy,
        );
        const configDelayStrategy = this.resolveDelayStrategy(
            config.delaystrategy,
        );
        let delayStrategy = labelDelayStrategy ?? configDelayStrategy;
        if (delayStrategy === 'matured' && delayFrom === 'detected') {
            this.log?.warn(
                `Cool-down strategy "matured" is incompatible with delay.from="detected"; falling back to "latest"`,
            );
            delayStrategy = 'latest';
        }

        return {
            delay: labelDelay ?? config.delay,
            delayPatch:
                labelDelayPatch ??
                (inheritWatcherPerKind ? config.delaypatch : undefined),
            delayMinor:
                labelDelayMinor ??
                (inheritWatcherPerKind ? config.delayminor : undefined),
            delayMajor:
                labelDelayMajor ??
                (inheritWatcherPerKind ? config.delaymajor : undefined),
            delayFrom,
            delayStrategy,
        };
    }

    /**
     * Remove a deleted or superseded container from the state store and emit removal events.
     * @param containerId The ID of the container that was destroyed
     */
    async pruneContainerFromStore(_containerId: string): Promise<void> {
        void _containerId;
        // Base watcher no-op, implemented by orchestrator watchers
    }

    /**
     * Process a list of containers and emit progress.
     * @param containers
     * @returns {Promise<any[]>}
     */
    async processWatchContainers(containers: Container[]): Promise<any[]> {
        const total = containers.length;
        if (total > 0) {
            event.emitWatchStart({ watcher: this.name, total });
        }

        let processed = 0;
        try {
            const containerReports = await Promise.all(
                containers.map(async (container) => {
                    try {
                        const report = await this.watchContainer(container);
                        return report;
                    } finally {
                        processed++;
                        event.emitWatchProgress({
                            watcher: this.name,
                            processed,
                            total,
                            container,
                        });
                    }
                }),
            );
            return containerReports;
        } finally {
            if (total > 0) {
                event.emitWatchStop({ watcher: this.name, processed, total });
            }
        }
    }

    /**
     * Watch a Container.
     * @param container
     * @returns {Promise<any>}
     */
    protected readonly containerChecks = new Map<string, Promise<unknown>>();

    async watchContainer(container: Container) {
        const previous =
            this.containerChecks.get(container.id) ?? Promise.resolve();
        const check = previous
            .catch(() => undefined)
            .then(() => this.checkContainer(container));
        this.containerChecks.set(container.id, check);
        try {
            return await check;
        } finally {
            if (this.containerChecks.get(container.id) === check)
                this.containerChecks.delete(container.id);
        }
    }

    protected async checkContainer(
        container: Container,
    ): Promise<ContainerReport> {
        const logContainer = this.log.child({
            container: fullName(container),
        }) as Logger;
        const containerWithResult = container;

        delete containerWithResult.error;
        logContainer.debug('Start watching');

        try {
            containerWithResult.result = await this.findNewVersion(
                container,
                logContainer,
            );
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            logContainer.warn(`Error when processing (${message})`);
            logContainer.debug(this.errorForRegistryLog(e));
            containerWithResult.error = { message };
        }

        const containerReport =
            this.mapContainerToContainerReport(containerWithResult);
        event.emitContainerReport(containerReport);
        return containerReport;
    }

    /**
     * Process a Container with result and map to a containerReport.
     */
    mapContainerToContainerReport(
        containerWithResult: Container,
    ): ContainerReport {
        // One-shot mode: stateless, no store read/write.
        // changed === updateAvailable ("update available right now").
        if (isOneshot()) {
            return {
                container: containerWithResult,
                changed: containerWithResult.updateAvailable,
                errorChanged: Boolean(containerWithResult.error),
            };
        }

        const logContainer = this.log.child({
            container: fullName(containerWithResult),
        });
        const containerReport: ContainerReport = {
            container: containerWithResult,
            changed: false,
        };

        const containerInDb = storeContainer.getContainer(
            containerWithResult.id,
        );
        containerReport.errorChanged =
            Boolean(containerWithResult.error) && !containerInDb?.error;

        if (!containerInDb) {
            logContainer.debug('Container watched for the first time');
            containerReport.container =
                storeContainer.insertContainer(containerWithResult);
            containerReport.changed = true;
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

    /**
     * Hook invoked during `normalizeContainer` after registry normalization
     * and before final validation.
     */
    protected postNormalizeContainer(_container: Container): void {
        void _container;
    }

    /**
     * Normalize a container (resolve registry provider, run subclass hook, validate).
     */
    protected normalizeContainer(container: Container): Container {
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
        this.postNormalizeContainer(containerWithNormalizedImage);
        return validateContainer(containerWithNormalizedImage);
    }

    /**
     * Update the Prometheus gauge for the number of watched containers.
     */
    protected updatePrometheusGauge(containers: Container[]): void {
        const gauge = getWatchContainerGauge();
        if (gauge) {
            gauge.set({ type: this.type, name: this.name }, containers.length);
        }
    }

    /**
     * Resolve whether digest watching should be enabled for a container.
     */
    protected resolveWatchDigest(
        options: WatchDigestResolutionOptions,
    ): boolean {
        if (options.upstreamTracked) {
            return false;
        }
        if (
            options.watchDigestLabel !== undefined &&
            options.watchDigestLabel !== ''
        ) {
            return options.watchDigestLabel.toLowerCase() === 'true';
        }
        if (options.centralOverride !== undefined) {
            return options.centralOverride;
        }
        if (options.isSemver) {
            return false;
        }
        const registryProvider =
            options.registryProvider ??
            (options.registryUrl !== undefined
                ? findRegistryProvider(options.registryUrl, getRegistries())
                : undefined);
        return (
            (registryProvider
                ? registryProvider.shouldWatchDigest(
                      undefined,
                      options.imageName,
                      this.configuration.watchdigestdefault,
                  )
                : this.configuration.watchdigestdefault) ?? false
        );
    }
}

export default Watcher;
