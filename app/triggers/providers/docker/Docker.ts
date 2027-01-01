import parse from '../../../model/imageRef';
import Dockerode from 'dockerode';
import Trigger, { TriggerConfiguration, RollbackReport } from '../Trigger';
import { ComponentConfiguration } from '../../../registry/Component';
import * as event from '../../../event';
import { getState } from '../../../registry';
import { Container, ContainerImage, fullName } from '../../../model/container';
import { getUpstreamRefusalReason } from '../upstream';
import { Docker as DockerWatcher } from '../../../watchers/providers/docker/Docker';
import Registry from '../../../registries/Registry';
import { Logger } from 'pino';
import {
    HookManager,
    hookSchema,
    Hook,
    HookContext,
} from '../../hooks/HookManager';
import {
    extractImageLabels,
    filterSensitiveLabels,
    verifyContainerLabelsLive,
} from '../../../watchers/providers/docker/labelSanitizer';
import {
    SELF_UPDATE_HELPER_NAME,
    SELF_UPDATE_PAYLOAD_ENV,
    SELF_UPDATE_PRUNE_LABEL,
    SelfUpdatePayload,
    getSelfContainerId,
    isSelfContainer,
} from './self';
import {
    buildHelperNetworkAndHostConfig,
    buildMultiNetworkFallbackPlan,
    createContainerWithMultiNetworkFallback,
    getEndpointIPv4Address,
    isDockerGeneratedMacAddress,
    resolveTlsCertBinds,
    sanitizeEndpointConfig,
    shouldForwardMacAddress,
} from './network';
export {
    getEndpointIPv4Address,
    isDockerGeneratedMacAddress,
    shouldForwardMacAddress,
} from './network';
import {
    RollbackConfig,
    SwapOutcome,
    replaceContainerWithHealthGate,
    resolveRollbackConfig,
} from './rollback';
import {
    DependentNetworkMeta,
    buildDependentContainer,
    findNetworkModeDependents,
    planNetworkDependencyWaves,
    resolveUpdatedNetworkMode,
} from './networkCascade';

const MAX_PULL_RATE_LIMIT_RETRIES = 3;
const PULL_RATE_LIMIT_BACKOFF_BASE_MS = 2000;
const MAX_PULL_RETRY_AFTER_MS = 60000;

const RATE_LIMIT_MESSAGE = /toomanyrequests|too many requests|HTTP code 429/i;
const RETRY_AFTER_MESSAGE = /retry-after:\s*([\d.]+)\s*(µs|us|ms|s)?/i;

const inFlightImagePreloads = new Map<string, Promise<void>>();

export interface PreloadTarget {
    imageFullName: string;
    fallbackIndexImageFullName?: string;
    canInspectLocally: boolean;
}

/**
 * Whether a pull failed because the registry rate limited it. The daemon reports this
 * either as the HTTP status of /images/create or as a message in the progress stream
 * (GHCR: "toomanyrequests: retry-after: 267.922µs, allowed: 44000/minute").
 */
export function isPullRateLimited(error: unknown): boolean {
    const e = error as { statusCode?: number; message?: string } | undefined;
    return e?.statusCode === 429 || RATE_LIMIT_MESSAGE.test(e?.message ?? '');
}

/**
 * The retry-after the registry put in a rate-limit message, in milliseconds, or
 * undefined when there is none.
 */
export function getPullRetryAfterMs(error: unknown): number | undefined {
    const match = RETRY_AFTER_MESSAGE.exec(
        (error as { message?: string } | undefined)?.message ?? '',
    );
    if (!match) {
        return undefined;
    }
    const value = Number(match[1]);
    const unit = (match[2] ?? 's').toLowerCase();
    if (unit === 'µs' || unit === 'us') {
        return value / 1000;
    }
    return unit === 'ms' ? value : value * 1000;
}

/**
 * Check if two command / entrypoint definitions are equivalent.
 */
function areCommandArraysEqual(
    a?: string[] | string | null,
    b?: string[] | string | null,
): boolean {
    if (a === b) {
        return true;
    }
    if (!a && !b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    const arrA = Array.isArray(a) ? a : [a];
    const arrB = Array.isArray(b) ? b : [b];
    if (arrA.length !== arrB.length) {
        return false;
    }
    return arrA.every((val, index) => val === arrB[index]);
}

function normalizeCommand(
    cmd?: string[] | string | null,
): string[] | undefined {
    if (!cmd) {
        return undefined;
    }
    return Array.isArray(cmd) ? cmd : [cmd];
}

/**
 * Reconcile container Env against old and new image Env.
 * User overrides (envs added or changed in container compared to old image)
 * are overlaid on top of new image default envs.
 */
export function reconcileEnv(
    containerEnv?: string[],
    oldImageEnv?: string[],
    newImageEnv?: string[],
): string[] {
    const currentEnvs = containerEnv || [];
    const oldEnvs = oldImageEnv || [];
    const newEnvs = newImageEnv || [];

    // Map old image env by key
    const oldEnvMap = new Map<string, string>();
    for (const env of oldEnvs) {
        const index = env.indexOf('=');
        const key = index === -1 ? env : env.substring(0, index);
        oldEnvMap.set(key, env);
    }

    // Determine user overrides: env in container that was not in old image or changed
    const userOverrides = new Map<string, string>();
    for (const env of currentEnvs) {
        const index = env.indexOf('=');
        const key = index === -1 ? env : env.substring(0, index);
        if (!oldEnvMap.has(key) || oldEnvMap.get(key) !== env) {
            userOverrides.set(key, env);
        }
    }

    // Reconcile: start with new image envs, replacing any that are overridden by user
    const reconciledEnvs: string[] = [];
    const appliedKeys = new Set<string>();

    for (const env of newEnvs) {
        const index = env.indexOf('=');
        const key = index === -1 ? env : env.substring(0, index);
        if (userOverrides.has(key)) {
            reconciledEnvs.push(userOverrides.get(key)!);
            appliedKeys.add(key);
        } else {
            reconciledEnvs.push(env);
            appliedKeys.add(key);
        }
    }

    // Append remaining user overrides not present in new image
    for (const [key, env] of userOverrides.entries()) {
        if (!appliedKeys.has(key)) {
            reconciledEnvs.push(env);
            appliedKeys.add(key);
        }
    }

    return reconciledEnvs;
}

/**
 * Reconcile container Labels against old and new image Labels.
 * User overrides (labels added or changed in container compared to old image)
 * are overlaid on top of non-sensitive new image default labels.
 * Sensitive WUD/orchestrator labels from the new image are stripped so recreating
 * a container never promotes image-baked control labels into container overrides.
 */
export function reconcileLabels(
    containerLabels?: Record<string, string>,
    oldImageLabels?: Record<string, string>,
    newImageLabels?: Record<string, string>,
): Record<string, string> {
    const currentLabels = containerLabels || {};
    const oldLabels = oldImageLabels || {};
    const safeNewLabels = filterSensitiveLabels(newImageLabels);

    const userOverrides: Record<string, string> = {};
    for (const [key, value] of Object.entries(currentLabels)) {
        if (
            !Object.prototype.hasOwnProperty.call(oldLabels, key) ||
            oldLabels[key] !== value
        ) {
            userOverrides[key] = value;
        }
    }

    return {
        ...safeNewLabels,
        ...userOverrides,
    };
}

/**
 * Reconcile container Cmd against old and new image Cmd.
 * If container Cmd equals old image Cmd, adopts new image Cmd.
 * Otherwise, preserves user custom container Cmd.
 */
export function reconcileCmd(
    containerCmd?: string[] | string | null,
    oldImageCmd?: string[] | string | null,
    newImageCmd?: string[] | string | null,
): string[] | undefined {
    if (areCommandArraysEqual(containerCmd, oldImageCmd)) {
        return normalizeCommand(newImageCmd);
    }
    return normalizeCommand(containerCmd);
}

/**
 * Reconcile container Entrypoint against old and new image Entrypoint.
 * If container Entrypoint equals old image Entrypoint, adopts new image Entrypoint.
 * Otherwise, preserves user custom container Entrypoint.
 */
export function reconcileEntrypoint(
    containerEntrypoint?: string[] | string | null,
    oldImageEntrypoint?: string[] | string | null,
    newImageEntrypoint?: string[] | string | null,
): string[] | undefined {
    if (areCommandArraysEqual(containerEntrypoint, oldImageEntrypoint)) {
        return normalizeCommand(newImageEntrypoint);
    }
    return normalizeCommand(containerEntrypoint);
}

/**
 * Check if a healthcheck field value represents an unset/zero value in Docker inspect payloads.
 */
function isUnsetHealthcheckValue(value: unknown): boolean {
    return (
        value === undefined ||
        value === null ||
        value === 0 ||
        (Array.isArray(value) && value.length === 0)
    );
}

/**
 * Check if two values of a healthcheck field are equivalent.
 */
export function areHealthcheckValuesEqual(a: unknown, b: unknown): boolean {
    if (isUnsetHealthcheckValue(a) && isUnsetHealthcheckValue(b)) {
        return true;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
        return (
            a.length === b.length &&
            a.every((value, index) => value === b[index])
        );
    }
    return a === b;
}

/**
 * Check if a healthcheck Test command explicitly disables healthchecks (`['NONE']`).
 */
function isDisabledHealthcheckTest(test: unknown): boolean {
    return (
        Array.isArray(test) &&
        test.length === 1 &&
        typeof test[0] === 'string' &&
        test[0].toUpperCase() === 'NONE'
    );
}

/**
 * Reconcile container Healthcheck against old and new image Healthcheck.
 * Docker copies the image HEALTHCHECK into the container, field by field,
 * wherever the user did not set a value. User overrides (fields added or
 * changed in container compared to old image) are overlaid on top of new
 * image default fields.
 */
export function reconcileHealthcheck(
    containerHealthcheck?: Dockerode.HealthConfig | null,
    oldImageHealthcheck?: Dockerode.HealthConfig | null,
    newImageHealthcheck?: Dockerode.HealthConfig | null,
): Dockerode.HealthConfig | undefined {
    const oldHealthcheck: Record<string, unknown> = {
        ...oldImageHealthcheck,
    };

    const userOverrides: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(containerHealthcheck || {})) {
        if (isUnsetHealthcheckValue(value)) {
            continue;
        }
        const oldValue = Object.prototype.hasOwnProperty.call(
            oldHealthcheck,
            field,
        )
            ? oldHealthcheck[field]
            : undefined;
        if (!areHealthcheckValuesEqual(value, oldValue)) {
            userOverrides[field] = Array.isArray(value) ? [...value] : value;
        }
    }

    if (isDisabledHealthcheckTest(userOverrides.Test)) {
        return { Test: ['NONE'] };
    }

    const baseHealthcheck: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(newImageHealthcheck || {})) {
        if (isUnsetHealthcheckValue(value)) {
            continue;
        }
        baseHealthcheck[field] = Array.isArray(value) ? [...value] : value;
    }

    const reconciledHealthcheck: Dockerode.HealthConfig = {
        ...baseHealthcheck,
        ...userOverrides,
    };

    if (
        !Array.isArray(reconciledHealthcheck.Test) ||
        reconciledHealthcheck.Test.length === 0
    ) {
        return undefined;
    }

    if (isDisabledHealthcheckTest(reconciledHealthcheck.Test)) {
        return { Test: ['NONE'] };
    }

    return reconciledHealthcheck;
}

