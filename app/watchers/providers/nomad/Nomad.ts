import fs from 'fs';
import https from 'https';
import Joi from 'joi';
import JoiCronExpression from 'joi-cron-expression';
const joi = JoiCronExpression(Joi);
import cron from 'node-cron';
import axios, { AxiosInstance } from 'axios';
import { setupAxiosProxy } from '../../../http/proxy';
import parse from 'parse-docker-image-name';
import { Logger } from 'pino';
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
    wudWatchCanonical,
    wudTagInclude,
    wudTagIncludeCanonical,
    wudTagExclude,
    wudTagExcludeCanonical,
    wudTagTransform,
    wudTagTransformCanonical,
    wudWatchDigest,
    wudWatchDigestCanonical,
    wudLinkTemplate,
    wudLinkTemplateCanonical,
    wudLinkChangelog,
    wudLinkChangelogCanonical,
    wudLinkUpstream,
    wudLinkUpstreamCanonical,
    wudLinkDoc,
    wudLinkDocCanonical,
    wudDisplayName,
    wudDisplayNameCanonical,
    wudDisplayIcon,
    wudDisplayIconCanonical,
    wudTriggerInclude,
    wudTriggerIncludeCanonical,
    wudTriggerExclude,
    wudTriggerExcludeCanonical,
    wudStack,
    wudStackCanonical,
    wudWatchDelay,
    wudWatchDelayCanonical,
    wudTagDelay,
    wudTagDelayCanonical,
    wudWatchDelayPatch,
    wudWatchDelayPatchCanonical,
    wudWatchDelayMinor,
    wudWatchDelayMinorCanonical,
    wudWatchDelayMajor,
    wudWatchDelayMajorCanonical,
    wudWatchDelayFrom,
    wudWatchDelayFromCanonical,
    getMetaValue,
} from './annotation';
import * as storeContainer from '../../../store/container';
import {
    validate as validateContainer,
    fullName,
    Container,
    hasTransitionedOutOfCooldown,
} from '../../../model/container';
import * as registry from '../../../registry';
import {
    findRegistryProvider,
    resolveRegistry,
    isRegistryRegistered,
} from '../../../registries/registryProvider';
import {
    resolveCandidateTag,
    resolveUpdateCandidatesByKind,
    isNonContainerArtifactError,
} from '../../../registries/Registry';
import { getWatchContainerGauge } from '../../../prometheus/watcher';
import Watcher, { createDelayConfigurationSchema } from '../../Watcher';
import {
    prepareVersionSource,
    resolveCandidateConfig,
    resolveDigestConfig,
} from '../../imageConfig';
import { resolveLocalManifestDigest } from '../../localManifestDigest';
import {
    wudVersionSource,
    workloadVersion,
} from '../../../model/versionSource';
import Component, { ComponentConfiguration } from '../../../registry/Component';

// ─── Types & constants ────────────────────────────────────────────────────────

export interface NomadWatcherConfiguration extends ComponentConfiguration {
    url: string;
    token?: string;
    namespace: string;
    cron: string;
    jitter: number;
    watchbydefault: boolean;
    watchdigestdefault?: boolean;
    watchatstart: boolean;
    cafile?: string;
    certfile?: string;
    keyfile?: string;
    drivers: string[];
    delay?: string;
    delaypatch?: string;
    delayminor?: string;
    delaymajor?: string;
    delayfrom?: string;
}

export interface NomadJobSummary {
    ID: string;
    Name: string;
    Namespace?: string;
    Type: string;
    Status: string;
    Stop: boolean;
}

export interface NomadJob {
    ID: string;
    Name: string;
    Namespace?: string;
    Type: string;
    Status: string;
    Stop: boolean;
    Meta?: Record<string, string> | null;
    TaskGroups?: NomadTaskGroup[] | null;
}

export interface NomadTaskGroup {
    Name: string;
    Count?: number;
    Meta?: Record<string, string> | null;
    Tasks?: NomadTask[] | null;
}

