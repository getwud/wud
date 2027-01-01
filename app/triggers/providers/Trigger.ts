import os from 'os';
import Component, { ComponentConfiguration } from '../../registry/Component';
import * as event from '../../event';
import * as storeContainer from '../../store/container';
import { getTriggerCounter } from '../../prometheus/trigger';
import { fullName, Container } from '../../model/container';
import { isImageVersion } from '../../model/versionSource';
import { ObjectSchema } from 'joi';

const inFlightContainerPreloads = new Map<string, Promise<void>>();

export interface TriggerConfiguration extends ComponentConfiguration {
    auto?: boolean;
    preload?: boolean;
    events?: string | string[];
    threshold?: string;
    mode?: string;
    once?: boolean;
    simpletitle?: string;
    simplebody?: string;
    batchtitle?: string;
    successtitle?: string;
    successbody?: string;
    failuretitle?: string;
    failurebody?: string;
    checkfailuretitle?: string;
    checkfailurebody?: string;
    checkfailurebatchtitle?: string;
    rollbacktitle?: string;
    rollbackbody?: string;
    includebydefault?: boolean;
    ondigest?: boolean;
    rollback?: boolean;
    rollbackwindow?: number;
    rollbackinterval?: number;
    rollbackgrace?: number;
}

export interface ContainerReport {
    container: Container;
    changed: boolean;
    errorChanged?: boolean;
}

/** Per-service outcome of a (project-scope) rollback. */
export interface RollbackServiceOutcome {
    service: string;
    containerName: string;
    verdict:
        | 'healthy'
        | 'unhealthy'
        | 'timeout'
        | 'crashed'
        | 'no-healthcheck'
        | 'project-revert';
    reason: string;
}

/** Payload emitted on `wud:container-rollback`. */
export interface RollbackReport {
    scope: 'container' | 'project';
    container?: Container;
    composeFile?: string;
    services?: RollbackServiceOutcome[];
    oldImageRef?: string;
    newImageRef?: string;
    reason?: string;
    durationMs?: number;
    status: 'succeeded' | 'failed';
    error?: { step?: string; message?: string; code?: string };
    archiveName?: string;
}

function formatDigestVersions(container: Container, rebuild: boolean): string {
    const installed = container.image?.version;
    const available = container.result?.version;
    if (!isImageVersion(installed)) {
        return isImageVersion(available) ? ` (available ${available})` : '';
    }
    if (!isImageVersion(available)) return ` (installed ${installed})`;

    const versions =
        rebuild && installed === available
            ? installed
            : `${installed} → ${available}`;
    return ` (${versions}${rebuild ? ', rebuild' : ''})`;
}

function renderBatch(template: string, containers: Container[]): string {
    // Set deprecated vars for backward compatibility
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const count = containers ? containers.length : 0;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const hostname = process.env.WUD_LOG_HOSTNAME || os.hostname();
    const watchers = containers
        ? Array.from(
              new Set(
                  containers
                      .map((c) => c.watcher)
                      .filter(
                          (w): w is string =>
                              typeof w === 'string' && w.length > 0,
                      ),
              ),
          )
        : [];
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const watcher =
        watchers.length === 1
            ? watchers[0]
            : (containers && containers[0]?.watcher) || '';

    return eval('`' + template + '`');
}

/**
 * Trigger base component.
 */
class Trigger extends Component {
    public configuration: TriggerConfiguration = {};

    /** Default check failure notification templates. */
    static readonly DEFAULT_CHECK_FAILURE_TITLE =
        'Update check FAILED for ${container.name}';

    static readonly DEFAULT_CHECK_FAILURE_BODY =
        'Container ${container.name} could not be checked for updates: ${error}';

    static readonly DEFAULT_CHECK_FAILURE_BATCH_TITLE =
        '${containers.length} update checks failed';

    /**
     * Default rollback notification templates. Kept as explicit constants so the
     * rendered output stays byte-identical to the pre-template implementation.
     */
    static readonly DEFAULT_ROLLBACK_TITLE =
        "Rollback${status === 'failed' ? ' FAILED for ' : ' of '}${name}${status !== 'failed' && reason ? ' (' + reason + ')' : ''}";

    static readonly DEFAULT_ROLLBACK_BODY =
        "${status === 'failed' ? 'Rollback of ' + name + ' failed at step ' + (error_step || 'unknown') + ': ' + (error_message || '') + (archiveName ? '\\nThe previous container is kept as ' + archiveName + ' for manual recovery.' : '') : 'Container ' + name + ' was rolled back from ' + (newImageRef || 'the new image') + ' to ' + (oldImageRef || 'the previous image') + ' (reason: ' + (reason || 'unknown') + ').' + (servicesText ? '\\n' + servicesText : '')}";