export interface DockerProgressDetail {
    current?: number;
    total?: number;
    [key: string]: unknown;
}

export interface DockerProgressEvent {
    id?: string;
    status?: string;
    progress?: string;
    progressDetail?: DockerProgressDetail;
    error?: string;
    errorDetail?: {
        message?: string;
        code?: number;
    };
    [key: string]: unknown;
}

interface LayerProgressState {
    lastStatus?: string;
    lastProgress?: string;
    lastLogTime: number;
}

/**
 * Creates a rate-limited progress logger for Docker image pull streams.
 * Status changes (e.g. Pulling fs layer -> Downloading -> Download complete -> Extracting -> Pull complete)
 * are logged immediately. In-flight progress updates for the same status are throttled by throttleMs.
 *
 * @param logContainer - Logger instance
 * @param throttleMs - Throttle interval in milliseconds for in-progress updates (default: 2000ms)
 */
export function createPullProgressLogger(
    logContainer: Logger,
    throttleMs = 2000,
): (event: DockerProgressEvent) => void {
    const layerStates = new Map<string, LayerProgressState>();
    let lastGlobalStatus: string | undefined;
    let lastGlobalProgress: string | undefined;
    let lastGlobalLogTime = 0;

    return (event: DockerProgressEvent): void => {
        if (!event || (!event.status && !event.id)) {
            return;
        }

        const now = Date.now();

        let progressText = '';
        if (event.progress) {
            progressText = ` ${event.progress}`;
        } else if (
            typeof event.progressDetail?.current === 'number' &&
            typeof event.progressDetail?.total === 'number' &&
            event.progressDetail.total > 0
        ) {
            const pct = Math.round(
                (event.progressDetail.current / event.progressDetail.total) *
                    100,
            );
            progressText = ` [${pct}%]`;
        }

        if (event.id) {
            const state = layerStates.get(event.id);
            const statusChanged = !state || state.lastStatus !== event.status;

            if (statusChanged) {
                layerStates.set(event.id, {
                    lastStatus: event.status,
                    lastProgress: progressText,
                    lastLogTime: now,
                });
            } else if (
                progressText &&
                progressText !== state.lastProgress &&
                (throttleMs <= 0 || now - state.lastLogTime >= throttleMs)
            ) {
                state.lastProgress = progressText;
                state.lastLogTime = now;
            } else {
                return;
            }

            const statusPart = event.status ? `: ${event.status}` : '';
            logContainer.info(`Layer ${event.id}${statusPart}${progressText}`);
        } else if (event.status) {
            const statusChanged = lastGlobalStatus !== event.status;

            if (statusChanged) {
                lastGlobalStatus = event.status;
                lastGlobalProgress = progressText;
                lastGlobalLogTime = now;
            } else if (
                progressText &&
                progressText !== lastGlobalProgress &&
                (throttleMs <= 0 || now - lastGlobalLogTime >= throttleMs)
            ) {
                lastGlobalProgress = progressText;
                lastGlobalLogTime = now;
            } else {
                return;
            }

            const prefix = event.status.startsWith('Status:') ? '' : 'Status: ';
            logContainer.info(`${prefix}${event.status}${progressText}`);
        }
    };
}

export interface SettledContainerFailure {
    container: Container;
    result: PromiseRejectedResult;
}

/**
 * Collect rejected entries from a `Promise.allSettled` batch result alongside
 * their corresponding containers.
 */
export function collectSettledFailures(
    containers: Container[],
    results: PromiseSettledResult<unknown>[],
): SettledContainerFailure[] {
    const failures: SettledContainerFailure[] = [];
    for (let index = 0; index < results.length; index++) {
        const result = results[index];
        if (result.status === 'rejected') {
            failures.push({ result, container: containers[index] });
        }
    }
    return failures;
}

/**
 * Throw when a multi-container batch/wave has failures.
 *
 * - 0 failures: returns without throwing.
 * - 1 failure: rethrows the original rejection reason as-is.
 * - 2+ failures: throws an Error formatted as
 *   `<count> <summary> (<name>: <message>; ...)`.
 */