export interface NomadTask {
    Name: string;
    Driver: string;
    Config?: {
        image?: string;
        [key: string]: any;
    } | null;
    Meta?: Record<string, string> | null;
}

const START_WATCHER_DELAY_MS = 1000;

// ─── Pure helper functions ───────────────────────────────────────────────────

/**
 * Return all supported registries from the WUD registry state.
 */
function getRegistries() {
    return registry.getState().registry;
}

function getRegistry(registryName: string) {
    return resolveRegistry(registryName, getRegistries());
}

function hasRegistry(registryName?: string) {
    return isRegistryRegistered(registryName, getRegistries());
}

/**
 * Determine if a task should be watched based on the meta value and watchByDefault.
 */
export function isTaskToWatch(
    watchMetaValue: string | undefined,
    watchByDefault: boolean,
): boolean {
    if (watchMetaValue !== undefined && watchMetaValue !== '') {
        return watchMetaValue.toLowerCase() === 'true';
    }
    return watchByDefault;
}

/**
 * Build a unique WUD container ID for a Nomad task.
 * Format: {namespace}_{jobName}_{groupName}_{taskName} (lowercased, sanitized).
 */
export function buildContainerId(
    namespace: string,
    jobName: string,
    groupName: string,
    taskName: string,
): string {
    const raw =
        `${namespace}_${jobName}_${groupName}_${taskName}`.toLowerCase();
    return raw.replace(/[^a-z0-9_-]/g, '_');
}

/**
 * Extract sha256 digest from image string if specified with @sha256:...
 */
export function extractDigestFromImage(image: string): string | undefined {
    if (!image) return undefined;
    const atIndex = image.lastIndexOf('@');
    if (atIndex === -1) return undefined;
    const digestPart = image.substring(atIndex + 1);
    if (digestPart.startsWith('sha256:')) return digestPart;
    return undefined;
}

/**
 * Determine if the image of a Nomad task differs from the image of
 * its store entry (e.g. after the task image has been updated).
 * The container id is stable across task updates, so a stale store entry
 * must be detected by comparing:
 *   - the image id (imageName, which includes pinned digest if present)
 *   - the tag (a new tag can share the digest of the old one, e.g. 16 -> 16.4)
 *   - the pinned digest (if present in the image spec)
 */
export function isTaskImageChanged(
    containerInStore: Container,
    imageName: string,
    tagName?: string,
): boolean {
    const currentTag =
        tagName ?? (parse(imageName.split('@')[0])?.tag || 'latest');
    const pinnedDigest = extractDigestFromImage(imageName);
    return (
        containerInStore.image?.id !== imageName ||
        containerInStore.image?.tag?.value !== currentTag ||
        (pinnedDigest !== undefined &&
            containerInStore.image?.digest?.repo !== pinnedDigest &&
            containerInStore.image?.digest?.value !== pinnedDigest)
    );
}

/**
 * Get old containers (present in store but no longer discovered) to prune.
 */
function getOldContainers(
    newContainers: Container[],
    containersFromTheStore: Container[],
): Container[] {
    if (!containersFromTheStore || !newContainers) return [];
    return containersFromTheStore.filter((containerFromStore) => {
        const isStillToWatch = newContainers.find(
            (newContainer) => newContainer.id === containerFromStore.id,
        );
        return isStillToWatch === undefined;
    });
}

/**
 * Prune containers that are no longer watched from the store.
 */
function pruneOldContainers(
    newContainers: Container[],
    containersFromTheStore: Container[],
): void {
    const containersToRemove = getOldContainers(
        newContainers,
        containersFromTheStore,
    );
    containersToRemove.forEach((containerToRemove) => {
        storeContainer.deleteContainer(containerToRemove.id);
    });
}

// ─── Main Class ──────────────────────────────────────────────────────────────

/**
 * HashiCorp Nomad Watcher Component.
 *
 * Watches Nomad jobs and task groups running container images (Docker, Podman)
 * and reports update availability using the WUD pipeline.
 */
export class Nomad extends Watcher {
    public configuration: NomadWatcherConfiguration =
        {} as NomadWatcherConfiguration;

