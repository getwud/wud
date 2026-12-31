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
import { getRegistries } from '../registry';
import { findRegistryProvider } from '../registries/registryProvider';
import type Registry from '../registries/Registry';
import { getWatchContainerGauge } from '../prometheus/watcher';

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

    abstract findNewVersion(
        container: Container,
        logContainer: Logger,
    ): Promise<any>;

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