export function throwAggregatedFailures(
    failures: SettledContainerFailure[],
    summary: string,
): void {
    if (failures.length === 0) {
        return;
    }
    if (failures.length === 1) {
        throw failures[0].result.reason;
    }
    const details = failures
        .map(
            ({ container, result }) =>
                `${container.name}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        )
        .join('; ');
    throw new Error(`${failures.length} ${summary} (${details})`);
}

export interface DockerConfiguration extends TriggerConfiguration {
    prune?: boolean;
    dryrun?: boolean;
    autoremovetimeout?: number;
    multinetworkfallback?: boolean;
    selfupdate?: boolean;
    selfupdatetimeout?: number;
    hooks?: Hook[];
    allowlabelhooks?: boolean;
    allowcrosscontainerhooks?: boolean;
    rollback?: boolean;
    rollbackwindow?: number;
    rollbackinterval?: number;
    rollbackgrace?: number;
}

/**
 * Options controlling a single container update.
 */
export interface PerformUpdateOptions {
    /** Keep the old container as a rollback source (`<name>-wud-old-<ts>`). */
    archive?: boolean;
    /** Keep the archive after a healthy verdict (caller commits/reverts later). */
    keepArchive?: boolean;
    /** Gate the replacement health (defaults to true). */
    gateHealth?: boolean;
    /** Resolved rollback configuration enabling the gated path. */
    gate?: RollbackConfig;
    /** Defer the old-image prune until after the verdict. */
    deferPrune?: boolean;
    /** Run the pre/post update hooks (defaults to true). */
    runHooks?: boolean;
    /** Emit container update lifecycle events (defaults to true). */
    emitEvents?: boolean;
    /** Recreate the container with its current image without update/pull/prune steps. */
    recreateOnly?: boolean;
    /** Recreate even if the newly pulled image ID matches the running container (e.g. to re-attach a replaced network_mode provider). */
    forceRecreate?: boolean;
    /** Resolve an updated HostConfig.NetworkMode before recreating the container. */
    resolveNetworkMode?: () => Promise<string | undefined>;
    /** Emit container rollback event and warnings (defaults to true). */
    emitRollback?: boolean;
    /** Cascade-recreate containers sharing this container's network namespace (defaults to true for `docker` trigger). */
    cascadeNetworkDependents?: boolean;
    /** Container IDs already scheduled in the current batch (updated in their own wave instead of via cascade). */
    batchContainerIds?: Set<string>;
    /** Callback invoked after a container is successfully replaced with a new ID. */
    onContainerReplaced?: (oldId: string, newId: string) => void;
}

/**
 * Replace a Docker container with an updated one.
 */
class Docker extends Trigger {
    declare public configuration: DockerConfiguration;

    constructor() {
        super();
        this.type = 'docker';
    }

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            prune: this.joi.boolean().default(false),
            dryrun: this.joi.boolean().default(false),
            autoremovetimeout: this.joi.number().default(10_000),
            multinetworkfallback: this.joi.boolean().default(true),
            selfupdate: this.joi.boolean().default(false),
            selfupdatetimeout: this.joi.number().default(120_000),
            hooks: this.joi.array().items(hookSchema).optional(),
            allowlabelhooks: this.joi.boolean().default(true),
            allowcrosscontainerhooks: this.joi.boolean().default(false),
            rollback: this.joi.boolean().default(false),
            rollbackwindow: this.joi.number().integer().min(1).default(300_000),
            rollbackinterval: this.joi
                .number()
                .integer()
                .min(1)
                .default(10_000),
            rollbackgrace: this.joi.number().integer().min(1).default(10_000),
        });
    }

    /**
     * Sanitize sensitive hook commands in configuration.
     */
    maskConfiguration(
        configuration?: ComponentConfiguration,
    ): ComponentConfiguration {
        const config = configuration || this.configuration;
        if (!Array.isArray(config.hooks)) {
            return config;
        }
        return {
            ...config,
            hooks: config.hooks.map((hook: unknown) => {
                if (typeof hook === 'string') {
                    return Docker.mask(hook);
                }
                if (
                    hook &&
                    typeof hook === 'object' &&
                    'command' in hook &&
                    typeof (hook as { command?: unknown }).command === 'string'
                ) {
                    return {
                        ...(hook as Record<string, unknown>),
                        command: Docker.mask(
                            (hook as { command: string }).command,
                        ),
                    };
                }
                return hook;
            }),
        };
    }

    /**
     * Build a hardened HookContext carrying provenance verification status,
     * self-container ID, and trigger hook policy flags.
     */
    protected buildHookContext(
        dockerApi: Dockerode | undefined,
        log: Logger,
        labelProvenanceVerified: boolean,
        selfContainerId?: string,
    ): HookContext {
        return {
            triggerName: this.name,
            dockerApi,
            log,
            selfContainerId,
            labelProvenanceVerified,
            allowLabelHooks: this.configuration.allowlabelhooks !== false,
            allowCrossContainerHooks:
                this.configuration.allowcrosscontainerhooks === true,
        };
    }

    /**
     * Resolve the effective rollback configuration for a container.
     */
    resolveRollback(container: Container): RollbackConfig {
        return resolveRollbackConfig(container, {
            rollback: this.configuration.rollback === true,
            rollbackwindow: this.configuration.rollbackwindow ?? 300_000,
            rollbackinterval: this.configuration.rollbackinterval ?? 10_000,
            rollbackgrace: this.configuration.rollbackgrace ?? 10_000,
        });
    }

    /**
     * Get watcher responsible for the container.
     */

    getWatcher(container: Container): DockerWatcher | undefined {
        return getState().watcher[`docker.${container.watcher}`] as
            DockerWatcher | undefined;
    }

    /**
     * Get current container.
     */
    async getCurrentContainer(
        dockerApi: Dockerode,
        container: Container,
    ): Promise<Dockerode.Container> {
        this.log.debug(`Get container ${container.id}`);
        try {
            return await dockerApi.getContainer(container.id);
        } catch (e) {
            this.log.warn(`Error when getting container ${container.id}`);
            throw e;
        }
    }

    /**
     * Inspect container.
     */
    async inspectContainer(
        container: Dockerode.Container,
        logContainer: Logger,
    ): Promise<Dockerode.ContainerInspectInfo> {
        this.log.debug(`Inspect container ${container.id}`);
        try {
            return await container.inspect();
        } catch (e) {
            logContainer.warn(
                `Error when inspecting container ${container.id}`,
            );
            throw e;
        }
    }

    /**
     * Inspect image (returns undefined if inspection fails).
     */
    async inspectImage(
        dockerApi: Dockerode,
        imageRef: string | undefined,
        logContainer: Logger,
    ): Promise<Dockerode.ImageInspectInfo | undefined> {
        if (!imageRef) {
            return undefined;
        }
        if (!dockerApi || typeof dockerApi.getImage !== 'function') {
            return undefined;
        }
        this.log.debug(`Inspect image ${imageRef}`);
        try {
            const image = await dockerApi.getImage(imageRef);
            if (!image || typeof image.inspect !== 'function') {
                return undefined;
            }
            return await image.inspect();
        } catch (e: any) {
            const fqRef = this.getFullyQualifiedImage(imageRef);
            if (fqRef && fqRef !== imageRef) {
                try {
                    const fqImage = await dockerApi.getImage(fqRef);
                    if (fqImage && typeof fqImage.inspect === 'function') {
                        return await fqImage.inspect();
                    }
                } catch {
                    // Fall through to logging the original error
                }
            }
            logContainer.warn(
                `Unable to inspect image ${imageRef} (${e.message})`,
            );
            return undefined;
        }
    }

    /**
     * Prune previous image versions.
     */
    async pruneImages(
        dockerApi: Dockerode,
        registry: Registry,
        container: Container,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info('Pruning previous tags');
        try {
            // Get all pulled images
            const images = await dockerApi.listImages();

            // Find all pulled images to remove
            const imagesToRemove = images
                .filter((image) => {
                    // Exclude images without repo tags
                    if (!image.RepoTags || image.RepoTags.length === 0) {
                        return false;
                    }
                    const imageParsed = parse(image.RepoTags[0]);
                    if (!imageParsed) {
                        return false;
                    }
                    const imageNormalized = registry.normalizeImage({
                        registry: {
                            url: imageParsed.domain ? imageParsed.domain : '',
                        },
                        tag: {
                            value: imageParsed.tag,
                        },
                        name: imageParsed.path,
                    } as ContainerImage);

                    // Exclude different registries
                    if (
                        imageNormalized.registry.name !==
                        container.image.registry.name
                    ) {
                        return false;
                    }

                    // Exclude different names
                    if (imageNormalized.name !== container.image.name) {
                        return false;
                    }

                    // Exclude current container image
                    if (
                        imageNormalized.tag.value ===
                        container.updateKind.localValue
                    ) {
                        return false;
                    }

                    // Exclude candidate image
                    if (
                        imageNormalized.tag.value ===
                        container.updateKind.remoteValue
                    ) {
                        return false;
                    }
                    return true;
                })
                .map((imageToRemove) => dockerApi.getImage(imageToRemove.Id));
            await Promise.all(
                imagesToRemove.map((imageToRemove) => {
                    logContainer.info(
                        `Prune image ${(imageToRemove as any).name || imageToRemove.id}`,
                    );
                    return imageToRemove.remove();
                }),
            );
        } catch (e: any) {
            logContainer.warn(
                `Some errors occurred when trying to prune previous tags (${e.message})`,
            );
        }
    }

    /**
     * Pull new image.
     *
     * With a registry, the pull waits its turn in that registry's pull queue and a rate
     * limited pull is retried (it runs before the container is touched, so a retry costs
     * no downtime). A watch run fires the trigger for every updated container at once;
     * left unqueued, those pulls burst the registry and GHCR answers with 429s.
     */
    async pullImage(
        dockerApi: Dockerode,
        auth: Dockerode.AuthConfig | undefined,
        newImage: string,
        logContainer: Logger,
        registry?: Registry,
    ): Promise<void> {
        if (!registry) {
            return this.pullImageOnce(dockerApi, auth, newImage, logContainer);
        }
        for (let retry = 0; ; retry += 1) {
            let delay: number | undefined;
            try {
                return await registry.withPullPermit(async () => {
                    try {
                        return await this.pullImageOnce(
                            dockerApi,
                            auth,
                            newImage,
                            logContainer,
                        );
                    } catch (e: unknown) {
                        if (
                            isPullRateLimited(e) &&
                            retry < MAX_PULL_RATE_LIMIT_RETRIES
                        ) {
                            const retryAfter = getPullRetryAfterMs(e);
                            if (
                                retryAfter === undefined ||
                                retryAfter <= MAX_PULL_RETRY_AFTER_MS
                            ) {
                                delay = Math.max(
                                    retryAfter ?? 0,
                                    this.getPullBackoffMs(retry),
                                );
                                registry.deferPulls(delay);
                            }
                        }
                        throw e;
                    }
                });
            } catch (e: unknown) {
                if (
                    !isPullRateLimited(e) ||
                    retry >= MAX_PULL_RATE_LIMIT_RETRIES
                ) {
                    throw e;
                }
                const retryAfter = getPullRetryAfterMs(e);
                if (
                    retryAfter !== undefined &&
                    retryAfter > MAX_PULL_RETRY_AFTER_MS
                ) {
                    logContainer.warn(
                        `Pull rate limited; Retry-After exceeds ${MAX_PULL_RETRY_AFTER_MS}ms, deferring until the next check`,
                    );
                    throw e;
                }
                // GHCR's retry-after is often microseconds: honor it only as a floor.
                const backoffDelay =
                    delay ??
                    Math.max(retryAfter ?? 0, this.getPullBackoffMs(retry));
                logContainer.warn(
                    `Pull rate limited; retry ${retry + 1}/${MAX_PULL_RATE_LIMIT_RETRIES} in ${backoffDelay}ms`,
                );
            }
        }
    }

    private getPullBackoffMs(retry: number) {
        const exponentialDelay = PULL_RATE_LIMIT_BACKOFF_BASE_MS * 2 ** retry;
        return Math.round(
            exponentialDelay / 2 + (Math.random() * exponentialDelay) / 2,
        );
    }

    async pullImageOnce(
        dockerApi: Dockerode,
        auth: Dockerode.AuthConfig | undefined,
        newImage: string,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info(`Pull image ${newImage}`);
        try {
            const pullStream = await dockerApi.pull(newImage, {
                authconfig: auth,
            });

            const onProgress = createPullProgressLogger(logContainer);

            await new Promise<void>((resolve, reject) => {
                dockerApi.modem.followProgress(
                    pullStream,
                    (
                        err: Error | null,
                        output?: Array<{
                            error?: string;
                            errorDetail?: { message?: string };
                        }>,
                    ) => {
                        if (err) {
                            return reject(
                                err instanceof Error
                                    ? err
                                    : new Error(String(err)),
                            );
                        }
                        if (output && Array.isArray(output)) {
                            const errorItem = output.find(
                                (item) =>
                                    item && (item.error || item.errorDetail),
                            );
                            if (errorItem) {
                                const errorMessage =
                                    errorItem.error ||
                                    errorItem.errorDetail?.message ||
                                    'Error pulling image';
                                return reject(new Error(errorMessage));
                            }
                        }
                        return resolve();
                    },
                    onProgress,
                );
            });
            logContainer.info(`Image ${newImage} pulled with success`);
        } catch (e: unknown) {
            const err = e instanceof Error ? e : new Error(String(e));
            logContainer.warn(
                `Error when pulling image ${newImage} (${err.message})`,
            );
            throw err;
        }
    }

    /**
     * Stop a container.
     */
    async stopContainer(
        container: Dockerode.Container,
        containerName: string,
        containerId: string,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info(
            `Stop container ${containerName} with id ${containerId}`,
        );
        try {
            await container.stop();
            logContainer.info(
                `Container ${containerName} with id ${containerId} stopped with success`,
            );
        } catch (e: any) {
            logContainer.warn(
                `Error when stopping container ${containerName} with id ${containerId}`,
            );
            throw e;
        }
    }

    /**
     * Remove a container.
     */
    async removeContainer(
        container: Dockerode.Container,
        containerName: string,
        containerId: string,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info(
            `Remove container ${containerName} with id ${containerId}`,
        );
        try {
            await container.remove();
            logContainer.info(
                `Container ${containerName} with id ${containerId} removed with success`,
            );
        } catch (e: any) {
            logContainer.warn(
                `Error when removing container ${containerName} with id ${containerId}`,
            );
            throw e;
        }
    }

    /**
     * Wait for a container to be removed.
     */
    async waitContainerRemoved(
        container: Dockerode.Container,
        containerName: string,
        containerId: string,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info(
            `Wait container ${containerName} with id ${containerId}`,
        );
        try {
            await container.wait({
                condition: 'removed',
                abortSignal: AbortSignal.timeout(
                    this.configuration.autoremovetimeout,
                ),
            });
            logContainer.info(
                `Container ${containerName} with id ${containerId} auto-removed successfully`,
            );
        } catch (e: any) {
            logContainer.warn(
                `Error while waiting for container ${containerName} with id ${containerId}`,
            );
            throw e;
        }
    }

    /**
     * Create a new container.
     */
    async createContainer(
        dockerApi: Dockerode,
        containerToCreate: Dockerode.ContainerCreateOptions,
        containerName: string,
        logContainer: Logger,
    ): Promise<Dockerode.Container> {
        logContainer.info(`Create container ${containerName}`);
        try {
            const containerOptions = {
                ...containerToCreate,
                Image: containerToCreate.Image
                    ? this.getFullyQualifiedImage(containerToCreate.Image)
                    : containerToCreate.Image,
            };
            const newContainer =
                await dockerApi.createContainer(containerOptions);
            logContainer.info(
                `Container ${containerName} recreated on new image with success`,
            );
            return newContainer;
        } catch (e: any) {
            logContainer.warn(
                `Error when creating container ${containerName} (${e.message})`,
            );
            throw e;
        }
    }

    /**
     * Sanitize endpoint config so it can be reused on create/connect calls.
     */
    sanitizeEndpointConfig(
        endpointConfig: Dockerode.EndpointSettings | undefined,
        currentContainerId: string | undefined,
    ) {
        return sanitizeEndpointConfig(endpointConfig, currentContainerId);
    }

    /**
     * Build fallback plan for multi-network containers.
     */
    buildMultiNetworkFallbackPlan(
        containerToCreate: Dockerode.ContainerCreateOptions,
        currentContainerId: string | undefined,
    ) {
        return buildMultiNetworkFallbackPlan(
            containerToCreate,
            currentContainerId,
        );
    }

    /**
     * Create a container and fallback to sequential network attach for daemon/API combinations
     * that reject multiple endpoints in createContainer.
     */
    async createContainerWithMultiNetworkFallback(
        dockerApi: Dockerode,
        containerToCreate: Dockerode.ContainerCreateOptions,
        currentContainerSpec: Dockerode.ContainerInspectInfo,
        containerName: string,
        logContainer: Logger,
    ): Promise<Dockerode.Container> {
        return createContainerWithMultiNetworkFallback(
            dockerApi,
            containerToCreate,
            currentContainerSpec,
            containerName,
            logContainer,
            {
                multinetworkfallback:
                    this.configuration.multinetworkfallback === true,
                createContainer: (createOptions) =>
                    this.createContainer(
                        dockerApi,
                        createOptions,
                        containerName,
                        logContainer,
                    ),
            },
        );
    }

    /**
     * Start container.
     */
    async startContainer(
        container: Dockerode.Container,
        containerName: string,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info(`Start container ${containerName}`);
        try {
            await container.start();
            logContainer.info(
                `Container ${containerName} started with success`,
            );
        } catch (e: any) {
            logContainer.warn(`Error when starting container ${containerName}`);
            throw e;
        }
    }

    /**
     * Remove an image.
     */
    async removeImage(
        dockerApi: Dockerode,
        imageToRemove: string,
        logContainer: Logger,
    ): Promise<void> {
        logContainer.info(`Remove image ${imageToRemove}`);
        try {
            const image = await dockerApi.getImage(imageToRemove);
            await image.remove();
            logContainer.info(`Image ${imageToRemove} removed with success`);
        } catch (e: any) {
            logContainer.warn(`Error when removing image ${imageToRemove}`);
            throw e;
        }
    }

    /**
     * Resolve the exact, fully qualified image reference.
     * On Docker 29 with containerd image store active by default, Docker stores
     * pulled images with their canonical reference (e.g. docker.io/library/nginx:1.31.2).
     * Recreating containers with unqualified names (e.g. nginx:1.31.2) causes
     * HTTP 404 No such image.
     */
    getFullyQualifiedImage(
        image?: string,
        imageSpec?: Dockerode.ImageInspectInfo,
    ): string {
        if (!image) {
            return '';
        }
        if (image.startsWith('sha256:')) {
            return image;
        }

        if (/^sha256:/i.test(image) || /^[a-f0-9]{64}$/i.test(image)) {
            return image;
        }

        // 1. If inspect spec of the pulled image is available, look for a matching RepoTag
        if (imageSpec?.RepoTags && imageSpec.RepoTags.length > 0) {
            if (imageSpec.RepoTags.includes(image)) {
                return image;
            }
            const matchingTag = imageSpec.RepoTags.find((repoTag) => {
                if (repoTag === image) {
                    return true;
                }
                if (repoTag.endsWith(`/${image}`)) {
                    return true;
                }
                if (repoTag.endsWith(`/library/${image}`)) {
                    return true;
                }
                return false;
            });
            if (matchingTag) {
                return matchingTag;
            }
        }

        // 2. Separate tag or digest from the repository path
        let repo = image;
        let suffix = '';

        if (image.includes('@')) {
            const atIndex = image.indexOf('@');
            repo = image.substring(0, atIndex);
            suffix = image.substring(atIndex);
        } else if (image.includes(':')) {
            const slashIndex = image.indexOf('/');
            const lastColonIndex = image.lastIndexOf(':');
            if (slashIndex === -1 || lastColonIndex > slashIndex) {
                repo = image.substring(0, lastColonIndex);
                suffix = image.substring(lastColonIndex);
            }
        }

        const parts = repo.split('/');

        // Single part: e.g. 'nginx' -> 'docker.io/library/nginx'
        if (parts.length === 1) {
            return `docker.io/library/${parts[0]}${suffix}`;
        }

        // Two parts: e.g. 'bitnami/redis', 'library/nginx', 'ghcr.io/app', 'localhost:5000/app'
        if (parts.length === 2) {
            const [first, second] = parts;
            if (
                first.includes('.') ||
                first.includes(':') ||
                first === 'localhost'
            ) {
                if (first === 'docker.io' && !second.includes('/')) {
                    return `docker.io/library/${second}${suffix}`;
                }
                return `${repo}${suffix}`;
            }
            if (first === 'library') {
                return `docker.io/library/${second}${suffix}`;
            }
            return `docker.io/${first}/${second}${suffix}`;
        }

        // Three or more parts: e.g. 'docker.io/library/nginx', 'ghcr.io/org/repo'
        return `${repo}${suffix}`;
    }

    /**
     * Clone container specs.
     */
    cloneContainer(
        currentContainer: Dockerode.ContainerInspectInfo,
        newImage: string,
        oldImageSpec?: Dockerode.ImageInspectInfo,
        newImageSpec?: Dockerode.ImageInspectInfo,
    ): Dockerode.ContainerCreateOptions {
        const containerName = currentContainer.Name.replace('/', '');
        const fullyQualifiedImage = this.getFullyQualifiedImage(
            newImage,
            newImageSpec,
        );
        const containerClone: Dockerode.ContainerCreateOptions = {
            ...currentContainer.Config,
            name: containerName,
            Image: fullyQualifiedImage,
            HostConfig: currentContainer.HostConfig
                ? { ...currentContainer.HostConfig }
                : undefined,
            NetworkingConfig: {
                EndpointsConfig: currentContainer.NetworkSettings?.Networks,
            },
        };

        if (oldImageSpec && newImageSpec) {
            containerClone.Env = reconcileEnv(
                currentContainer.Config?.Env,
                oldImageSpec.Config?.Env,
                newImageSpec.Config?.Env,
            );
            containerClone.Labels = reconcileLabels(
                currentContainer.Config?.Labels,
                extractImageLabels(oldImageSpec),
                extractImageLabels(newImageSpec),
            );
            const reconciledCmd = reconcileCmd(
                currentContainer.Config?.Cmd,
                oldImageSpec.Config?.Cmd,
                newImageSpec.Config?.Cmd,
            );
            if (reconciledCmd !== undefined) {
                containerClone.Cmd = reconciledCmd;
            } else {
                delete containerClone.Cmd;
            }
            const reconciledEntrypoint = reconcileEntrypoint(
                currentContainer.Config?.Entrypoint,
                oldImageSpec.Config?.Entrypoint,
                newImageSpec.Config?.Entrypoint,
            );
            if (reconciledEntrypoint !== undefined) {
                containerClone.Entrypoint = reconciledEntrypoint;
            } else {
                delete containerClone.Entrypoint;
            }
            const reconciledHealthcheck = reconcileHealthcheck(
                currentContainer.Config?.Healthcheck,
                oldImageSpec.Config?.Healthcheck,
                newImageSpec.Config?.Healthcheck,
            );
            if (reconciledHealthcheck !== undefined) {
                containerClone.Healthcheck = reconciledHealthcheck;
            } else {
                delete containerClone.Healthcheck;
            }
        } else if (currentContainer.Config?.Labels) {
            // Fail closed when old or new image specs cannot be inspected:
            // never copy unverified sensitive labels onto the recreated container.
            containerClone.Labels = filterSensitiveLabels(
                currentContainer.Config.Labels,
            );
        }

        if (
            containerClone.Labels &&
            newImageSpec?.Id &&
            Object.prototype.hasOwnProperty.call(
                containerClone.Labels,
                'com.docker.compose.image',
            )
        ) {
            containerClone.Labels['com.docker.compose.image'] = newImageSpec.Id;
        }

        if (containerClone.NetworkingConfig?.EndpointsConfig) {
            Object.values(
                containerClone.NetworkingConfig.EndpointsConfig,
            ).forEach((endpointConfig) => {
                if (
                    endpointConfig.Aliases &&
                    endpointConfig.Aliases.length > 0
                ) {
                    endpointConfig.Aliases = endpointConfig.Aliases.filter(
                        (alias: string) =>
                            !currentContainer.Id.startsWith(alias),
                    );
                }
                // Drop the Docker-generated MAC: the replacement gets a new IP and must derive its own (#1461)
                if (
                    endpointConfig.MacAddress &&
                    !shouldForwardMacAddress(
                        endpointConfig.MacAddress,
                        getEndpointIPv4Address(endpointConfig),
                    )
                ) {
                    delete endpointConfig.MacAddress;
                }
            });
        }
        // Same for the legacy container-level MacAddress inherited from Config (deprecated since API 1.44):
        // keep it only when it matches none of the current endpoint addresses, i.e. the user set it.
        if (containerClone.MacAddress) {
            const endpointAddresses = Object.values(
                currentContainer.NetworkSettings?.Networks ?? {},
            ).map((endpointConfig) => getEndpointIPv4Address(endpointConfig));
            if (
                endpointAddresses.some((ipv4Address) =>
                    isDockerGeneratedMacAddress(
                        containerClone.MacAddress,
                        ipv4Address,
                    ),
                )
            ) {
                delete containerClone.MacAddress;
            }
        }
        // Handle situation when container is using network_mode: service:other_service
        if (
            containerClone.HostConfig &&
            containerClone.HostConfig.NetworkMode &&
            containerClone.HostConfig.NetworkMode.startsWith('container:')
        ) {
            delete containerClone.Hostname;
            delete containerClone.ExposedPorts;
        }

        return containerClone;
    }

    /**
     * Get image full name.
     */
    getNewImageFullName(registry: Registry, container: Container) {
        // Tag to pull/run is
        // either the same (when updateKind is digest)
        // or the new one (when updateKind is tag)
        const tagOrDigest =
            container.updateKind?.kind === 'digest'
                ? container.image?.tag?.value
                : (container.updateKind?.remoteValue ??
                  container.result?.tag ??
                  container.image?.tag?.value ??
                  'latest');

        // Rebuild image definition string
        return registry.getImageFullName(container.image, tagOrDigest);
    }

    /**
     * Resolve the id of the container WUD itself runs in (undefined when WUD
     * does not run in a container, or the runtime does not expose it).
     */
    async resolveSelfContainerId(
        dockerApi: Dockerode,
    ): Promise<string | undefined> {
        return getSelfContainerId(dockerApi, this.log);
    }

    /**
     * Hand the swap over to a short-lived helper container.
     *
     * WUD cannot replace its own container in-process: stopping it kills the
     * very process that still has to remove, recreate and start it. The helper
     * runs the image WUD is running *right now* (not the one being installed),
     * so the code performing the swap is always known to support it.
     */
    async spawnSelfUpdateHelper(
        dockerApi: Dockerode,
        watcher: DockerWatcher,
        currentContainerSpec: Dockerode.ContainerInspectInfo,
        containerToCreate: Dockerode.ContainerCreateOptions,
        logContainer: Logger,
    ): Promise<void> {
        const {
            socket: socketPath,
            host,
            port,
            cafile,
            certfile,
            keyfile,
        } = watcher.configuration;
        if (!host && !socketPath) {
            throw new Error(
                'Self-update requires either a Docker socket or host configuration on the watcher',
            );
        }

        const payload: SelfUpdatePayload = {
            containerId: currentContainerSpec.Id,
            createOptions: containerToCreate,
            multinetworkfallback:
                this.configuration.multinetworkfallback !== false,
            healthTimeoutMs: this.configuration.selfupdatetimeout,
        };

        let helperHostConfig: Dockerode.HostConfig;
        let helperNetworkingConfig:
            { EndpointsConfig: Dockerode.EndpointsConfig } | undefined;

        if (host) {
            payload.host = host;
            if (port !== undefined) {
                payload.port = port;
            }
            if (cafile) {
                payload.cafile = cafile;
            }
            if (certfile) {
                payload.certfile = certfile;
            }
            if (keyfile) {
                payload.keyfile = keyfile;
            }

            const tlsBinds = resolveTlsCertBinds(
                currentContainerSpec,
                { cafile, certfile, keyfile },
                logContainer,
            );
            const networkAndHostConfig = buildHelperNetworkAndHostConfig(
                currentContainerSpec,
                {
                    AutoRemove: false,
                    RestartPolicy: { Name: 'no' },
                    ...(tlsBinds.length > 0 ? { Binds: tlsBinds } : {}),
                },
            );
            helperHostConfig = networkAndHostConfig.HostConfig;
            helperNetworkingConfig = networkAndHostConfig.NetworkingConfig;
        } else {
            payload.socketPath = '/var/run/docker.sock';
            helperHostConfig = {
                AutoRemove: false,
                Binds: [`${socketPath}:/var/run/docker.sock`],
                RestartPolicy: { Name: 'no' },
            };
        }

        // A fixed name, plus removing any previous helper first, keeps at most
        // one helper container around. AutoRemove stays false so that if a
        // self-update fails, its logs remain available for diagnostics; on
        // success, the newly started WUD container removes the exited helper
        // (and prunes the previous image when `prune` is enabled).
        const helperName = SELF_UPDATE_HELPER_NAME;
        try {
            await dockerApi
                .getContainer(helperName)
                .remove({ force: true, v: true });
            logContainer.debug(`Removed the previous ${helperName} container`);
        } catch {
            // No helper from a previous run.
        }

        logContainer.info(
            `Delegating the self-update to helper container ${helperName}`,
        );

        const helperCreateOptions: Dockerode.ContainerCreateOptions = {
            name: helperName,
            Image: currentContainerSpec.Image,
            Labels: {
                'wud.watch': 'false',
                ...(this.configuration.prune
                    ? { [SELF_UPDATE_PRUNE_LABEL]: 'true' }
                    : {}),
            },
            Env: [`${SELF_UPDATE_PAYLOAD_ENV}=${JSON.stringify(payload)}`],
            // The helper does not serve HTTP, so the image healthcheck (which
            // curls the API) would only ever mark it unhealthy.
            Healthcheck: { Test: ['NONE'] },
            HostConfig: helperHostConfig,
            ...(helperNetworkingConfig
                ? { NetworkingConfig: helperNetworkingConfig }
                : {}),
        };

        const helper = await this.createContainerWithMultiNetworkFallback(
            dockerApi,
            helperCreateOptions,
            currentContainerSpec,
            helperName,
            logContainer,
        );

        await helper.start();
        logContainer.info(
            `Helper container ${helperName} started; this container is about to be replaced`,
        );
    }

    /**
     * Remove the superseded image (best-effort; failures such as HTTP 409 when
     * another container still references the image are logged and ignored so a
     * completed container update is never marked as failed).
     */
    async removePreviousImage(
        dockerApi: Dockerode,
        registry: Registry,
        container: Container,
        logContainer: Logger,
    ): Promise<void> {
        const tagOrDigestToRemove =
            container.updateKind.kind === 'tag'
                ? container.image.tag.value
                : container.image.digest.repo;

        // Rebuild image definition string
        const oldImage = registry.getImageFullName(
            container.image,
            tagOrDigestToRemove,
        );
        const fqOldImage = this.getFullyQualifiedImage(oldImage);
        try {
            await this.removeImage(dockerApi, fqOldImage, logContainer);
        } catch (e: any) {
            let pruneError = e;
            if (fqOldImage !== oldImage && e?.statusCode !== 409) {
                try {
                    await this.removeImage(dockerApi, oldImage, logContainer);
                    return;
                } catch (fallbackError: any) {
                    if (e?.statusCode === 404 && fallbackError) {
                        pruneError = fallbackError;
                    }
                }
            }
            logContainer.warn(
                `Unable to prune previous image ${oldImage} (${pruneError?.message ?? pruneError})`,
            );
        }
    }

    /**
     * Run the rename-first, health-gated replacement and emit the rollback
     * event when the replacement is restored.
     */
    async replaceWithHealthGate(
        dockerApi: Dockerode,
        registry: Registry | undefined,
        container: Container,
        currentContainer: Dockerode.Container,
        currentContainerSpec: Dockerode.ContainerInspectInfo,
        containerToCreate: Dockerode.ContainerCreateOptions,
        gate: RollbackConfig,
        wasRunning: boolean,
        opts: PerformUpdateOptions,
        logContainer: Logger,
    ): Promise<SwapOutcome> {
        const containerName =
            container.name || currentContainerSpec.Name.replace('/', '');

        const outcome = await replaceContainerWithHealthGate({
            currentContainer,
            currentContainerSpec,
            createOptions: containerToCreate,
            containerName,
            wasRunning,
            gate,
            archive: true,
            keepArchive: opts.keepArchive,
            gateHealth: opts.gateHealth,
            emitRollback: opts.emitRollback,
            createNewContainer: (options) =>
                this.createContainerWithMultiNetworkFallback(
                    dockerApi,
                    options,
                    currentContainerSpec,
                    containerName,
                    logContainer,
                ),
            log: logContainer,
        });

        if (outcome.rolledBack) {
            if (opts.emitRollback !== false) {
                logContainer.warn(
                    `Container ${containerName} rolled back to the previous image (reason: ${outcome.reason}, status: ${outcome.status})`,
                );
                const rollbackReport: RollbackReport = {
                    scope: 'container',
                    container,
                    oldImageRef: currentContainerSpec.Image,
                    newImageRef: containerToCreate.Image,
                    reason: outcome.reason,
                    durationMs: outcome.durationMs,
                    status: outcome.status,
                    error: outcome.error,
                    archiveName: outcome.archiveName,
                };
                event.emitContainerRollback(rollbackReport);
            }
            return outcome;
        }

        // Healthy verdict: deferred prune can now run.
        if (
            opts.recreateOnly !== true &&
            opts.deferPrune === true &&
            opts.keepArchive !== true &&
            this.configuration.prune &&
            registry
        ) {
            await this.pruneImages(
                dockerApi,
                registry,
                container,
                logContainer,
            );
            await this.removePreviousImage(
                dockerApi,
                registry,
                container,
                logContainer,
            );
        }
        return outcome;
    }

    /**
     * Check whether a container has a resolvable new tag or digest to update to.
     */
    hasResolvableUpdate(container: Container): boolean {
        if (!container.updateAvailable) {
            return false;
        }

        const updateKind = container.updateKind?.kind;
        const remoteTag =
            container.updateKind?.remoteValue ?? container.result?.tag;
        const currentTag =
            container.updateKind?.localValue ?? container.image?.tag?.value;
        const remoteDigest =
            container.updateKind?.remoteValue ?? container.result?.digest;
        const currentDigest =
            container.updateKind?.localValue ?? container.image?.digest?.value;

        if (updateKind === 'digest') {
            return Boolean(
                remoteDigest &&
                remoteDigest !== currentDigest &&
                remoteDigest !== '',
            );
        }

        if (updateKind === 'tag') {
            return Boolean(
                remoteTag && remoteTag !== currentTag && remoteTag !== '',
            );
        }

        // Unknown or unspecified updateKind: verify whether either a tag or digest difference is resolvable
        if (remoteTag && remoteTag !== currentTag && remoteTag !== '') {
            return true;
        }
        if (
            remoteDigest &&
            remoteDigest !== currentDigest &&
            remoteDigest !== ''
        ) {
            return true;
        }

        return false;
    }

    /**
     * Replace the container according to the provided options.
     *
     * When a rollback gate is enabled (or `archive` is requested), the old
     * container is kept as a rollback source and the replacement is health
     * gated. Otherwise the historical stop -> remove -> create -> start flow is
     * preserved byte-for-byte.
     */
    async performUpdate(
        container: Container,
        opts: PerformUpdateOptions = {},
    ): Promise<SwapOutcome | undefined> {
        // Child logger for the container to process
        const logContainer = this.log.child({ container: fullName(container) });
        const recreateOnly = opts.recreateOnly === true;

        if (!recreateOnly) {
            if (!container.updateAvailable) {
                logContainer.info(
                    `No update available for container ${fullName(container)} => skip trigger`,
                );
                return undefined;
            }

            if (!this.hasResolvableUpdate(container)) {
                const candidateTag =
                    container.updateKind?.remoteValue ??
                    container.result?.tag ??
                    'null';
                logContainer.info(
                    `No resolvable update for container ${fullName(container)} (newTag: ${candidateTag}) => skip trigger`,
                );
                return undefined;
            }
        }

        // Get watcher
        const watcher = this.getWatcher(container);
        if (!watcher || !watcher.dockerApi) {
            logContainer.error(
                `Watcher ${container.watcher} not found for container ${fullName(container)}`,
            );
            throw new Error(
                `Watcher ${container.watcher} not found for container ${fullName(container)}`,
            );
        }

        // Get dockerApi from watcher
        const { dockerApi } = watcher;

        let registry: Registry | undefined;
        let auth: Dockerode.AuthConfig | undefined;
        let newImage = '';
        if (!recreateOnly) {
            // Get registry configuration
            logContainer.debug(
                `Get ${container.image.registry.name} registry manager`,
            );
            registry = getState().registry[container.image.registry.name];

            logContainer.debug(
                `Get ${container.image.registry.name} registry credentials`,
            );
            auth = await registry.getAuthPull();

            // Rebuild image definition string
            newImage = this.getNewImageFullName(registry, container);
        }

        // Get current container
        const currentContainer = await this.getCurrentContainer(
            dockerApi,
            container,
        );

        if (!currentContainer) {
            logContainer.warn(
                'Unable to update the container because it does not exist',
            );
            return undefined;
        }

        const currentContainerSpec = await this.inspectContainer(
            currentContainer,
            logContainer,
        );
        const currentContainerState = currentContainerSpec.State;

        if (recreateOnly) {
            newImage =
                currentContainerSpec.Config?.Image ||
                currentContainerSpec.Image;
        }

        // Inspect the old image before it can be pruned
        const oldImageSpec = await this.inspectImage(
            dockerApi,
            currentContainerSpec.Image,
            logContainer,
        );

        // Defense-in-depth: live-verify container labels against the immutable image
        // before resolving rollback policy or running any hooks.
        const verifiedLabels = await verifyContainerLabelsLive(
            dockerApi,
            container,
            {
                existingContainerInspect: currentContainerSpec,
                existingImageInspect: oldImageSpec,
                log: logContainer,
            },
        );
        const verifiedContainer = verifiedLabels.container;

        const effectiveGate =
            opts.gate ?? this.resolveRollback(verifiedContainer);
        const gated = effectiveGate.enabled === true;
        const autoRemove = currentContainerSpec.HostConfig?.AutoRemove === true;
        const rollbackEnabled = opts.archive === true || gated;
        // All non-AutoRemove containers use rename-first replacement so a failed
        // create/start restores the previous container instead of leaving a dead
        // Created container behind; AutoRemove containers cannot be archived.
        const useArchive = !autoRemove;
        const gateHealth = rollbackEnabled ? (opts.gateHealth ?? true) : false;
        const keepArchive = rollbackEnabled ? opts.keepArchive : false;
        const deferPrune = opts.deferPrune === true || !autoRemove;
        const emitRollback = opts.emitRollback ?? rollbackEnabled;

        if (rollbackEnabled && autoRemove) {
            logContainer.warn(
                'Cannot keep the previous container as a rollback source because AutoRemove is enabled => plain update without rollback',
            );
        }

        if (!recreateOnly) {
            // Try to remove previous pulled images (deferred until after swap for non-AutoRemove)
            if (this.configuration.prune && !deferPrune && registry) {
                await this.pruneImages(
                    dockerApi,
                    registry,
                    container,
                    logContainer,
                );
            }

            // Pull new image ahead of time
            await this.pullImage(
                dockerApi,
                auth,
                newImage,
                logContainer,
                registry,
            );
        }

        // Dry-run?
        if (this.configuration.dryrun) {
            logContainer.info(
                'Do not replace the existing container because dry-run mode is enabled',
            );
            return undefined;
        }

        // Inspect new image
        const newImageSpec = recreateOnly
            ? oldImageSpec
            : await this.inspectImage(dockerApi, newImage, logContainer);

        if (
            !recreateOnly &&
            !opts.forceRecreate &&
            newImageSpec &&
            currentContainerSpec.Image &&
            newImageSpec.Id === currentContainerSpec.Image
        ) {
            logContainer.info(
                `Container ${container.name} is already running the latest image (${newImageSpec.Id}) => skip trigger`,
            );
            return undefined;
        }

        // Clone current container spec
        const containerToCreateInspect = this.cloneContainer(
            currentContainerSpec,
            newImage,
            oldImageSpec,
            newImageSpec,
        );

        if (opts.resolveNetworkMode) {
            const resolvedNetworkMode = await opts.resolveNetworkMode();
            if (resolvedNetworkMode) {
                containerToCreateInspect.HostConfig = {
                    ...(containerToCreateInspect.HostConfig || {}),
                    NetworkMode: resolvedNetworkMode,
                };
                delete containerToCreateInspect.Hostname;
                delete containerToCreateInspect.ExposedPorts;
            }
        }

        // Replacing the container WUD itself runs in cannot be done in this
        // process: stopping it kills the very code that still has to remove,
        // recreate and start it. Hand it over to a helper container instead.
        const selfContainerId = await this.resolveSelfContainerId(dockerApi);
        if (isSelfContainer(currentContainerSpec.Id, selfContainerId)) {
            if (!this.configuration.selfupdate) {
                const triggerType = (this.type || 'docker').toUpperCase();
                throw new Error(
                    'Refusing to update the container WUD runs in: stopping it would abort the update ' +
                        'and leave the container down. Enable it with ' +
                        `WUD_TRIGGER_${triggerType}_{trigger_name}_SELFUPDATE=true, or exclude WUD from this ` +
                        'trigger with the wud.trigger.exclude label and update it externally.',
                );
            }
            // Let Docker assign the replacement a fresh hostname rather than
            // inheriting this container's id.
            delete containerToCreateInspect.Hostname;
            await this.spawnSelfUpdateHelper(
                dockerApi,
                watcher,
                currentContainerSpec,
                containerToCreateInspect,
                logContainer,
            );
            return undefined;
        }

        // Quality Gate Pre-update hooks
        const runHooks = opts.runHooks ?? true;
        const emitEvents = opts.emitEvents ?? true;
        const hookContext = this.buildHookContext(
            dockerApi,
            logContainer,
            verifiedLabels.provenanceVerified,
            selfContainerId,
        );
        try {
            if (emitEvents) {
                event.emitContainerUpdatePre(verifiedContainer);
            }
            if (runHooks) {
                await HookManager.runPreHooks(
                    verifiedContainer,
                    this.configuration.hooks,
                    hookContext,
                );
            }

            // Gated / archived path (all non-AutoRemove containers).
            if (useArchive) {
                let outcome: SwapOutcome;
                try {
                    outcome = await this.replaceWithHealthGate(
                        dockerApi,
                        registry,
                        verifiedContainer,
                        currentContainer,
                        currentContainerSpec,
                        containerToCreateInspect,
                        effectiveGate,
                        currentContainerState.Running,
                        {
                            ...opts,
                            gateHealth,
                            keepArchive,
                            deferPrune,
                            emitRollback,
                        },
                        logContainer,
                    );
                } catch (replaceErr: unknown) {
                    try {
                        await watcher?.reconcileContainer?.(
                            currentContainerSpec.Id,
                            {
                                forceRefresh: true,
                            },
                        );
                    } catch (reconcileErr: unknown) {
                        const message =
                            reconcileErr instanceof Error
                                ? reconcileErr.message
                                : String(reconcileErr);
                        logContainer.warn(
                            `Post-failure reconcile failed for container ${currentContainerSpec.Id}: ${message}`,
                        );
                    }
                    throw replaceErr;
                }

                if (outcome.rolledBack) {
                    const restoredContainerId =
                        outcome.containerId || currentContainerSpec.Id;
                    if (!rollbackEnabled) {
                        try {
                            await watcher?.reconcileContainer?.(
                                restoredContainerId,
                                {
                                    forceRefresh: true,
                                },
                            );
                        } catch (reconcileErr: unknown) {
                            const message =
                                reconcileErr instanceof Error
                                    ? reconcileErr.message
                                    : String(reconcileErr);
                            logContainer.warn(
                                `Post-restore reconcile failed for container ${restoredContainerId}: ${message}`,
                            );
                        }
                        throw (
                            outcome.cause ??
                            new Error(
                                outcome.error?.message ||
                                    `Container ${container.name} failed to start and was restored`,
                            )
                        );
                    }
                    if (runHooks) {
                        await HookManager.runRollbackHooks(
                            verifiedContainer,
                            this.configuration.hooks,
                            hookContext,
                        );
                    }
                    try {
                        await watcher.reconcileContainer(restoredContainerId, {
                            forceRefresh: true,
                        });
                    } catch (reconcileErr: any) {
                        logContainer.warn(
                            `Post-rollback reconcile failed for container ${restoredContainerId}: ${reconcileErr.message}`,
                        );
                    }
                } else {
                    if (runHooks) {
                        await HookManager.runPostHooks(
                            verifiedContainer,
                            this.configuration.hooks,
                            hookContext,
                        );
                    }
                    if (emitEvents) {
                        event.emitContainerUpdateSuccess(verifiedContainer);
                    }

                    const newContainerId = outcome.containerId;
                    const oldContainerId = currentContainerSpec.Id;
                    if (newContainerId) {
                        opts.onContainerReplaced?.(
                            oldContainerId,
                            newContainerId,
                        );
                        try {
                            await watcher.reconcileContainer(newContainerId, {
                                oldContainerId,
                                forceRefresh: true,
                            });
                        } catch (reconcileErr: any) {
                            logContainer.warn(
                                `Post-update reconcile failed for container ${newContainerId}: ${reconcileErr.message}`,
                            );
                        }
                    }
                }
                return outcome;
            }

            // AutoRemove path: container is removed automatically when stopped,
            // so we wait for its removal before creating the replacement.
            if (currentContainerState.Running) {
                await this.stopContainer(
                    currentContainer,
                    container.name,
                    container.id,
                    logContainer,
                );
            }

            await this.waitContainerRemoved(
                currentContainer,
                container.name,
                container.id,
                logContainer,
            );

            // Create new container
            const newContainer =
                await this.createContainerWithMultiNetworkFallback(
                    dockerApi,
                    containerToCreateInspect,
                    currentContainerSpec,
                    container.name,
                    logContainer,
                );

            // Start container if it was running
            if (currentContainerState.Running) {
                await this.startContainer(
                    newContainer,
                    container.name,
                    logContainer,
                );
            }

            // Post-update reconciliation
            const newContainerId = newContainer.id;
            const oldContainerId = currentContainerSpec.Id;
            if (newContainerId) {
                opts.onContainerReplaced?.(oldContainerId, newContainerId);
                try {
                    await watcher.reconcileContainer(newContainerId, {
                        oldContainerId,
                        forceRefresh: true,
                    });
                } catch (reconcileErr: any) {
                    logContainer.warn(
                        `Post-update reconcile failed for container ${newContainerId}: ${reconcileErr.message}`,
                    );
                }
            }

            // Post-update hooks
            if (runHooks) {
                await HookManager.runPostHooks(
                    verifiedContainer,
                    this.configuration.hooks,
                    hookContext,
                );
            }
            if (emitEvents) {
                event.emitContainerUpdateSuccess(verifiedContainer);
            }

            // Remove previous image
            if (this.configuration.prune && !recreateOnly && registry) {
                await this.removePreviousImage(
                    dockerApi,
                    registry,
                    verifiedContainer,
                    logContainer,
                );
            }

            if (newContainerId) {
                return {
                    rolledBack: false,
                    durationMs: 0,
                    status: 'succeeded',
                    containerId: newContainerId,
                };
            }
        } catch (e: any) {
            logContainer.error(`Container update failed: ${e.message}`);
            if (runHooks) {
                try {
                    await HookManager.runFailureHooks(
                        verifiedContainer,
                        this.configuration.hooks,
                        hookContext,
                    );
                } catch (hookErr: any) {
                    logContainer.error(
                        `Failure hooks failed: ${hookErr.message}`,
                    );
                }
            }
            container.error = e.message;
            verifiedContainer.error = e.message;
            if (emitEvents) {
                event.emitContainerUpdateFailure(verifiedContainer);
            }
            throw e;
        }
        return undefined;
    }

    /**
     * Action trigger: refuses test simulation via POST /api/triggers/:type/:name.
     */
    supportsSimulation(): boolean {
        return false;
    }

    /**
     * Whether this trigger supports background image preloading.
     */
    supportsPreload(): boolean {
        return true;
    }

    /**
     * Resolve the target image reference and whether it can be verified locally
     * without ambiguity (e.g. pinned by digest or a distinct tag vs. mutable `:latest`).
     */
    resolvePreloadTarget(
        container: Container,
        registry: Registry | undefined = getState().registry[
            container.image?.registry?.name
        ],
    ): PreloadTarget {
        const isSemver =
            container.image.tag?.semver && !container.image.digest?.watch;
        let targetTagOrDigest: string;
        let canInspectLocally: boolean;
        let fallbackIndexImageFullName: string | undefined;

        if (isSemver) {
            targetTagOrDigest =
                container.updateKind?.remoteValue ??
                container.result?.tag ??
                container.image.tag.value;
            canInspectLocally =
                Boolean(targetTagOrDigest) &&
                targetTagOrDigest !== container.image.tag?.value;
        } else {
            const digest =
                container.result?.digest ??
                (container.updateKind?.kind === 'digest'
                    ? container.updateKind.remoteValue
                    : undefined);
            if (digest) {
                targetTagOrDigest = digest.includes(':')
                    ? digest
                    : `sha256:${digest}`;
                canInspectLocally = true;
                if (
                    container.result?.indexDigest &&
                    container.result.indexDigest !== digest
                ) {
                    const normalizedIndexDigest =
                        container.result.indexDigest.includes(':')
                            ? container.result.indexDigest
                            : `sha256:${container.result.indexDigest}`;
                    fallbackIndexImageFullName = registry
                        ? registry.getImageFullName(
                              container.image,
                              normalizedIndexDigest,
                          )
                        : normalizedIndexDigest;
                }
            } else {
                targetTagOrDigest =
                    container.updateKind?.remoteValue ??
                    container.result?.tag ??
                    container.image.tag?.value ??
                    'latest';
                canInspectLocally =
                    Boolean(targetTagOrDigest) &&
                    targetTagOrDigest !== container.image.tag?.value;
            }
        }

        const imageFullName = registry
            ? registry.getImageFullName(container.image, targetTagOrDigest)
            : targetTagOrDigest;

        return {
            imageFullName,
            fallbackIndexImageFullName,
            canInspectLocally,
        };
    }

    private isImageNotFoundError(error: unknown): boolean {
        if (!error || typeof error !== 'object') {
            return false;
        }
        const err = error as { statusCode?: number; message?: string };
        if (err.statusCode === 404) {
            return true;
        }
        return /no such image/i.test(err.message ?? '');
    }

    /**
     * Silently check whether an image reference exists in the local Docker daemon.
     * Returns:
     * - 'present' when inspect succeeds
     * - 'missing' strictly on HTTP 404 / "no such image"
     * - 'unknown' when the Docker client lacks inspect or on transient non-404 errors
     */
    async checkLocalImage(
        dockerApi: Dockerode | undefined,
        imageRef: string | undefined,
        fallbackImageRef?: string,
    ): Promise<'present' | 'missing' | 'unknown'> {
        if (
            !imageRef ||
            !dockerApi ||
            typeof dockerApi.getImage !== 'function'
        ) {
            return 'unknown';
        }

        const refsToCheck: string[] = [imageRef];
        const fqRef = this.getFullyQualifiedImage(imageRef);
        if (fqRef && !refsToCheck.includes(fqRef)) {
            refsToCheck.push(fqRef);
        }
        if (fallbackImageRef && !refsToCheck.includes(fallbackImageRef)) {
            refsToCheck.push(fallbackImageRef);
            const fqFallback = this.getFullyQualifiedImage(fallbackImageRef);
            if (fqFallback && !refsToCheck.includes(fqFallback)) {
                refsToCheck.push(fqFallback);
            }
        }

        let sawNotFound = false;
        for (const ref of refsToCheck) {
            try {
                const image = await dockerApi.getImage(ref);
                if (!image || typeof image.inspect !== 'function') {
                    return 'unknown';
                }
                await image.inspect();
                return 'present';
            } catch (e: unknown) {
                if (this.isImageNotFoundError(e)) {
                    sawNotFound = true;
                    continue;
                }
                return 'unknown';
            }
        }

        return sawNotFound ? 'missing' : 'unknown';
    }

    /**
     * Check whether the target image is already preloaded on the container's daemon.
     * Re-pulls only if the persisted flag is unset or local inspection confirms 404 (pruned).
     */
    async isPreloaded(container: Container): Promise<boolean> {
        if (!container.result?.preloaded) {
            return false;
        }
        const target = this.resolvePreloadTarget(container);
        if (!target.canInspectLocally) {
            return true;
        }
        const watcher = this.getWatcher(container);
        if (!watcher?.dockerApi) {
            return true;
        }
        const status = await this.checkLocalImage(
            watcher.dockerApi,
            target.imageFullName,
            target.fallbackIndexImageFullName,
        );
        return status !== 'missing';
    }

    /**
     * Preload image for container without touching running instances.
     */
    async preload(container: Container): Promise<void> {
        const logContainer = this.log.child({ container: fullName(container) });

        const upstreamRefusalReason = this.getUpstreamRefusalReason(container);
        if (upstreamRefusalReason) {
            logContainer.info(`${upstreamRefusalReason} => skip preload`);
            return;
        }

        if (!container.updateAvailable) {
            logContainer.info(
                `No update available for container ${fullName(container)} => skip preload`,
            );
            return;
        }

        if (!this.hasResolvableUpdate(container)) {
            const candidateTag =
                container.updateKind?.remoteValue ??
                container.result?.tag ??
                'null';
            logContainer.info(
                `No resolvable update for container ${fullName(container)} (newTag: ${candidateTag}) => skip preload`,
            );
            return;
        }

        const watcher = this.getWatcher(container);
        if (!watcher || !watcher.dockerApi) {
            logContainer.error(
                `Watcher ${container.watcher} not found for container ${fullName(container)}`,
            );
            throw new Error(
                `Watcher ${container.watcher} not found for container ${fullName(container)}`,
            );
        }

        const { dockerApi } = watcher;
        const registry = getState().registry[container.image.registry.name];
        const target = this.resolvePreloadTarget(container, registry);
        const { imageFullName, fallbackIndexImageFullName, canInspectLocally } =
            target;

        const imagePreloadKey = `${container.watcher}::${imageFullName}`;
        let pullPromise = inFlightImagePreloads.get(imagePreloadKey);

        if (!pullPromise) {
            pullPromise = (async () => {
                if (canInspectLocally) {
                    const localStatus = await this.checkLocalImage(
                        dockerApi,
                        imageFullName,
                        fallbackIndexImageFullName,
                    );
                    if (localStatus === 'present') {
                        logContainer.debug(
                            `Image ${imageFullName} is already present locally => skip preload pull`,
                        );
                        return;
                    }
                }

                const auth = registry
                    ? await registry.getAuthPull()
                    : undefined;
                await this.pullImage(
                    dockerApi,
                    auth,
                    imageFullName,
                    logContainer,
                    registry,
                );

                logContainer.info(
                    `Preloaded image ${imageFullName} for container ${container.name}`,
                );
            })().finally(() => {
                inFlightImagePreloads.delete(imagePreloadKey);
            });

            inFlightImagePreloads.set(imagePreloadKey, pullPromise);
        }

        await pullPromise;

        if (container.result) {
            container.result.preloaded = true;
        }
    }

    /**
     * Return the reason why a pull-based update must be refused for this
     * container, or undefined when the update can proceed.
     * A container tracking an upstream image runs a locally built derivative:
     * pulling the upstream image and recreating the container from it would
     * silently drop the local customizations.
     */
    getUpstreamRefusalReason(container: Container): string | undefined {
        return getUpstreamRefusalReason(container, this.type);
    }

    /**
     * Throw when the container tracks an upstream image (manual runs via the
     * API / UI must fail with an explicit error).
     */
    assertNotUpstreamTracked(container: Container) {
        const reason = this.getUpstreamRefusalReason(container);
        if (reason) {
            this.log.warn(reason);
            throw new Error(reason);
        }
    }

    /**
     * Automatic runs (simple and batch modes) skip containers tracking an
     * upstream image with a warning instead of failing on every watch cycle.
     */
    mustTrigger(container: Container): boolean {
        const reason = this.getUpstreamRefusalReason(container);
        if (reason) {
            this.log.warn(`${reason} => skip`);
            return false;
        }
        return super.mustTrigger(container);
    }

    /**
     * Recreate containers attached to a replaced provider via
     * `network_mode: container:<oldId|name>` so they re-attach to the new
     * provider container's network namespace.
     *
     * Failures are isolated per dependent (logged at error level rather than
     * thrown) so one broken sidecar never strands remaining siblings or
     * triggers contradictory failure hooks/events for an already-committed
     * provider update. WUD self-dependents always run last when `selfupdate`
     * is enabled so helper shutdown never interrupts sibling recreations.
     */
    private async cascadeNetworkDependents(
        dockerApi: Dockerode,
        watcherName: string,
        oldProviderId: string,
        providerName: string,
        newProviderId: string,
        opts: PerformUpdateOptions,
        logContainer: Logger,
    ): Promise<void> {
        if (typeof dockerApi?.listContainers !== 'function') {
            return;
        }

        const visited = new Set<string>([oldProviderId, newProviderId]);
        const pendingProviders: Array<{
            oldProviderId: string;
            providerName: string;
            newProviderId: string;
        }> = [{ oldProviderId, providerName, newProviderId }];
        const deferredSelfDependents: Array<{
            depContainer: Container;
            targetNetworkMode: string;
        }> = [];
        const disabledRollbackGate: RollbackConfig = {
            enabled: false,
            window: 1,
            interval: 1,
            grace: 1,
        };
        let selfContainerIdResolved = false;
        let selfContainerId: string | undefined;

        while (pendingProviders.length > 0) {
            const current = pendingProviders.shift()!;
            let listed: Dockerode.ContainerInfo[];
            try {
                listed = (await dockerApi.listContainers({ all: true })) || [];
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                logContainer.warn(
                    `Unable to list containers while checking network_mode dependents (${message})`,
                );
                continue;
            }

            const excludeIds = new Set<string>(visited);
            if (opts.batchContainerIds) {
                for (const batchId of opts.batchContainerIds) {
                    excludeIds.add(batchId);
                }
            }

            const dependents = findNetworkModeDependents(
                listed,
                current.oldProviderId,
                current.providerName,
                excludeIds,
            );
            if (dependents.length === 0) {
                continue;
            }

            if (!selfContainerIdResolved) {
                selfContainerId = await this.resolveSelfContainerId(dockerApi);
                selfContainerIdResolved = true;
            }

            for (const depInfo of dependents) {
                let depName =
                    depInfo.Names?.[0]?.replace(/^\//, '') || depInfo.Id;
                try {
                    const depContainer = buildDependentContainer(
                        depInfo,
                        watcherName,
                    );
                    depName = depContainer.name || depName;
                    visited.add(depContainer.id);

                    const targetNetworkMode = resolveUpdatedNetworkMode(
                        depInfo.HostConfig?.NetworkMode,
                        current.oldProviderId,
                        current.providerName,
                        current.newProviderId,
                    );

                    // Defer WUD itself until every non-self transitive dependent
                    // has finished recreating so self-update never interrupts
                    // remaining siblings or deeper hops.
                    if (isSelfContainer(depContainer.id, selfContainerId)) {
                        if (!this.configuration.selfupdate) {
                            logContainer.warn(
                                `Skipping network-dependent recreation of WUD container ${depContainer.name} because selfupdate is disabled`,
                            );
                            continue;
                        }
                        deferredSelfDependents.push({
                            depContainer,
                            targetNetworkMode,
                        });
                        continue;
                    }

                    logContainer.info(
                        `Recreating network_mode dependent container ${depContainer.name} onto ${targetNetworkMode}`,
                    );
                    const depOutcome = await this.performUpdate(depContainer, {
                        recreateOnly: true,
                        runHooks: false,
                        emitEvents: false,
                        // The previous provider container has already been removed,
                        // so health-gated rollback on a cascaded dependent cannot
                        // restart the old sidecar against the deleted netns.
                        gate: disabledRollbackGate,
                        gateHealth: false,
                        emitRollback: false,
                        resolveNetworkMode: async () => targetNetworkMode,
                        onContainerReplaced: opts.onContainerReplaced,
                    });
                    if (
                        depOutcome &&
                        !depOutcome.rolledBack &&
                        depOutcome.containerId
                    ) {
                        visited.add(depOutcome.containerId);
                        pendingProviders.push({
                            oldProviderId: depContainer.id,
                            providerName: depContainer.name,
                            newProviderId: depOutcome.containerId,
                        });
                    }
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    logContainer.error(
                        `Failed to recreate network_mode dependent container ${depName}: ${message}`,
                    );
                }
            }
        }

        for (const {
            depContainer,
            targetNetworkMode,
        } of deferredSelfDependents) {
            try {
                logContainer.info(
                    `Recreating network_mode dependent container ${depContainer.name} onto ${targetNetworkMode}`,
                );
                await this.performUpdate(depContainer, {
                    recreateOnly: true,
                    runHooks: false,
                    emitEvents: false,
                    gate: disabledRollbackGate,
                    gateHealth: false,
                    emitRollback: false,
                    resolveNetworkMode: async () => targetNetworkMode,
                    onContainerReplaced: opts.onContainerReplaced,
                });
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                logContainer.error(
                    `Failed to recreate network_mode dependent container ${depContainer.name}: ${message}`,
                );
            }
        }
    }

    /**
     * Update the container.
     */
    async trigger(
        container: Container,
        options?: PerformUpdateOptions,
    ): Promise<void> {
        if (!options?.recreateOnly) {
            this.assertNotUpstreamTracked(container);
        }
        const outcome = await this.performUpdate(container, options);
        if (
            this.type === 'docker' &&
            options?.cascadeNetworkDependents !== false &&
            outcome &&
            !outcome.rolledBack &&
            outcome.containerId
        ) {
            const dockerApi = this.getWatcher(container)?.dockerApi;
            if (dockerApi) {
                const logContainer = this.log.child({
                    container: fullName(container),
                });
                await this.cascadeNetworkDependents(
                    dockerApi,
                    container.watcher,
                    container.id,
                    container.name,
                    outcome.containerId,
                    options || {},
                    logContainer,
                );
            }
        }
    }

    /**
     * Update the containers.
     */
    async triggerBatch(containers: Container[]) {
        // One container tracking an upstream image must not reject the
        // whole batch: skip it with a warning and update the others.
        const containersToUpdate = containers.filter((container) => {
            const reason = this.getUpstreamRefusalReason(container);
            if (reason) {
                this.log.warn(`${reason} => skip`);
                return false;
            }
            return true;
        });

        // Order network_mode providers before their dependents when multiple
        // containers update in the same batch so dependents recreate once on
        // their new image attached directly to the new provider container ID.
        let waves: Container[][] =
            containersToUpdate.length > 0 ? [containersToUpdate] : [];
        let dependentToProvider = new Map<string, string>();
        let dependentMeta = new Map<string, DependentNetworkMeta>();
        if (this.type === 'docker' && containersToUpdate.length > 1) {
            const listedByWatcher = new Map<
                string,
                Dockerode.ContainerInfo[]
            >();
            for (const container of containersToUpdate) {
                if (listedByWatcher.has(container.watcher)) {
                    continue;
                }
                const dockerApi = this.getWatcher(container)?.dockerApi;
                if (typeof dockerApi?.listContainers === 'function') {
                    try {
                        listedByWatcher.set(
                            container.watcher,
                            (await dockerApi.listContainers({ all: true })) ||
                                [],
                        );
                    } catch (e: unknown) {
                        const message =
                            e instanceof Error ? e.message : String(e);
                        this.log.warn(
                            `Unable to list containers while planning batch dependency waves (${message})`,
                        );
                        listedByWatcher.set(container.watcher, []);
                    }
                }
            }
            const plan = planNetworkDependencyWaves(
                containersToUpdate,
                listedByWatcher,
            );
            waves = plan.waves;
            dependentToProvider = plan.dependentToProvider;
            dependentMeta = plan.dependentMeta;
        }

        // If multi-wave execution is needed, defer WUD's own container into a
        // trailing wave (unless another batch container depends on it) so
        // self-update never stops the process before later dependent waves finish.
        if (this.type === 'docker' && waves.length > 1) {
            const selfIdsByWatcher = new Map<string, string | undefined>();
            const batchProviderIds = new Set(dependentToProvider.values());
            const deferredSelf: Container[] = [];
            const nonSelfWaves: Container[][] = [];
            for (const wave of waves) {
                const kept: Container[] = [];
                for (const container of wave) {
                    if (!selfIdsByWatcher.has(container.watcher)) {
                        const dockerApi = this.getWatcher(container)?.dockerApi;
                        const resolved = dockerApi
                            ? await this.resolveSelfContainerId(dockerApi)
                            : undefined;
                        selfIdsByWatcher.set(container.watcher, resolved);
                    }
                    if (
                        isSelfContainer(
                            container.id,
                            selfIdsByWatcher.get(container.watcher),
                        ) &&
                        !batchProviderIds.has(container.id)
                    ) {
                        deferredSelf.push(container);
                    } else {
                        kept.push(container);
                    }
                }
                if (kept.length > 0) {
                    nonSelfWaves.push(kept);
                }
            }
            if (deferredSelf.length > 0) {
                nonSelfWaves.push(deferredSelf);
            }
            waves = nonSelfWaves;
        }

        const hasBatchNetworkDeps = dependentToProvider.size > 0;
        const batchContainerIds = new Set(
            containersToUpdate
                .filter(
                    (container) =>
                        container.updateAvailable &&
                        this.hasResolvableUpdate(container),
                )
                .map((container) => container.id),
        );
        const replacedIds = new Map<string, string>();
        const failures: SettledContainerFailure[] = [];

        // Let every sibling in a wave finish (success or failure) before
        // reporting, so a partial failure never leaves other updates orphaned.
        for (const wave of waves) {
            const results = await Promise.allSettled(
                wave.map(async (container) => {
                    if (!hasBatchNetworkDeps) {
                        await this.trigger(container);
                        return;
                    }
                    const providerOldId = dependentToProvider.get(container.id);
                    const providerNewId = providerOldId
                        ? replacedIds.get(providerOldId)
                        : undefined;
                    const meta = dependentMeta.get(container.id);
                    await this.trigger(container, {
                        batchContainerIds,
                        onContainerReplaced: (oldId, newId) => {
                            replacedIds.set(oldId, newId);
                        },
                        ...(providerOldId && providerNewId
                            ? {
                                  forceRecreate: true,
                                  resolveNetworkMode: async () =>
                                      resolveUpdatedNetworkMode(
                                          meta?.currentNetworkMode,
                                          providerOldId,
                                          meta?.providerName || '',
                                          providerNewId,
                                      ),
                              }
                            : {}),
                    });
                }),
            );
            failures.push(...collectSettledFailures(wave, results));
        }

        throwAggregatedFailures(failures, 'container updates failed');
    }
}

export default Docker;