    /**
     * Return true if update reaches trigger threshold.
     * @param containerResult
     * @param threshold
     * @returns {boolean}
     */
    static isThresholdReached(containerResult: Container, threshold: string) {
        let thresholdPassing = true;
        const normalizedThreshold = threshold.toLowerCase();
        if (
            normalizedThreshold !== 'all' &&
            containerResult.updateKind &&
            containerResult.updateKind.semverDiff &&
            containerResult.updateKind.semverDiff !== 'unknown'
        ) {
            switch (normalizedThreshold) {
                case 'major-only':
                    thresholdPassing =
                        containerResult.updateKind.semverDiff === 'major';
                    break;
                case 'minor-only':
                    thresholdPassing =
                        containerResult.updateKind.semverDiff === 'minor';
                    break;
                case 'patch-only':
                    thresholdPassing =
                        containerResult.updateKind.semverDiff === 'patch';
                    break;
                case 'major':
                    thresholdPassing = true;
                    break;
                case 'minor':
                    thresholdPassing =
                        containerResult.updateKind.semverDiff !== 'major';
                    break;
                case 'patch':
                    thresholdPassing =
                        containerResult.updateKind.semverDiff !== 'major' &&
                        containerResult.updateKind.semverDiff !== 'minor';
                    break;
                default:
                    thresholdPassing = true;
            }
        }
        return thresholdPassing;
    }

    /**
     * Return true if update reaches trigger exclusion threshold.
     * @param containerResult
     * @param threshold
     * @returns {boolean}
     */
    static isExcludeThresholdReached(
        containerResult: Partial<Container>,
        threshold: string,
    ): boolean {
        const normalizedThreshold = threshold.toLowerCase();
        if (normalizedThreshold === 'all') {
            return true;
        }
        if (
            !containerResult.updateKind ||
            !containerResult.updateKind.semverDiff ||
            containerResult.updateKind.semverDiff === 'unknown'
        ) {
            return false;
        }
        const diff = containerResult.updateKind.semverDiff;
        switch (normalizedThreshold) {
            case 'major':
            case 'major-only':
                return diff === 'major';
            case 'minor-only':
                return diff === 'minor';
            case 'minor':
                return diff === 'major' || diff === 'minor';
            case 'patch':
                return diff === 'major' || diff === 'minor' || diff === 'patch';
            case 'patch-only':
                return diff === 'patch';
            default:
                return true;
        }
    }

    /**
     * Parse $name:$threshold string.
     * @param {*} includeOrExcludeTriggerString
     * @returns
     */
    static parseIncludeOrIncludeTriggerString(
        includeOrExcludeTriggerString: string,
    ) {
        const includeOrExcludeTriggerSplit =
            includeOrExcludeTriggerString.split(/\s*:\s*/);
        const includeOrExcludeTrigger = {
            id: includeOrExcludeTriggerSplit[0],
            threshold: 'all',
        };
        if (includeOrExcludeTriggerSplit.length === 2) {
            switch (includeOrExcludeTriggerSplit[1].toLowerCase()) {
                case 'major-only':
                    includeOrExcludeTrigger.threshold = 'major-only';
                    break;
                case 'minor-only':
                    includeOrExcludeTrigger.threshold = 'minor-only';
                    break;
                case 'patch-only':
                    includeOrExcludeTrigger.threshold = 'patch-only';
                    break;
                case 'major':
                    includeOrExcludeTrigger.threshold = 'major';
                    break;
                case 'minor':
                    includeOrExcludeTrigger.threshold = 'minor';
                    break;
                case 'patch':
                    includeOrExcludeTrigger.threshold = 'patch';
                    break;
                default:
                    includeOrExcludeTrigger.threshold = 'all';
            }
        }
        return includeOrExcludeTrigger;
    }

    /**
     * Find a label value by base suffix checking `wud.<suffix>`, `getwud.app/<suffix>`, and `<suffix>`.
     */
    static findLabelValue(
        labels: Record<string, unknown> | undefined,
        suffix: string,
    ): unknown {
        if (!labels) {
            return undefined;
        }
        const candidates = [`wud.${suffix}`, `getwud.app/${suffix}`, suffix];
        for (const key of candidates) {
            if (labels[key] !== undefined) {
                return labels[key];
            }
        }
        return undefined;
    }