    public apiClient!: AxiosInstance;
    public watchCron: any;
    public watchCronTimeout: any;

    // ─── Configuration Schema ─────────────────────────────────────────────────

    getConfigurationSchema() {
        return joi.object().keys({
            /** Nomad HTTP API URL. */
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .default('http://localhost:4646'),

            /** Nomad ACL secret token (optional). */
            token: this.joi.string().allow('').default(''),

            /** Nomad namespace to watch ('*' for all namespaces, or a specific namespace). */
            namespace: this.joi.string().default('*'),

            /** Cron schedule for periodic polling. */
            cron: joi.string().cron().default('0 * * * *'),

            /** Random jitter in ms applied to the cron schedule. */
            jitter: this.joi.number().integer().min(0).default(60000),

            /** If true, watch all tasks by default (unless wud.watch=false). */
            watchbydefault: this.joi.boolean().default(true),

            /** If true, watch image digest by default for non-semver images. */
            watchdigestdefault: this.joi.boolean().optional(),

            /** If true, run a watch cycle at start if the store is empty. */
            watchatstart: this.joi.boolean().default(true),

            /** Optional CA certificate path for HTTPS. */
            cafile: this.joi.string().allow('').default(''),

            /** Optional client certificate path for mTLS. */
            certfile: this.joi.string().allow('').default(''),

            /** Optional client key path for mTLS. */
            keyfile: this.joi.string().allow('').default(''),

            /** List of task drivers to inspect for container images. */
            drivers: this.joi
                .array()
                .items(this.joi.string())
                .default(['docker', 'podman']),

            ...createDelayConfigurationSchema(this.joi),
        });
    }

    /**
     * Mask sensitive values in configuration logs.
     */
    maskConfiguration(
        configuration?: ComponentConfiguration,
    ): ComponentConfiguration {
        const conf = { ...(configuration || this.configuration) };
        if (conf.token) {
            conf.token = Component.mask(conf.token);
        }
        return conf;
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    async init() {
        this.initApiClient();

        this.log.info(`Cron scheduled (${this.configuration.cron})`);
        this.watchCron = cron.schedule(
            this.configuration.cron,
            () => this.watchFromCron(),
            { maxRandomDelay: this.configuration.jitter },
        );

        this.configuration.watchatstart =
            this.configuration.watchatstart &&
            storeContainer.getContainers().length === 0;

        if (this.configuration.watchatstart) {
            this.watchCronTimeout = setTimeout(
                this.watchFromCron.bind(this),
                START_WATCHER_DELAY_MS,
            );
        }
    }

    initApiClient() {
        let httpsAgent: https.Agent | undefined;
        if (
            this.configuration.cafile ||
            this.configuration.certfile ||
            this.configuration.keyfile
        ) {
            httpsAgent = new https.Agent({
                ca: this.configuration.cafile
                    ? fs.readFileSync(this.configuration.cafile)
                    : undefined,
                cert: this.configuration.certfile
                    ? fs.readFileSync(this.configuration.certfile)
                    : undefined,
                key: this.configuration.keyfile
                    ? fs.readFileSync(this.configuration.keyfile)
                    : undefined,
                rejectUnauthorized: true,
            });
        }

        const headers: Record<string, string> = {};
        if (this.configuration.token) {
            headers['X-Nomad-Token'] = this.configuration.token;
        }

        this.apiClient = axios.create({
            baseURL: this.configuration.url.replace(/\/$/, ''),
            headers,
            httpsAgent,
            timeout: 10000,
        });
        setupAxiosProxy(this.apiClient);
    }

    async deregisterComponent() {
        if (this.watchCron) {
            this.watchCron.stop();
            delete this.watchCron;
        }
        if (this.watchCronTimeout) {
            clearTimeout(this.watchCronTimeout);
        }
    }

    // ─── Watch execution ──────────────────────────────────────────────────────

    async watchFromCron() {
        if (!this.log || typeof this.log.info !== 'function') return [];

        this.log.info(`Cron started (${this.configuration.cron})`);
        const containerReports = await this.watch();

        const total = containerReports.length;
        const updates = containerReports.filter(
            (r) => r.container.updateAvailable,
        ).length;
        const errors = containerReports.filter(
            (r) => r.container.error !== undefined,
        ).length;

        this.log.info(
            `Cron finished (${total} containers watched, ${errors} errors, ${updates} available updates)`,
        );
        return containerReports;
    }

    async watch() {
        let containers: Container[] = [];

        event.emitWatcherStart(this);

        try {
            containers = await this.getContainers();
        } catch (e: any) {
            this.log.warn(
                `Error when trying to get the list of Nomad workloads to watch (${e.message})`,
            );
        }

        try {
            const containerReports =
                await this.processWatchContainers(containers);
            event.emitContainerReports(containerReports);
            return containerReports;
        } catch (e: any) {
            this.log.warn(
                `Error when processing some Nomad containers (${e.message})`,
            );
            return [];
        } finally {
            event.emitWatcherStop(this);
        }
    }

    protected async checkContainer(container: Container) {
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
        } catch (e: any) {
            logContainer.warn(`Error when processing (${e.message})`);
            logContainer.debug(this.errorForRegistryLog(e));
            containerWithResult.error = { message: e.message };
        }

        const containerReport =
            this.mapContainerToContainerReport(containerWithResult);
        event.emitContainerReport(containerReport);
        return containerReport;
    }

