import type Joi from 'joi';
import { isAxiosError } from 'axios';
import { isHttpError } from '../http/client';
import Component from '../registry/Component';
import {
    Container,
    ContainerDelayFrom,
    ContainerDelayStrategy,
    CONTAINER_DELAY_FROM,
    CONTAINER_DELAY_STRATEGIES,
    parseDelayFrom,
    parseDelayStrategy,
    parseDurationMs,
} from '../model/container';
import { isOneshot } from '../runtime/mode';
import * as event from '../event';

export const DEFAULT_DELAY_MAX_CANDIDATES = 20;
export const MAX_DELAY_MAX_CANDIDATES = 100;

export interface DelayConfiguration {
    delay?: string;
    delaypatch?: string;
    delayminor?: string;
    delaymajor?: string;
    delayfrom?: string;
    delaystrategy?: string;
    delaymaxcandidates?: number;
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
    /** HTTP / Axios errors carry request or response metadata; never serialize raw objects to a watcher log. */
    protected errorForRegistryLog(error: unknown) {
        if (isHttpError(error)) {
            return `Registry request failed (HTTP ${error.status})`;
        }
        if (!isAxiosError(error)) return error;
        const status = error.response?.status;
        return typeof status === 'number'
            ? `Registry request failed (HTTP ${status})`
            : 'Registry request failed';
    }

    /**
     * Watch main method.
     * @returns {Promise<any[]>}
     */
    abstract watch(): Promise<any[]>;

    abstract getContainers(): Promise<Container[]>;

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

    protected abstract checkContainer(container: Container): Promise<any>;
}

export default Watcher;