    /**
     * Parse a boolean value from label string or boolean.
     */
    static parseBooleanLabel(value: unknown): boolean | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }
        if (typeof value === 'boolean') {
            return value;
        }
        const trimmed = String(value).trim().toLowerCase();
        if (trimmed === 'true') {
            return true;
        }
        if (trimmed === 'false') {
            return false;
        }
        return undefined;
    }

    /**
     * Handle container report (simple mode).
     * @param containerReport
     * @returns {Promise<void>}
     */
    async handleContainerReport(containerReport: ContainerReport) {
        try {
            // Filter on changed containers with update available and passing trigger threshold
            if (
                containerReport?.container &&
                (containerReport.changed || !this.configuration.once) &&
                containerReport.container.error === undefined &&
                containerReport.container.updateAvailable
            ) {
                const logContainer =
                    this.log.child({
                        container: fullName(containerReport.container),
                    }) || this.log;
                let status = 'error';
                try {
                    if (
                        !Trigger.isThresholdReached(
                            containerReport.container,
                            (
                                this.configuration.threshold || 'all'
                            ).toLowerCase(),
                        )
                    ) {
                        logContainer.debug('Threshold not reached => ignore');
                    } else if (
                        !this.isDigestAllowed(containerReport.container)
                    ) {
                        logContainer.debug(
                            'Digest update ignored because ondigest is disabled',
                        );
                    } else if (!this.mustTrigger(containerReport.container)) {
                        logContainer.debug(
                            'Trigger conditions not met => ignore',
                        );
                    } else {
                        logContainer.debug('Run');
                        await this.trigger(containerReport.container);
                    }
                    status = 'success';
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    logContainer.warn(`Error (${message})`);
                    logContainer.debug(e);
                } finally {
                    this.increasePrometheusTriggerCounter(status);
                }
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Error handling container report (${message})`);
            this.log.debug(e);
        }
    }

    /**
     * Increase the Prometheus trigger counter with the provided status.
     * @param status the trigger result status
     */
    increasePrometheusTriggerCounter(status: string) {
        const triggerCounter = getTriggerCounter();
        if (triggerCounter) {
            triggerCounter.inc({
                type: this.type,
                name: this.name,
                status,
            });
        }
    }

    /**
     * Handle container reports (batch mode).
     */
    async handleContainerReports(containerReports: ContainerReport[]) {
        // Filter on containers with update available and passing trigger threshold
        try {
            const containerReportsFiltered = containerReports
                .filter(
                    (containerReport) =>
                        containerReport.changed || !this.configuration.once,
                )
                .filter(
                    (containerReport) =>
                        containerReport.container.error === undefined &&
                        containerReport.container.updateAvailable,
                )
                .filter((containerReport) =>
                    this.mustTrigger(containerReport.container),
                )
                .filter((containerReport) =>
                    Trigger.isThresholdReached(
                        containerReport.container,
                        (this.configuration.threshold || 'all').toLowerCase(),
                    ),
                );
            const containersFiltered = containerReportsFiltered.map(
                (containerReport) => containerReport.container,
            );
            if (containersFiltered.length > 0) {
                this.log.debug('Run batch');
                await this.triggerBatch(containersFiltered);
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Error (${message})`);
            this.log.debug(e);
        }
    }

    getSubscribedEvents(container?: Container): string[] {
        let events = this.configuration.events || ['available'];

        // Surcharge par label (wud.trigger.<name>.events ou wud.trigger.events)
        if (container?.labels) {
            const specificLabel =
                this.type && this.name
                    ? container.labels[
                          `wud.trigger.${this.type}.${this.name}.events`
                      ]
                    : undefined;
            const typeLabel = this.type
                ? container.labels[`wud.trigger.${this.type}.events`]
                : undefined;
            const genericLabel = container.labels['wud.trigger.events'];

            const labelValue = specificLabel ?? typeLabel ?? genericLabel;
            if (labelValue !== undefined) {
                events = labelValue;
            }
        }

        if (typeof events === 'string') {
            events = events.split(',').map((e) => e.trim());
        }
        return events as string[];
    }

    async handleContainerUpdatePre(container: Container) {
        try {
            if (!this.mustTrigger(container)) return;
            if (!this.getSubscribedEvents(container).includes('pre')) return;
            this.log.debug(`Handling pre-update event for ${container.name}`);
            // Base logic for pre-update triggers can be added here or in overriding classes
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Error handling pre-update event (${message})`);
            this.log.debug(e);
        }
    }

    isMutating(): boolean {
        return ['docker', 'dockercompose', 'nomad'].includes(this.type);
    }

    async handleContainerUpdateEvent(
        container: Container,
        updateEvent: 'success' | 'failure',
    ) {
        if (this.isMutating()) return;
        if (!this.mustTrigger(container)) return;
        if (!this.getSubscribedEvents(container).includes(updateEvent)) return;
        const eventLabel = updateEvent === 'success' ? 'successful' : 'failed';
        this.log.debug(
            `Handling ${eventLabel} update event for ${container.name}`,
        );
        let status = 'error';
        try {
            const containerWithEvent: Container = {
                ...container,
                updateEvent,
            };
            if (this.configuration.mode === 'batch') {
                await this.triggerBatch([containerWithEvent]);
            } else {
                await this.trigger(containerWithEvent);
            }
            status = 'success';
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Error (${message})`);
            this.log.debug(e);
        } finally {
            this.increasePrometheusTriggerCounter(status);
        }
    }

    async handleContainerUpdateSuccess(container: Container) {
        await this.handleContainerUpdateEvent(container, 'success');
    }

    async handleContainerUpdateFailure(container: Container) {
        await this.handleContainerUpdateEvent(container, 'failure');
    }

    /**
     * Notify containers whose update check started to fail
     * (or still fails when `once` is disabled).
     */
    async handleCheckFailures(containerReports: ContainerReport[]) {
        if (this.isMutating()) return;
        const containers = containerReports
            .filter(
                ({ container, errorChanged }) =>
                    container.error &&
                    (errorChanged || !this.configuration.once) &&
                    this.isTriggerEnabled(container) &&
                    this.getSubscribedEvents(container).includes(
                        'checkfailure',
                    ),
            )
            .map(({ container }) => ({
                ...container,
                updateEvent: 'checkfailure',
            }));
        if (containers.length === 0) return;
        this.log.debug(
            `Handling check failure event for ${containers.length} container(s)`,
        );
        let status = 'error';
        try {
            if (this.configuration.mode?.toLowerCase() === 'batch') {
                await this.triggerBatch(containers);
            } else {
                await Promise.all(
                    containers.map((container) => this.trigger(container)),
                );
            }
            status = 'success';
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Error (${message})`);
            this.log.debug(e);
        } finally {
            this.increasePrometheusTriggerCounter(status);
        }
    }

    isTriggerIncludedOrExcluded(containerResult: Container, trigger: string) {
        const triggers = trigger
            .split(/\s*,\s*/)
            .map((triggerToMatch) =>
                Trigger.parseIncludeOrIncludeTriggerString(triggerToMatch),
            );
        const triggerMatched = triggers.find(
            (triggerToMatch) =>
                triggerToMatch.id.toLowerCase() === this.getId(),
        );
        if (!triggerMatched) {
            return false;
        }
        return Trigger.isThresholdReached(
            containerResult,
            triggerMatched.threshold.toLowerCase(),
        );
    }

    isTriggerIncluded(
        containerResult: Container,
        triggerInclude: string | undefined,
    ) {
        if (!triggerInclude) {
            return this.configuration.includebydefault !== false;
        }
        return this.isTriggerIncludedOrExcluded(
            containerResult,
            triggerInclude,
        );
    }

    isTriggerExcluded(
        containerResult: Container,
        triggerExclude: string | undefined,
    ) {
        if (!triggerExclude) {
            return false;
        }
        const triggers = triggerExclude
            .split(/\s*,\s*/)
            .map((triggerToMatch) =>
                Trigger.parseIncludeOrIncludeTriggerString(triggerToMatch),
            );
        const triggerMatched = triggers.find(
            (triggerToMatch) =>
                triggerToMatch.id.toLowerCase() === this.getId(),
        );
        if (!triggerMatched) {
            return false;
        }
        return Trigger.isExcludeThresholdReached(
            containerResult,
            triggerMatched.threshold.toLowerCase(),
        );
    }

    /**
     * Return true if digest update is allowed for this container.
     */
    isDigestAllowed(containerResult: Container) {
        if (containerResult.updateKind?.kind !== 'digest') {
            return true;
        }
        let ondigest = this.configuration.ondigest !== false;
        if (containerResult.labels) {
            const specificLabel =
                this.type && this.name
                    ? containerResult.labels[
                          `wud.trigger.${this.type}.${this.name}.ondigest`
                      ]
                    : undefined;
            const typeLabel = this.type
                ? containerResult.labels[`wud.trigger.${this.type}.ondigest`]
                : undefined;
            const genericLabel = containerResult.labels['wud.trigger.ondigest'];

            const labelValue = specificLabel ?? typeLabel ?? genericLabel;
            if (labelValue !== undefined) {
                ondigest =
                    typeof labelValue === 'boolean'
                        ? labelValue
                        : String(labelValue).toLowerCase() === 'true';
            }
        }
        return ondigest;
    }

    /**
     * Return true if this trigger is enabled for the container.
     * Precedence:
     * 1. Specific instance label (wud.trigger.<type>.<name>.enabled)
     * 2. Specific type label (wud.trigger.<type>.enabled)
     * 3. Historical global filtering (wud.trigger.include / wud.trigger.exclude)
     * 4. Default configuration (includebydefault !== false)
     */
    isTriggerEnabled(containerResult: Container): boolean {
        const labels = containerResult.labels as
            Record<string, unknown> | undefined;

        if (this.type && this.name) {
            const instanceVal = Trigger.parseBooleanLabel(
                Trigger.findLabelValue(
                    labels,
                    `trigger.${this.type}.${this.name}.enabled`,
                ),
            );
            if (instanceVal !== undefined) {
                return instanceVal;
            }
        }

        if (this.type) {
            const typeVal = Trigger.parseBooleanLabel(
                Trigger.findLabelValue(labels, `trigger.${this.type}.enabled`),
            );
            if (typeVal !== undefined) {
                return typeVal;
            }
        }

        const triggerInclude =
            containerResult.triggerInclude ||
            (Trigger.findLabelValue(labels, 'trigger.include') as
                string | undefined);
        const triggerExclude =
            containerResult.triggerExclude ||
            (Trigger.findLabelValue(labels, 'trigger.exclude') as
                string | undefined);

        return (
            this.isTriggerIncluded(containerResult, triggerInclude) &&
            !this.isTriggerExcluded(containerResult, triggerExclude)
        );
    }

    /**
     * Return true if must trigger on this container.
     */
    mustTrigger(containerResult: Container) {
        return (
            this.isDigestAllowed(containerResult) &&
            this.isTriggerEnabled(containerResult)
        );
    }

    /**
     * Check if a container matches this trigger's conditions (threshold, inclusion/exclusion, digest).
     */
    isTriggerContainerMatch(container: Container): boolean {
        return (
            Trigger.isThresholdReached(
                container,
                (this.configuration.threshold || 'all').toLowerCase(),
            ) && this.mustTrigger(container)
        );
    }

    /**
     * Return true if image preloading is enabled for this container.
     */
    isPreloadEnabled(container: Container): boolean {
        const preload = this.configuration.preload === true;
        const labels = container.labels as Record<string, unknown> | undefined;
        if (this.type && this.name) {
            const instanceVal = Trigger.parseBooleanLabel(
                Trigger.findLabelValue(
                    labels,
                    `trigger.${this.type}.${this.name}.preload`,
                ),
            );
            if (instanceVal !== undefined) {
                return instanceVal;
            }
        }
        if (this.type) {
            const typeVal = Trigger.parseBooleanLabel(
                Trigger.findLabelValue(labels, `trigger.${this.type}.preload`),
            );
            if (typeVal !== undefined) {
                return typeVal;
            }
        }
        const genericVal = Trigger.parseBooleanLabel(
            Trigger.findLabelValue(labels, 'trigger.preload'),
        );
        if (genericVal !== undefined) {
            return genericVal;
        }
        return preload;
    }

    /**
     * Whether this trigger supports background image preloading.
     */
    supportsPreload(): boolean {
        return false;
    }

    /**
     * Whether this trigger can preload images for the given container.
     * Subclasses (e.g. Dockercompose) can override this to scope preloading
     * to containers they manage.
     */
    async canPreload(_container: Container): Promise<boolean> {
        return true;
    }

    /**
     * Whether the target image for this container is already preloaded.
     * Subclasses (e.g. Docker) can override this to verify local image cache state.
     */
    async isPreloaded(container: Container): Promise<boolean> {
        return Boolean(container.result?.preloaded);
    }

    /**
     * Preload image for container. Must be overridden in trigger implementation class.
     */
    async preload(_container: Container): Promise<void> {
        // do nothing by default
    }

    /**
     * Handle container preload report.
     */
    async handleContainerPreload(report: ContainerReport) {
        try {
            const container = report?.container;
            if (!container) {
                return;
            }
            if (container.error !== undefined) {
                return;
            }
            if (!container.updateAvailable) {
                return;
            }
            if (!this.isTriggerContainerMatch(container)) {
                return;
            }
            if (!this.isPreloadEnabled(container)) {
                return;
            }
            if (!container.result) {
                return;
            }
            if (!(await this.canPreload(container))) {
                return;
            }
            if (await this.isPreloaded(container)) {
                return;
            }

            const containerKey =
                container.id ||
                `${container.watcher || 'default'}:${container.name || 'unknown'}`;
            const targetKey =
                container.result.digest || container.result.tag || '';
            const preloadKey = `${containerKey}::${targetKey}`;

            const existingPreload = inFlightContainerPreloads.get(preloadKey);
            if (existingPreload) {
                await existingPreload;
                return;
            }

            const logContainer =
                this.log.child({
                    container: fullName(container),
                }) || this.log;

            const preloadPromise = (async () => {
                if (await this.isPreloaded(container)) {
                    return;
                }
                const wasMarkedPreloaded = Boolean(container.result?.preloaded);
                try {
                    logContainer.debug('Preload image');
                    await this.preload(container);
                    if (container.result) {
                        container.result.preloaded = true;
                        storeContainer.markContainerPreloaded(
                            container.id,
                            {
                                tag: container.result.tag,
                                digest: container.result.digest,
                            },
                            true,
                        );
                    }
                } catch (e: unknown) {
                    if (wasMarkedPreloaded && container.result) {
                        container.result.preloaded = false;
                        storeContainer.markContainerPreloaded(
                            container.id,
                            {
                                tag: container.result.tag,
                                digest: container.result.digest,
                            },
                            false,
                        );
                    }
                    const message = e instanceof Error ? e.message : String(e);
                    logContainer.warn(`Preload error (${message})`);
                    logContainer.debug(e);
                }
            })().finally(() => {
                inFlightContainerPreloads.delete(preloadKey);
            });

            inFlightContainerPreloads.set(preloadKey, preloadPromise);
            await preloadPromise;
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Preload error (${message})`);
            this.log.debug(e);
        }
    }

    /**
     * Init the Trigger.
     */
    async init() {
        await this.initTrigger();
        if (this.configuration.auto) {
            this.log.info(`Registering for auto execution`);
            const configuredEvents = this.getSubscribedEvents();
            if (configuredEvents.includes('available')) {
                // To keep backward compatibility, simple and batch modes still check global 'available' event
                if (
                    this.configuration.mode &&
                    this.configuration.mode.toLowerCase() === 'simple'
                ) {
                    event.registerContainerReport(async (containerReport) => {
                        try {
                            await this.handleContainerReport(containerReport);
                        } catch (e: unknown) {
                            const message =
                                e instanceof Error ? e.message : String(e);
                            this.log.warn(
                                `Error in container report handler (${message})`,
                            );
                            this.log.debug(e);
                        }
                    });
                }
                if (
                    this.configuration.mode &&
                    this.configuration.mode.toLowerCase() === 'batch'
                ) {
                    event.registerContainerReports(
                        async (containersReports) => {
                            try {
                                await this.handleContainerReports(
                                    containersReports,
                                );
                            } catch (e: unknown) {
                                const message =
                                    e instanceof Error ? e.message : String(e);
                                this.log.warn(
                                    `Error in container reports handler (${message})`,
                                );
                                this.log.debug(e);
                            }
                        },
                    );
                }
            }
            if (this.configuration.mode?.toLowerCase() === 'batch') {
                event.registerContainerReports((containerReports) =>
                    this.handleCheckFailures(containerReports),
                );
            } else {
                event.registerContainerReport((containerReport) =>
                    this.handleCheckFailures([containerReport]),
                );
            }
            event.registerContainerUpdatePre(async (container) => {
                try {
                    await this.handleContainerUpdatePre(container);
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    this.log.warn(
                        `Error in container update pre handler (${message})`,
                    );
                    this.log.debug(e);
                }
            });
            event.registerContainerUpdateSuccess(async (container) => {
                try {
                    await this.handleContainerUpdateSuccess(container);
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    this.log.warn(
                        `Error in container update success handler (${message})`,
                    );
                    this.log.debug(e);
                }
            });
            event.registerContainerUpdateFailure(async (container) => {
                try {
                    await this.handleContainerUpdateFailure(container);
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    this.log.warn(
                        `Error in container update failure handler (${message})`,
                    );
                    this.log.debug(e);
                }
            });
        } else {
            this.log.info(`Registering for manual execution`);
            if (this.configuration.preload && this.supportsPreload()) {
                this.log.info(
                    'Preload mode enabled: listening for container updates to pre-cache images',
                );
                event.registerContainerReport(async (containerReport) => {
                    try {
                        await this.handleContainerPreload(containerReport);
                    } catch (e: unknown) {
                        const message =
                            e instanceof Error ? e.message : String(e);
                        this.log.warn(
                            `Error in container preload handler (${message})`,
                        );
                        this.log.debug(e);
                    }
                });
            }
        }

        // Rollback notification plumbing: only triggers that explicitly declare
        // rollback-notification support subscribe; the mutating triggers
        // (docker, dockercompose, nomad) keep the base `false` so a rollback can
        // never re-enter the update loop (PM §7, blueprint §9).
        if (this.supportsRollbackNotifications()) {
            event.registerContainerRollback(async (rollbackReport) => {
                try {
                    await this.handleContainerRollback(rollbackReport);
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    this.log.warn(
                        `Error in container rollback handler (${message})`,
                    );
                    this.log.debug(e);
                }
            });
        }
    }

    /**
     * Whether this trigger supports test simulation via `POST /api/triggers/:type/:name`.
     * Notification triggers inherit `true`; action/mutating triggers (command,
     * docker, dockercompose, nomad) override this to `false`.
     */
    supportsSimulation(): boolean {
        return true;
    }

    /**
     * Whether this trigger can run once for several containers
     * (`triggerBatch`), e.g. via `POST /api/containers/triggers/:type/:name`.
     * True when the trigger implements `triggerBatch`; triggers whose batch
     * method only rejects (e.g. mqtt) override this to `false`.
     */
    supportsBatch(): boolean {
        return this.triggerBatch !== Trigger.prototype.triggerBatch;
    }

    /**
     * Whether this trigger implements rollback notifications.
     * Positive, overridable capability: the base default is `false`, so a
     * notification trigger must opt in explicitly (blueprint §9).
     */
    supportsRollbackNotifications(): boolean {
        return false;
    }

    /**
     * Handle a rollback report (notification path, never mutates the update loop).
     */
    async handleContainerRollback(rollbackReport: RollbackReport) {
        try {
            if (this.shouldNotifyRollback(rollbackReport)) {
                await this.triggerRollback(rollbackReport);
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(`Error (${message})`);
            this.log.debug(e);
        }
    }

    /**
     * Whether this trigger wants to be notified for the given rollback report.
     * By default, successful and failed rollbacks are both notified.
     */
    shouldNotifyRollback(_rollbackReport: RollbackReport): boolean {
        return true;
    }

    /**
     * Send a rollback notification. No-op by default; overridden by
     * notification triggers that support rollback alerts.
     */
    async triggerRollback(_rollbackReport: RollbackReport): Promise<unknown> {
        // do nothing by default
        return undefined;
    }

    /**
     * Override method to merge with common Trigger options (threshold...).
     */
    validateConfiguration(
        configuration: TriggerConfiguration,
    ): TriggerConfiguration {
        const schema = this.getConfigurationSchema() as ObjectSchema;
        const schemaWithDefaultOptions = schema.append({
            auto: this.joi.bool().default(true),
            events: this.joi
                .alternatives()
                .try(
                    this.joi.string(),
                    this.joi.array().items(this.joi.string()),
                )
                .default(['available']),
            threshold: this.joi
                .string()
                .insensitive()
                .valid(
                    'all',
                    'major',
                    'minor',
                    'patch',
                    'major-only',
                    'minor-only',
                )
                .default('all'),
            mode: this.joi
                .string()
                .insensitive()
                .valid('simple', 'batch')
                .default('simple'),
            once: this.joi.boolean().default(true),
            simpletitle: this.joi
                .string()
                .default(
                    'New ${container.updateKind.kind} found for container ${container.name}',
                ),
            simplebody: this.joi
                .string()
                .default(
                    'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${digestVersions}${container.result && container.result.link ? "\\n" + container.result.link : ""}',
                ),
            batchtitle: this.joi
                .string()
                .default('${containers.length} updates available'),
            successtitle: this.joi
                .string()
                .default('Update SUCCESS for ${container.name}'),
            successbody: this.joi
                .string()
                .default(
                    'Container ${container.name} has been successfully updated.',
                ),
            failuretitle: this.joi
                .string()
                .default('Update FAILED for ${container.name}'),
            failurebody: this.joi
                .string()
                .default('Container ${container.name} update failed: ${error}'),
            checkfailuretitle: this.joi
                .string()
                .default(Trigger.DEFAULT_CHECK_FAILURE_TITLE),
            checkfailurebody: this.joi
                .string()
                .default(Trigger.DEFAULT_CHECK_FAILURE_BODY),
            checkfailurebatchtitle: this.joi
                .string()
                .default(Trigger.DEFAULT_CHECK_FAILURE_BATCH_TITLE),
            rollbacktitle: this.joi
                .string()
                .default(Trigger.DEFAULT_ROLLBACK_TITLE),
            rollbackbody: this.joi
                .string()
                .default(Trigger.DEFAULT_ROLLBACK_BODY),
            preload: this.joi.boolean().default(false),
            includebydefault: this.joi.boolean(),
            ondigest: this.joi.boolean(),
        });
        const schemaValidated =
            schemaWithDefaultOptions.validate(configuration);
        if (schemaValidated.warning) {
            this.log.warn(schemaValidated.warning.message);
        }
        if (schemaValidated.error) {
            throw schemaValidated.error;
        }
        return schemaValidated.value ? schemaValidated.value : {};
    }

    /**
     * Init Trigger. Can be overridden in trigger implementation class.
     */
    async initTrigger() {
        // do nothing by default
    }

    /**
     * Trigger method. Must be overridden in trigger implementation class.
     */
    async trigger(_containerWithResult: Container): Promise<unknown> {
        // do nothing by default
        this.log.warn(
            'Cannot trigger container result; this trigger does not implement "simple" mode',
        );
        return undefined;
    }

    /**
     * Trigger batch method. Must be overridden in trigger implementation class.
     */
    async triggerBatch(_containersWithResult: Container[]): Promise<unknown> {
        // do nothing by default
        this.log.warn(
            'Cannot trigger container results; this trigger does not implement "batch" mode',
        );
        return undefined;
    }

    /**
     * Render a template with container context.
     * @param template
     * @param container
     * @returns {string}
     */
    renderTemplate(template: string, container: Container): string {
        // Set deprecated vars for backward compatibility
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const id = container.id;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const name = container.name;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const watcher = container.watcher;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const hostname = process.env.WUD_LOG_HOSTNAME || os.hostname();
        const kind =
            container.updateKind && container.updateKind.kind
                ? container.updateKind.kind
                : '';
        const semver =
            container.updateKind && container.updateKind.semverDiff
                ? container.updateKind.semverDiff
                : '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const local =
            container.updateKind && container.updateKind.localValue
                ? container.updateKind.localValue
                : '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const remote =
            container.updateKind && container.updateKind.remoteValue
                ? container.updateKind.remoteValue
                : '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const digestVersions =
            kind === 'digest'
                ? formatDigestVersions(container, semver === 'rebuild')
                : '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const link =
            (container.result &&
                (container.result.link || container.result.changelogUrl)) ||
            container.changelogUrl ||
            container.link ||
            '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const changelogUrl =
            (container.result && container.result.changelogUrl) ||
            container.changelogUrl ||
            '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const upstreamUrl = container.upstreamUrl || '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const documentationUrl = container.documentationUrl || '';
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const isOfficial = container.isOfficial ?? false;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const error =
            (container.error &&
                (typeof container.error === 'string'
                    ? container.error
                    : container.error.message)) ||
            '';

        return eval('`' + template + '`');
    }

    /**
     * Render trigger title for success event.
     */
    renderSuccessTitle(container: Container) {
        return this.renderTemplate(this.configuration.successtitle!, container);
    }

    /**
     * Render trigger body for success event.
     */
    renderSuccessBody(container: Container) {
        return this.renderTemplate(this.configuration.successbody!, container);
    }

    /**
     * Render trigger title for failure event.
     */
    renderFailureTitle(container: Container) {
        return this.renderTemplate(this.configuration.failuretitle!, container);
    }

    /**
     * Render trigger body for failure event.
     */
    renderFailureBody(container: Container) {
        return this.renderTemplate(this.configuration.failurebody!, container);
    }

    /**
     * Render trigger title simple.
     * @param container
     * @returns {*}
     */
    renderSimpleTitle(container: Container) {
        if (container.updateEvent === 'success') {
            return this.renderSuccessTitle(container);
        }
        if (container.updateEvent === 'failure') {
            return this.renderFailureTitle(container);
        }
        if (container.updateEvent === 'checkfailure') {
            return this.renderTemplate(
                this.configuration.checkfailuretitle!,
                container,
            );
        }
        return this.renderTemplate(this.configuration.simpletitle!, container);
    }

    /**
     * Render trigger body simple.
     * @param container
     * @returns {*}
     */
    renderSimpleBody(container: Container) {
        if (container.updateEvent === 'success') {
            return this.renderSuccessBody(container);
        }
        if (container.updateEvent === 'failure') {
            return this.renderFailureBody(container);
        }
        if (container.updateEvent === 'checkfailure') {
            return this.renderTemplate(
                this.configuration.checkfailurebody!,
                container,
            );
        }
        return this.renderTemplate(this.configuration.simplebody!, container);
    }

    /**
     * Render trigger batch template.
     * @param template
     * @param containers
     * @returns {*}
     */
    renderBatch(template: string, containers: Container[]): string {
        return renderBatch(template, containers);
    }

    /**
     * Render trigger title batch.
     * @param containers
     * @returns {*}
     */
    renderBatchTitle(containers: Container[]) {
        if (containers.length > 0) {
            if (containers[0].updateEvent === 'success') {
                return this.renderSuccessTitle(containers[0]);
            }
            if (containers[0].updateEvent === 'failure') {
                return this.renderFailureTitle(containers[0]);
            }
            if (containers[0].updateEvent === 'checkfailure') {
                return this.renderBatch(
                    this.configuration.checkfailurebatchtitle!,
                    containers,
                );
            }
        }
        return this.renderBatch(this.configuration.batchtitle!, containers);
    }

    /**
     * Render trigger body batch.
     * @param containers
     * @returns {*}
     */
    renderBatchBody(containers: Container[]) {
        return containers
            .map((container) => `- ${this.renderSimpleBody(container)}\n`)
            .join('\n');
    }

    /**
     * Build the strict-typed render context for rollback notification templates
     * (blueprint §9.4).
     */
    private buildRollbackContext(rollbackReport: RollbackReport) {
        const name =
            rollbackReport.container?.name ||
            rollbackReport.composeFile ||
            'container';
        const services = rollbackReport.services || [];
        const servicesText = services
            .map(
                (service) =>
                    `- ${service.containerName}: ${service.verdict} (${service.reason})`,
            )
            .join('\n');
        return {
            name,
            scope: rollbackReport.scope,
            status: rollbackReport.status,
            reason: rollbackReport.reason,
            oldImageRef: rollbackReport.oldImageRef,
            newImageRef: rollbackReport.newImageRef,
            archiveName: rollbackReport.archiveName,
            error_step: rollbackReport.error?.step,
            error_message: rollbackReport.error?.message,
            services,
            servicesText,
            container: rollbackReport.container,
        };
    }

    /**
     * Evaluate a rollback notification template with the rollback context.
     */
    renderRollbackTemplate(
        template: string,
        rollbackReport: RollbackReport,
    ): string {
        const {
            name,
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            scope,
            status,
            reason,
            oldImageRef,
            newImageRef,
            archiveName,
            error_step,
            error_message,
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            services,
            servicesText,
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            container,
        } = this.buildRollbackContext(rollbackReport);

        return eval('`' + template + '`');
    }

    /**
     * Human-readable subject for a rollback notification.
     * Uses the configurable `rollbacktitle` template, falling back to the
     * original hardcoded string when no template is configured.
     */
    renderRollbackTitle(rollbackReport: RollbackReport): string {
        const template = this.configuration.rollbacktitle;
        if (!template) {
            return this.defaultRollbackTitle(rollbackReport);
        }
        return this.renderRollbackTemplate(template, rollbackReport);
    }

    /**
     * Human-readable body for a rollback notification.
     * Uses the configurable `rollbackbody` template, falling back to the
     * original hardcoded string when no template is configured.
     */
    renderRollbackBody(rollbackReport: RollbackReport): string {
        const template = this.configuration.rollbackbody;
        if (!template) {
            return this.defaultRollbackBody(rollbackReport);
        }
        return this.renderRollbackTemplate(template, rollbackReport);
    }

    /**
     * Historic hardcoded rollback title (kept as the byte-identical fallback).
     */
    private defaultRollbackTitle(rollbackReport: RollbackReport): string {
        const target =
            rollbackReport.container?.name ||
            rollbackReport.composeFile ||
            'container';
        if (rollbackReport.status === 'failed') {
            return `Rollback FAILED for ${target}`;
        }
        const reason = rollbackReport.reason
            ? ` (${rollbackReport.reason})`
            : '';
        return `Rollback of ${target}${reason}`;
    }

    /**
     * Historic hardcoded rollback body (kept as the byte-identical fallback).
     */
    private defaultRollbackBody(rollbackReport: RollbackReport): string {
        const target =
            rollbackReport.container?.name ||
            rollbackReport.composeFile ||
            'container';

        if (rollbackReport.status === 'failed') {
            const step = rollbackReport.error?.step || 'unknown';
            const message = rollbackReport.error?.message || '';
            const lines = [
                `Rollback of ${target} failed at step ${step}: ${message}`,
            ];
            if (rollbackReport.archiveName) {
                lines.push(
                    `The previous container is kept as ${rollbackReport.archiveName} for manual recovery.`,
                );
            }
            return lines.join('\n');
        }

        const lines = [
            `Container ${target} was rolled back from ${rollbackReport.newImageRef || 'the new image'} to ${rollbackReport.oldImageRef || 'the previous image'} (reason: ${rollbackReport.reason || 'unknown'}).`,
        ];
        if (rollbackReport.services && rollbackReport.services.length > 0) {
            lines.push(
                ...rollbackReport.services.map(
                    (service) =>
                        `- ${service.containerName}: ${service.verdict} (${service.reason})`,
                ),
            );
        }
        return lines.join('\n');
    }
}

export default Trigger;