    // ─── Discovery & Mapping ──────────────────────────────────────────────────

    async getContainers(): Promise<Container[]> {
        const jobs = await this.listJobs();
        const architecture = await this.getClusterArchitecture();

        const containerPromises: Promise<Container>[] = [];

        for (const job of jobs) {
            const jobNamespace = job.Namespace || 'default';
            const taskGroups = job.TaskGroups || [];

            for (const group of taskGroups) {
                const tasks = group.Tasks || [];

                for (const task of tasks) {
                    const isSupportedDriver =
                        !task.Driver ||
                        this.configuration.drivers.includes(task.Driver) ||
                        Boolean(task.Config?.image);

                    const imageName = task.Config?.image;
                    if (!isSupportedDriver || !imageName) {
                        continue;
                    }

                    // Resolve metadata with cascading priority: Task > TaskGroup > Job
                    const mergedMeta: Record<string, string> = {
                        ...(job.Meta || {}),
                        ...(group.Meta || {}),
                        ...(task.Meta || {}),
                    };

                    const watchVal = getMetaValue(
                        mergedMeta,
                        wudWatch,
                        wudWatchCanonical,
                        task.Name,
                    );

                    if (
                        !isTaskToWatch(
                            watchVal,
                            this.configuration.watchbydefault,
                        )
                    ) {
                        continue;
                    }

                    containerPromises.push(
                        this.mapNomadTaskToWudContainer({
                            job,
                            group,
                            task,
                            namespace: jobNamespace,
                            imageName,
                            mergedMeta,
                            architecture,
                        }),
                    );
                }
            }
        }

        const resolvedContainers = (
            await Promise.all(
                containerPromises.map((p) =>
                    p.catch((e) => {
                        this.log.warn(
                            `Failed to map Nomad container: ${e.message}`,
                        );
                        return undefined;
                    }),
                ),
            )
        ).filter(
            (c): c is Container => c !== undefined && !(c instanceof Error),
        );

        // Prune old containers from store
        try {
            const containersFromStore = storeContainer.getContainers({
                watcher: this.name,
            });
            pruneOldContainers(resolvedContainers, containersFromStore);
        } catch (e: any) {
            this.log.warn(
                `Error when trying to prune old containers (${e.message})`,
            );
        }

        this.updatePrometheusGauge(resolvedContainers);
        return resolvedContainers;
    }

    /**
     * Fetch all active jobs from Nomad API.
     */
    async listJobs(): Promise<NomadJob[]> {
        const queryParams = new URLSearchParams();
        if (this.configuration.namespace) {
            queryParams.append('namespace', this.configuration.namespace);
        }

        const url = `/v1/jobs?${queryParams.toString()}`;
        const response = await this.apiClient.get<NomadJobSummary[]>(url);
        const summaries = response.data || [];

        // Filter out stopped/dead jobs
        const activeSummaries = summaries.filter(
            (j) => !j.Stop && j.Status !== 'dead',
        );

        // Fetch full definition for each job
        const jobPromises = activeSummaries.map(async (summary) => {
            const ns = summary.Namespace || 'default';
            try {
                const jobUrl = `/v1/job/${encodeURIComponent(summary.ID)}?namespace=${encodeURIComponent(ns)}`;
                const jobRes = await this.apiClient.get<NomadJob>(jobUrl);
                return jobRes.data;
            } catch (e: any) {
                this.log.warn(
                    `Failed to fetch details for Nomad job ${summary.ID} (${e.message})`,
                );
                return undefined;
            }
        });

        const detailedJobs = await Promise.all(jobPromises);
        return detailedJobs.filter((j): j is NomadJob => j !== undefined);
    }

    /**
     * Map a Nomad task to a normalized WUD Container.
     */
    async mapNomadTaskToWudContainer({
        job,
        group,
        task,
        namespace,
        imageName,
        mergedMeta,
        architecture,
    }: {
        job: NomadJob;
        group: NomadTaskGroup;
        task: NomadTask;
        namespace: string;
        imageName: string;
        mergedMeta: Record<string, string>;
        architecture: string;
    }): Promise<Container> {
        const getMeta = (base: string, canonical: string) =>
            getMetaValue(mergedMeta, base, canonical, task.Name);

        const includeTags = getMeta(wudTagInclude, wudTagIncludeCanonical);
        const source = getMeta(wudVersionSource, 'getwud.app/version.source');
        const excludeTags = getMeta(wudTagExclude, wudTagExcludeCanonical);
        const transformTags = getMeta(
            wudTagTransform,
            wudTagTransformCanonical,
        );
        const linkTemplate = getMeta(wudLinkTemplate, wudLinkTemplateCanonical);
        const changelogUrl = getMeta(
            wudLinkChangelog,
            wudLinkChangelogCanonical,
        );
        const upstreamUrl = getMeta(wudLinkUpstream, wudLinkUpstreamCanonical);
        const documentationUrl = getMeta(wudLinkDoc, wudLinkDocCanonical);
        const displayName = getMeta(wudDisplayName, wudDisplayNameCanonical);
        const displayIcon = getMeta(wudDisplayIcon, wudDisplayIconCanonical);
        const triggerInclude = getMeta(
            wudTriggerInclude,
            wudTriggerIncludeCanonical,
        );
        const triggerExclude = getMeta(
            wudTriggerExclude,
            wudTriggerExcludeCanonical,
        );
        const stack =
            getMeta(wudStack, wudStackCanonical) ??
            (namespace !== 'default' ? namespace : job.Name);
        const { delay, delayPatch, delayMinor, delayMajor, delayFrom } =
            this.resolveContainerDelays(
                {
                    delay:
                        getMeta(wudWatchDelay, wudWatchDelayCanonical) ||
                        getMeta(wudTagDelay, wudTagDelayCanonical),
                    delayPatch: getMeta(
                        wudWatchDelayPatch,
                        wudWatchDelayPatchCanonical,
                    ),
                    delayMinor: getMeta(
                        wudWatchDelayMinor,
                        wudWatchDelayMinorCanonical,
                    ),
                    delayMajor: getMeta(
                        wudWatchDelayMajor,
                        wudWatchDelayMajorCanonical,
                    ),
                    delayFrom: getMeta(
                        wudWatchDelayFrom,
                        wudWatchDelayFromCanonical,
                    ),
                },
                this.configuration,
            );

        const containerId = buildContainerId(
            namespace,
            job.Name,
            group.Name,
            task.Name,
        );

        const containerInStore = storeContainer.getContainer(containerId);
        const imageChanged =
            containerInStore !== undefined &&
            (isTaskImageChanged(containerInStore, imageName) ||
                containerInStore.labels?.[wudVersionSource] !== source ||
                (source !== undefined &&
                    containerInStore.image.architecture !== architecture));
        if (imageChanged && this.log && typeof this.log.info === 'function') {
            this.log.info(
                `Container ${containerId} image changed, re-evaluating container`,
            );
        }
        if (
            containerInStore !== undefined &&
            containerInStore.error === undefined &&
            !imageChanged
        ) {
            const storeRegistryName = containerInStore.image?.registry?.name;
            if (storeRegistryName && !hasRegistry(storeRegistryName)) {
                if (this.log && typeof this.log.info === 'function') {
                    this.log.info(
                        `Container ${containerId} registry (${storeRegistryName}) is no longer registered, re-evaluating container`,
                    );
                }
            } else {
                this.log.debug(`Container ${containerId} already in store`);
                let isUpdated = false;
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
                const watchDigestMeta = getMeta(
                    wudWatchDigest,
                    wudWatchDigestCanonical,
                );
                let watchDigest = false;
                if (watchDigestMeta !== undefined && watchDigestMeta !== '') {
                    watchDigest = watchDigestMeta.toLowerCase() === 'true';
                } else if (!containerInStore.image?.tag?.semver) {
                    const registryProvider = findRegistryProvider(
                        containerInStore.image?.registry?.url,
                        getRegistries(),
                    );
                    if (registryProvider) {
                        watchDigest = registryProvider.shouldWatchDigest(
                            undefined,
                            containerInStore.image?.name,
                            this.configuration.watchdigestdefault,
                        );
                    } else if (
                        this.configuration.watchdigestdefault !== undefined
                    ) {
                        watchDigest = this.configuration.watchdigestdefault;
                    }
                }
                if (
                    containerInStore.image?.digest &&
                    containerInStore.image.digest.watch !== watchDigest
                ) {
                    containerInStore.image.digest.watch = watchDigest;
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
                if (containerInStore.delayFrom !== delayFrom) {
                    containerInStore.delayFrom = delayFrom;
                    isUpdated = true;
                }

                if (isUpdated) {
                    storeContainer.updateContainer(containerInStore);
                }
                return containerInStore;
            }
        }

        const imageWithoutDigest = imageName.split('@')[0];
        let parsedImage = parse(imageWithoutDigest);
        const tagName =
            parsedImage && parsedImage.tag ? parsedImage.tag : 'latest';

        if (!parsedImage || !parsedImage.path) {
            parsedImage = {
                domain: '',
                path: imageWithoutDigest,
                tag: tagName,
            };
        }

        const parsedTag = parseSemver(
            transformTag(transformTags, tagName, task.Name),
        );
        const isSemver = parsedTag !== null && parsedTag !== undefined;

        const watchDigestMeta = getMeta(
            wudWatchDigest,
            wudWatchDigestCanonical,
        );
        let watchDigest = false;
        if (watchDigestMeta !== undefined && watchDigestMeta !== '') {
            watchDigest = watchDigestMeta.toLowerCase() === 'true';
        } else if (!isSemver) {
            const domain = parsedImage.domain || 'registry-1.docker.io';
            const registryProvider = findRegistryProvider(
                domain,
                getRegistries(),
            );
            if (registryProvider) {
                watchDigest = registryProvider.shouldWatchDigest(
                    undefined,
                    parsedImage.path,
                    this.configuration.watchdigestdefault,
                );
            } else if (this.configuration.watchdigestdefault !== undefined) {
                watchDigest = this.configuration.watchdigestdefault;
            }
        }

        const currentDigest = extractDigestFromImage(imageName);

        return this.normalizeContainer({
            id: containerId,
            name: `${namespace}_${job.Name}_${group.Name}_${task.Name}`.toLowerCase(),
            displayName:
                displayName ?? `${job.Name} / ${group.Name} / ${task.Name}`,
            displayIcon: displayIcon ?? 'cib:nomad',
            status: 'running',
            watcher: this.name,
            stack,
            includeTags,
            excludeTags,
            transformTags,
            linkTemplate,
            changelogUrl,
            upstreamUrl,
            documentationUrl,
            triggerInclude,
            triggerExclude,
            delay,
            delayPatch,
            delayMinor,
            delayMajor,
            delayFrom,
            image: {
                id: imageName,
                registry: {
                    name: 'unknown',
                    url: parsedImage.domain || 'registry-1.docker.io',
                },
                name: parsedImage.path,
                tag: { value: tagName, semver: isSemver },
                digest: {
                    watch: watchDigest,
                    repo: currentDigest,
                    value: currentDigest,
                },
                architecture,
                os: 'linux',
                version: workloadVersion(source, mergedMeta),
            },
            labels:
                source === undefined
                    ? mergedMeta
                    : { ...mergedMeta, [wudVersionSource]: source },
            snoozedVersion: containerInStore?.snoozedVersion,
            snoozedUntil: containerInStore?.snoozedUntil,
            result:
                imageChanged &&
                (source !== undefined ||
                    containerInStore.labels?.[wudVersionSource] !== undefined)
                    ? { tag: tagName }
                    : (containerInStore?.result ?? { tag: tagName }),
            updateAvailable: false,
            updateKind: { kind: 'unknown' },
        } as Container);
    }

    // ─── Version lookup & Tag filtering ───────────────────────────────────────

    async findNewVersion(container: Container, logContainer: any) {
        const selectVersion =
            prepareVersionSource(container) !== undefined
                ? 'single-platform'
                : false;
        let registryProvider;
        try {
            registryProvider = getRegistry(container.image.registry.name);
        } catch {
            throw new Error(
                `Unsupported registry (${container.image.registry.name})`,
            );
        }
        const result: any = { tag: container.image.tag.value };

        const watchDigestMeta =
            container.labels?.[wudWatchDigest] ??
            container.labels?.[wudWatchDigestCanonical];
        let watchDigest = false;
        if (watchDigestMeta !== undefined && watchDigestMeta !== '') {
            watchDigest = watchDigestMeta.toLowerCase() === 'true';
        } else if (!container.image.tag.semver) {
            watchDigest = registryProvider.shouldWatchDigest(
                undefined,
                container.image.name,
                this.configuration.watchdigestdefault,
            );
        }
        if (container.image.digest) {
            container.image.digest.watch = watchDigest;
        } else {
            container.image.digest = { watch: watchDigest };
        }

        if (!container.image.tag.semver && !watchDigest) {
            this.log.warn(
                `Image ${container.image.name} is not semver and digest watching is disabled. ` +
                    `Configure wud.watch.digest=true on the task/job or set watchdigestdefault.`,
            );
        }

        const tags =
            container.image.tag.semver || container.includeTags
                ? await registryProvider.getTags(container.image)
                : [];

        const tagsCandidates = this.getTagCandidates(
            container,
            tags,
            logContainer,
        );

        const { tag: candidateTag, remoteDigest: candidateRemoteDigest } =
            await resolveCandidateTag(
                registryProvider,
                container.image,
                tagsCandidates,
                logContainer,
                selectVersion,
            );

        // Keep the best candidate per semver kind (major / minor / patch)
        if (candidateTag && container.image.tag.semver) {
            const candidatesByKind = await resolveUpdateCandidatesByKind(
                registryProvider,
                container,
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
                container,
                candidateTag,
                candidateRemoteDigest,
                result,
                logContainer,
            });
        }

        if (watchDigest && container.image.digest.repo) {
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
                    throw e;
                }
            }
            result.digest = remoteDigest.digest;
            result.created = remoteDigest.created ?? result.created;
            if (remoteDigest.indexDigest) {
                result.indexDigest = remoteDigest.indexDigest;
            }

            let installedDigest = remoteDigest;
            if (remoteDigest.version === 2) {
                const localResolution = await resolveLocalManifestDigest(
                    registryProvider,
                    container,
                    imageToGetDigestFrom,
                    remoteDigest,
                    result,
                    candidateTag,
                    logContainer,
                    selectVersion,
                );
                if (!localResolution.resolved) {
                    return result;
                }
                installedDigest =
                    localResolution.installedDigest ?? remoteDigest;
            } else {
                container.image.digest.value = container.image.digest.repo;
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

    private getTagCandidates(
        container: Container,
        tags: string[],
        logContainer: any,
    ): string[] {
        let filteredTags = tags;

        if (container.includeTags) {
            const includePattern = interpolateTagFilter(
                container.includeTags,
                container,
            );
            const includeTagsRegex = new RegExp(includePattern);
            filteredTags = filteredTags.filter((tag) =>
                includeTagsRegex.test(tag),
            );
        }

        if (container.excludeTags) {
            const excludePattern = interpolateTagFilter(
                container.excludeTags,
                container,
            );
            const excludeTagsRegex = new RegExp(excludePattern);
            filteredTags = filteredTags.filter(
                (tag) => !excludeTagsRegex.test(tag),
            );
        }

        if (container.image.tag.semver) {
            if (filteredTags.length === 0) {
                logContainer.warn(
                    'No tags found on remote registry; check your regex filters',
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
                    filteredTags = filteredTags.filter((tag) =>
                        /^\d/.test(tag),
                    );
                }

                // Exclude pre-releases if current tag is a stable release
                if (!currentComponents.isPrerelease) {
                    filteredTags = filteredTags.filter(
                        (tag) => !isPrerelease(tag),
                    );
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

            filteredTags = filteredTags.filter(
                (tag) =>
                    parseSemver(
                        transformTag(container.transformTags, tag, container),
                    ) !== null,
            );

            // Keep only tags with the same number of numeric segments (when no custom includeTags regex is specified)
            if (!container.includeTags && currentComponents.version) {
                const referenceGroups =
                    currentComponents.version.split('.').length;

                filteredTags = filteredTags.filter((tag) => {
                    const tagComp = extractTagComponents(tag);
                    if (!tagComp.version) return false;
                    const tagGroups = tagComp.version.split('.').length;
                    return tagGroups === referenceGroups;
                });
            }

            filteredTags = filteredTags.filter((tag) => {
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
            });

            filteredTags.sort((t1, t2) => {
                const greater = isGreaterSemver(
                    transformTag(container.transformTags, t2, container),
                    transformTag(container.transformTags, t1, container),
                );
                return greater ? 1 : -1;
            });
        } else {
            filteredTags = [];
        }

        return filteredTags;
    }

    private normalizeContainer(container: Container): Container {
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
        return validateContainer(containerWithNormalizedImage);
    }

    mapContainerToContainerReport(containerWithResult: Container) {
        const logContainer = this.log.child({
            container: fullName(containerWithResult),
        });
        const containerReport = {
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

    async getClusterArchitecture(): Promise<string> {
        try {
            const response = await this.apiClient.get('/v1/nodes');
            const nodes = response.data || [];
            if (Array.isArray(nodes) && nodes.length > 0) {
                const firstNodeId = nodes[0].ID;
                if (firstNodeId) {
                    const nodeDetails = await this.apiClient.get(
                        `/v1/node/${encodeURIComponent(firstNodeId)}`,
                    );
                    const arch = nodeDetails.data?.Attributes?.['kernel.arch'];
                    if (arch) {
                        if (arch === 'x86_64' || arch === 'amd64')
                            return 'amd64';
                        if (arch === 'aarch64' || arch === 'arm64')
                            return 'arm64';
                        if (arch.startsWith('arm')) return 'arm';
                        return arch;
                    }
                }
            }
        } catch (e: any) {
            this.log.warn(
                `Unable to query Nomad nodes for architecture (${e.message}). Defaulting to 'amd64'.`,
            );
        }
        return 'amd64';
    }

    private updatePrometheusGauge(containers: Container[]) {
        const gauge = getWatchContainerGauge();
        if (gauge) {
            gauge.set({ type: this.type, name: this.name }, containers.length);
        }
    }
}

export default Nomad;
