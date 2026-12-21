import Joi from 'joi';
import JoiCronExpression from 'joi-cron-expression';
const joi = JoiCronExpression(Joi);
import cron from 'node-cron';
import parse from 'parse-docker-image-name';
import { Logger } from 'pino';
import {
    KubeConfig,
    AppsV1Api,
    CoreV1Api,
    BatchV1Api,
} from '@kubernetes/client-node';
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
    getAnnotationValue,
    KEY_WATCH,
    KEY_TAG_INCLUDE,
    KEY_TAG_EXCLUDE,
    KEY_TAG_TRANSFORM,
    KEY_WATCH_DIGEST,
    KEY_LINK_TEMPLATE,
    KEY_LINK_CHANGELOG,
    KEY_LINK_UPSTREAM,
    KEY_LINK_DOC,
    KEY_DISPLAY_NAME,
    KEY_DISPLAY_ICON,
    KEY_TRIGGER_INCLUDE,
    KEY_TRIGGER_EXCLUDE,
    KEY_STACK,
    KEY_WATCH_DELAY,
    KEY_TAG_DELAY,
    KEY_WATCH_DELAY_PATCH,
    KEY_WATCH_DELAY_MINOR,
    KEY_WATCH_DELAY_MAJOR,
    KEY_WATCH_DELAY_FROM,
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
import { isOneshot } from '../../../runtime/mode';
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
import { ComponentConfiguration } from '../../../registry/Component';

// ─── Types & constants ────────────────────────────────────────────────────────

export type WorkloadKind =
    'Deployment' | 'StatefulSet' | 'DaemonSet' | 'CronJob';

export interface KubernetesWatcherConfiguration extends ComponentConfiguration {
    kubeconfig?: string;
    namespace: string;
    cron: string;
    jitter: number;
    watchbydefault: boolean;
    watchdigestdefault?: boolean;
    watchatstart: boolean;
    workloadtypes: WorkloadKind[];
    delay?: string;
    delaypatch?: string;
    delayminor?: string;
    delaymajor?: string;
    delayfrom?: string;
}

/** Internal representation of a K8s workload before WUD mapping. */
export interface K8sWorkload {
    kind: WorkloadKind;
    namespace: string;
    name: string;
    annotations: Record<string, string>;
    containers: K8sContainerSpec[];
}

/** Per-container spec extracted from the workload. */
export interface K8sContainerSpec {
    name: string;
    image: string; // e.g. "nginx:1.27" or "docker.io/library/nginx:1.27"
    imageID?: string; // from Pod status.containerStatuses[].imageID (if available)
}

const START_WATCHER_DELAY_MS = 1000;

// ─── Pure helper functions (module-level, testable in isolation) ───────────────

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
 * Determine if a workload should be watched based on the getwud.app/watch
 * annotation value and the watchByDefault configuration option.
 */
export function isWorkloadToWatch(
    wudWatchAnnotationValue: string | undefined,
    watchByDefault: boolean,
): boolean {
    if (
        wudWatchAnnotationValue !== undefined &&
        wudWatchAnnotationValue !== ''
    ) {
        return wudWatchAnnotationValue.toLowerCase() === 'true';
    }
    return watchByDefault;
}

/**
 * Extract the sha256 digest from a K8s imageID.
 *
 * K8s imageID format examples:
 *   docker-pullable://docker.io/library/nginx@sha256:abc123
 *   docker.io/library/nginx@sha256:abc123
 *   sha256:abc123
 *
 * Returns the "sha256:..." string, or undefined if not parseable.
 */
export function extractDigestFromImageID(
    imageID: string | undefined,
): string | undefined {
    if (!imageID) return undefined;
    const atIndex = imageID.lastIndexOf('@');
    if (atIndex === -1) return undefined;
    const digestPart = imageID.substring(atIndex + 1);
    if (digestPart.startsWith('sha256:')) return digestPart;
    return undefined;
}

/**
 * Build the unique WUD container id for a K8s workload container.
 * Format: {namespace}_{kind}_{workloadName}_{containerName}
 * All lowercased to match WUD conventions.
 */
export function buildContainerId(
    namespace: string,
    kind: string,
    workloadName: string,
    containerName: string,
): string {
    return `${namespace}_${kind.toLowerCase()}_${workloadName}_${containerName}`;
}

/**
 * Determine if the image of a workload container differs from the image of
 * its store entry (e.g. after the workload has been updated).
 * The container id is stable across image updates, so a stale store entry
 * must be detected by comparing:
 *   - the image id (Pod imageID, or image name when no Pod status is available)
 *   - the tag (a new tag can share the digest of the old one, e.g. 16 -> 16.4)
 */
export function isWorkloadImageChanged(
    containerInStore: Container,
    containerSpec: K8sContainerSpec,
): boolean {
    const currentImageId = containerSpec.imageID ?? containerSpec.image;
    const currentTag = parse(containerSpec.image)?.tag || 'latest';
    return (
        containerInStore.image?.id !== currentImageId ||
        containerInStore.image?.tag?.value !== currentTag
    );
}

/** The first running Pod can still reference the previous deployment. */
function matchesRepository(
    image: Container['image'],
    reference: string,
): boolean {
    const parsed = parse(
        reference.replace(/^docker-pullable:\/\//, '').split('@')[0],
    );
    if (!parsed?.path) return false;
    const url = parsed.domain || 'registry-1.docker.io';
    const provider = findRegistryProvider(url, getRegistries());
    if (!provider || provider.getId() !== image.registry.name) return false;
    const normalized = provider.normalizeImage({
        ...image,
        name: parsed.path,
        registry: { name: 'unknown', url },
    });
    return (
        normalized.name === image.name &&
        normalized.registry.url === image.registry.url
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

// ─── Main class ────────────────────────────────────────────────────────────────

/**
 * Kubernetes Watcher Component.
 *
 * Watches Kubernetes workloads (Deployments, StatefulSets, DaemonSets, CronJobs) and reports
 * image update availability using the same pipeline as the Docker watcher.
 */
export class Kubernetes extends Watcher {
    public configuration: KubernetesWatcherConfiguration =
        {} as KubernetesWatcherConfiguration;

    /** K8s clients */
    public appsV1Api!: AppsV1Api;
    public coreV1Api!: CoreV1Api;
    public batchV1Api!: BatchV1Api;

    /** Cron job handle */
    public watchCron: any;
    public watchCronTimeout: any;

    // ─── Configuration Schema ─────────────────────────────────────────────────

    getConfigurationSchema() {
        return joi.object().keys({
            /**
             * Path to a kubeconfig file.
             * If omitted, in-cluster config (ServiceAccount) is used.
             */
            kubeconfig: this.joi.string().optional(),

            /**
             * Kubernetes namespace to watch.
             * Empty string (default) means all namespaces.
             */
            namespace: this.joi.string().allow('').default(''),

            /** Cron schedule for periodic polling. */
            cron: joi.string().cron().default('0 * * * *'),

            /** Random jitter in ms applied to the cron schedule. */
            jitter: this.joi.number().integer().min(0).default(60000),

            /** If true, watch all workloads by default (no annotation required). */
            watchbydefault: this.joi.boolean().default(true),

            /** If true, watch image digest by default for non-semver images. */
            watchdigestdefault: this.joi.boolean().optional(),

            /** If true, trigger an initial watch cycle at startup. */
            watchatstart: this.joi.boolean().default(true),

            /** Supported workload types to discover. */
            workloadtypes: this.joi
                .array()
                .items(
                    this.joi
                        .string()
                        .valid(
                            'Deployment',
                            'StatefulSet',
                            'DaemonSet',
                            'CronJob',
                        ),
                )
                .default(['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob']),

            ...createDelayConfigurationSchema(this.joi),
        });
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    /**
     * Initialize the K8s API clients and schedule the cron.
     */
    async init() {
        this.initK8sClient();

        if (isOneshot()) {
            this.log.info(
                'One-shot mode: cron and watch at start are disabled',
            );
            return;
        }

        this.log.info(`Cron scheduled (${this.configuration.cron})`);
        this.watchCron = cron.schedule(
            this.configuration.cron,
            () => this.watchFromCron(),
            { maxRandomDelay: this.configuration.jitter },
        );

        // Only run at start if the store is empty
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

    /**
     * Build and configure K8s API clients from kubeconfig or in-cluster config.
     */
    initK8sClient() {
        const kc = new KubeConfig();
        if (this.configuration.kubeconfig) {
            this.log.info(
                `Loading kubeconfig from file: ${this.configuration.kubeconfig}`,
            );
            kc.loadFromFile(this.configuration.kubeconfig);
        } else {
            this.log.info('Loading in-cluster kubeconfig');
            kc.loadFromCluster();
        }
        this.appsV1Api = kc.makeApiClient(AppsV1Api);
        this.coreV1Api = kc.makeApiClient(CoreV1Api);
        this.batchV1Api = kc.makeApiClient(BatchV1Api);
    }

    /**
     * Deregister the component: stop cron and clear timeouts.
     */
    async deregisterComponent() {
        if (this.watchCron) {
            this.watchCron.stop();
            delete this.watchCron;
        }
        if (this.watchCronTimeout) {
            clearTimeout(this.watchCronTimeout);
        }
    }

    // ─── Watch ────────────────────────────────────────────────────────────────

    /**
     * Called by the cron schedule. Runs watch() and logs statistics.
     */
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

    /**
     * Main watch method. Discovers all workloads, maps them to WUD Containers,
     * then calls watchContainer() on each.
     */
    async watch() {
        let containers: Container[] = [];

        event.emitWatcherStart(this);

        try {
            containers = await this.getContainers();
        } catch (e: any) {
            this.log.warn(
                `Error when trying to get the list of workloads to watch (${e.message})`,
            );
        }

        try {
            const containerReports =
                await this.processWatchContainers(containers);
            event.emitContainerReports(containerReports);
            return containerReports;
        } catch (e: any) {
            this.log.warn(
                `Error when processing some containers (${e.message})`,
            );
            return [];
        } finally {
            event.emitWatcherStop(this);
        }
    }

    /**
     * Watch a single WUD Container (find new version, update store).
     */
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

    // ─── Workload Discovery ───────────────────────────────────────────────────

    /**
     * Discover all K8s workloads and convert them to WUD Container objects.
     */
    async getContainers(): Promise<Container[]> {
        const workloads = await this.listWorkloads();

        const filtered = workloads.filter((w) =>
            isWorkloadToWatch(
                getAnnotationValue(w.annotations, KEY_WATCH),
                this.configuration.watchbydefault,
            ),
        );

        // Resolve node architecture once per watch cycle
        const architecture = await this.getClusterArchitecture();

        const containerPromises = filtered.flatMap((workload) =>
            workload.containers.map((containerSpec) =>
                this.mapWorkloadContainerToWudContainer(
                    workload,
                    containerSpec,
                    architecture,
                ).catch((e) => {
                    this.log.warn(
                        `Failed to map workload container ${workload.namespace}/${workload.name}/${containerSpec.name}: ${e.message}`,
                    );
                    return e;
                }),
            ),
        );

        const containersWithImage = (
            await Promise.all(containerPromises)
        ).filter(
            (result) => !(result instanceof Error) && result !== undefined,
        );

        // Prune old containers from the store (never in one-shot mode)
        if (!isOneshot()) {
            try {
                const containersFromStore = storeContainer.getContainers({
                    watcher: this.name,
                });
                pruneOldContainers(containersWithImage, containersFromStore);
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                this.log.warn(
                    `Error when trying to prune the old containers (${message})`,
                );
            }
        }

        this.updatePrometheusGauge(containersWithImage);
        return containersWithImage;
    }

    /**
     * List workloads from K8s API based on configured workloadtypes.
     * Returns them as normalized K8sWorkload objects.
     */
    async listWorkloads(): Promise<K8sWorkload[]> {
        const workloads: K8sWorkload[] = [];
        const kinds = this.configuration.workloadtypes ?? [
            'Deployment',
            'StatefulSet',
            'DaemonSet',
            'CronJob',
        ];
        const namespace = this.configuration.namespace;

        const listPromises: Array<Promise<K8sWorkload[]>> = [];

        if (kinds.includes('Deployment')) {
            listPromises.push(this.listDeployments(namespace));
        }
        if (kinds.includes('StatefulSet')) {
            listPromises.push(this.listStatefulSets(namespace));
        }
        if (kinds.includes('DaemonSet')) {
            listPromises.push(this.listDaemonSets(namespace));
        }
        if (kinds.includes('CronJob')) {
            listPromises.push(this.listCronJobs(namespace));
        }

        const results = await Promise.allSettled(listPromises);
        for (const result of results) {
            if (result.status === 'fulfilled') {
                workloads.push(...result.value);
            } else {
                this.log.warn(
                    `Failed to list some workloads: ${result.reason?.message}`,
                );
            }
        }
        return workloads;
    }

    private async listDeployments(namespace: string): Promise<K8sWorkload[]> {
        let response: any;
        if (namespace) {
            response = await this.appsV1Api.listNamespacedDeployment({
                namespace,
            });
        } else {
            response = await this.appsV1Api.listDeploymentForAllNamespaces();
        }
        return this.mapDeploymentItems(response?.items ?? []);
    }

    private async mapDeploymentItems(items: any[]): Promise<K8sWorkload[]> {
        const workloads: K8sWorkload[] = [];
        for (const d of items) {
            if (!d.spec?.template?.spec) continue;
            const ns = d.metadata?.namespace ?? 'default';
            const statusMap = await this.getImageIDsFromPods(
                ns,
                d.spec?.selector?.matchLabels ?? {},
            );
            workloads.push({
                kind: 'Deployment',
                namespace: ns,
                name: d.metadata?.name ?? '',
                annotations: d.metadata?.annotations ?? {},
                containers: (d.spec.template.spec.containers ?? []).map(
                    (c: any) => ({
                        name: c.name,
                        image: c.image ?? '',
                        imageID: statusMap.get(c.name),
                    }),
                ),
            });
        }
        return workloads;
    }

    private async listStatefulSets(namespace: string): Promise<K8sWorkload[]> {
        let response: any;
        if (namespace) {
            response = await this.appsV1Api.listNamespacedStatefulSet({
                namespace,
            });
        } else {
            response = await this.appsV1Api.listStatefulSetForAllNamespaces();
        }
        const workloads: K8sWorkload[] = [];
        for (const s of response?.items ?? []) {
            if (!s.spec?.template?.spec) continue;
            const ns = s.metadata?.namespace ?? 'default';
            const statusMap = await this.getImageIDsFromPods(
                ns,
                s.spec?.selector?.matchLabels ?? {},
            );
            workloads.push({
                kind: 'StatefulSet',
                namespace: ns,
                name: s.metadata?.name ?? '',
                annotations: s.metadata?.annotations ?? {},
                containers: (s.spec.template.spec.containers ?? []).map(
                    (c: any) => ({
                        name: c.name,
                        image: c.image ?? '',
                        imageID: statusMap.get(c.name),
                    }),
                ),
            });
        }
        return workloads;
    }

    private async listDaemonSets(namespace: string): Promise<K8sWorkload[]> {
        let response: any;
        if (namespace) {
            response = await this.appsV1Api.listNamespacedDaemonSet({
                namespace,
            });
        } else {
            response = await this.appsV1Api.listDaemonSetForAllNamespaces();
        }
        return (response?.items ?? [])
            .filter((ds: any) => ds.spec?.template?.spec)
            .map((ds: any) => ({
                kind: 'DaemonSet' as WorkloadKind,
                namespace: ds.metadata?.namespace ?? 'default',
                name: ds.metadata?.name ?? '',
                annotations: ds.metadata?.annotations ?? {},
                // DaemonSet: no single Pod to query imageID from -> imageID undefined
                containers: (ds.spec.template.spec.containers ?? []).map(
                    (c: any) => ({
                        name: c.name,
                        image: c.image ?? '',
                        imageID: undefined,
                    }),
                ),
            }));
    }

    private async listCronJobs(namespace: string): Promise<K8sWorkload[]> {
        let response: any;
        if (namespace) {
            response = await this.batchV1Api.listNamespacedCronJob({
                namespace,
            });
        } else {
            response = await this.batchV1Api.listCronJobForAllNamespaces();
        }
        return (response?.items ?? [])
            .filter((cj: any) => cj.spec?.jobTemplate?.spec?.template?.spec)
            .map((cj: any) => ({
                kind: 'CronJob' as WorkloadKind,
                namespace: cj.metadata?.namespace ?? 'default',
                name: cj.metadata?.name ?? '',
                annotations: cj.metadata?.annotations ?? {},
                // CronJob: containers are not running -> no imageID
                containers: (
                    cj.spec.jobTemplate.spec.template.spec.containers ?? []
                ).map((c: any) => ({
                    name: c.name,
                    image: c.image ?? '',
                    imageID: undefined,
                })),
            }));
    }

    /**
     * List Pods matching a label selector and extract imageIDs per container name.
     * Returns a Map<containerName, imageID>.
     * On error, returns an empty Map (graceful degradation — digest watching disabled).
     */
    public async getImageIDsFromPods(
        namespace: string,
        matchLabels: Record<string, string>,
    ): Promise<Map<string, string>> {
        const statusMap = new Map<string, string>();
        try {
            const labelSelector = Object.entries(matchLabels)
                .map(([k, v]) => `${k}=${v}`)
                .join(',');

            if (!labelSelector) return statusMap;

            const podResponse = await this.coreV1Api.listNamespacedPod({
                namespace,
                labelSelector,
            });

            // Take the first Running pod's container statuses
            const runningPod = (podResponse.items ?? []).find(
                (pod: any) => pod.status?.phase === 'Running',
            );
            if (!runningPod) return statusMap;

            const containerStatuses =
                runningPod.status?.containerStatuses ?? [];
            for (const cs of containerStatuses) {
                if (cs.name && cs.imageID) {
                    statusMap.set(cs.name, cs.imageID);
                }
            }
        } catch (e: any) {
            this.log.debug(
                `Unable to get Pod statuses for imageID extraction (${e.message}). Digest watching will be disabled for this workload.`,
            );
        }
        return statusMap;
    }

    /**
     * Map a single K8s workload + container spec to a WUD Container object.
     */
    async mapWorkloadContainerToWudContainer(
        workload: K8sWorkload,
        containerSpec: K8sContainerSpec,
        architecture: string,
    ): Promise<Container> {
        const annotations = workload.annotations;

        // Annotation helpers (per-container suffix or workload-level across all prefixes)
        const getAnnotation = (key: string): string | undefined =>
            getAnnotationValue(annotations, key, containerSpec.name);

        const includeTags = getAnnotation(KEY_TAG_INCLUDE);
        const source =
            getAnnotation('version.source') ?? annotations?.[wudVersionSource];
        const excludeTags = getAnnotation(KEY_TAG_EXCLUDE);
        const transformTags = getAnnotation(KEY_TAG_TRANSFORM);
        const linkTemplate = getAnnotation(KEY_LINK_TEMPLATE);
        const changelogUrl = getAnnotation(KEY_LINK_CHANGELOG);
        const upstreamUrl = getAnnotation(KEY_LINK_UPSTREAM);
        const documentationUrl = getAnnotation(KEY_LINK_DOC);
        const displayName = getAnnotation(KEY_DISPLAY_NAME);
        const displayIcon = getAnnotation(KEY_DISPLAY_ICON);
        const triggerInclude = getAnnotation(KEY_TRIGGER_INCLUDE);
        const triggerExclude = getAnnotation(KEY_TRIGGER_EXCLUDE);
        const stack = getAnnotation(KEY_STACK) ?? workload.namespace;
        const { delay, delayPatch, delayMinor, delayMajor, delayFrom } =
            this.resolveContainerDelays(
                {
                    delay:
                        getAnnotation(KEY_WATCH_DELAY) ||
                        getAnnotation(KEY_TAG_DELAY),
                    delayPatch: getAnnotation(KEY_WATCH_DELAY_PATCH),
                    delayMinor: getAnnotation(KEY_WATCH_DELAY_MINOR),
                    delayMajor: getAnnotation(KEY_WATCH_DELAY_MAJOR),
                    delayFrom: getAnnotation(KEY_WATCH_DELAY_FROM),
                },
                this.configuration,
            );

        const containerId = buildContainerId(
            workload.namespace,
            workload.kind,
            workload.name,
            containerSpec.name,
        );

        // Check if already in store (skip API call for image details)
        // One-shot mode: never read from the store (not initialized)
        const containerInStore = isOneshot()
            ? undefined
            : storeContainer.getContainer(containerId);
        const imageChanged =
            containerInStore !== undefined &&
            (isWorkloadImageChanged(containerInStore, containerSpec) ||
                containerInStore.labels?.[wudVersionSource] !== source ||
                (source !== undefined &&
                    (containerInStore.image.architecture !== architecture ||
                        !matchesRepository(
                            containerInStore.image,
                            containerSpec.image,
                        ))));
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
                const watchDigestAnnotation = getAnnotationValue(
                    annotations,
                    KEY_WATCH_DIGEST,
                    containerInStore.name,
                );
                let watchDigest = false;
                if (
                    watchDigestAnnotation !== undefined &&
                    watchDigestAnnotation !== ''
                ) {
                    watchDigest =
                        watchDigestAnnotation.toLowerCase() === 'true';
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

        // Parse image name
        const imageName = containerSpec.image;
        if (!imageName) {
            throw new Error(`Empty image for ${containerId}`);
        }

        let parsedImage = parse(imageName);
        const tagName =
            parsedImage && parsedImage.tag ? parsedImage.tag : 'latest';

        if (!parsedImage) {
            parsedImage = { domain: '', path: imageName, tag: tagName };
        }

        // Determine if semver
        const parsedTag = parseSemver(
            transformTag(transformTags, tagName, containerSpec.name),
        );
        const isSemver = parsedTag !== null && parsedTag !== undefined;

        // Determine digest watching
        const watchDigestAnnotation = getAnnotation(KEY_WATCH_DIGEST);
        let watchDigest = false;
        if (
            watchDigestAnnotation !== undefined &&
            watchDigestAnnotation !== ''
        ) {
            watchDigest = watchDigestAnnotation.toLowerCase() === 'true';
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

        // Extract current digest from K8s imageID (from Pod status)
        const currentDigest = extractDigestFromImageID(containerSpec.imageID);

        // The imageID itself is the "local image id" equivalent
        const imageId = containerSpec.imageID ?? imageName;

        return this.normalizeContainer({
            id: containerId,
            name: `${workload.namespace}_${workload.kind.toLowerCase()}_${workload.name}_${containerSpec.name}`,
            displayName:
                displayName ?? `${workload.name} / ${containerSpec.name}`,
            displayIcon: displayIcon ?? 'mdi:kubernetes',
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
                id: imageId,
                registry: {
                    name: 'unknown', // Overwritten by normalizeContainer
                    url: parsedImage.domain || 'registry-1.docker.io',
                },
                name: parsedImage.path,
                tag: { value: tagName, semver: isSemver },
                digest: {
                    watch: watchDigest,
                    repo: currentDigest, // pullable digest of current image
                    value: currentDigest, // local digest for comparison
                },
                architecture,
                os: 'linux',
                version: workloadVersion(
                    source,
                    annotations,
                    annotations?.['app.kubernetes.io/version'],
                ),
            },
            labels:
                source === undefined
                    ? annotations
                    : { ...annotations, [wudVersionSource]: source },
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

    // ─── Version lookup ───────────────────────────────────────────────────────

    /**
     * Find a new version for a container using the WUD registry pipeline.
     * Mirrors Docker.findNewVersion().
     */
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

        const watchDigestAnnotation = getAnnotationValue(
            container.labels,
            KEY_WATCH_DIGEST,
            container.name,
        );
        let watchDigest = false;
        if (
            watchDigestAnnotation !== undefined &&
            watchDigestAnnotation !== ''
        ) {
            watchDigest = watchDigestAnnotation.toLowerCase() === 'true';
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
                    `Configure getwud.app/watch.digest=true on the workload or set watchdigestdefault.`,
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

        const currentImage =
            !selectVersion ||
            (container.image.id?.endsWith('@' + container.image.digest.repo) &&
                matchesRepository(container.image, container.image.id));
        if (!currentImage) delete container.image.version;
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
                installedDigest: currentImage ? installedDigest : undefined,
                result,
                logContainer,
            });
        }

        return result;
    }

    // ─── Tag candidate filtering ──────────────────────────────────────────────

    /**
     * Filter and sort tag candidates for a container.
     */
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
        } else {
            filteredTags = filteredTags.filter((tag) => !tag.startsWith('sha'));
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

        filteredTags = filteredTags.filter((tag) => !tag.endsWith('.sig'));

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

    // ─── Normalisation & Store ─────────────────────────────────────────────────

    /**
     * Normalize a container (resolve registry, validate).
     * Mirrors Docker.normalizeContainer().
     */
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

    /**
     * Compare with DB, insert or update.
     * Mirrors Docker.mapContainerToContainerReport().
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

    // ─── Infrastructure helpers ───────────────────────────────────────────────

    /**
     * Get the architecture of the cluster nodes.
     * Returns the architecture of the first node, or 'amd64' as fallback.
     */
    async getClusterArchitecture(): Promise<string> {
        try {
            const response = await this.coreV1Api.listNode();
            const nodes = response.items ?? [];
            if (nodes.length > 0) {
                const arch =
                    nodes[0].metadata?.labels?.['kubernetes.io/arch'] ??
                    nodes[0].status?.nodeInfo?.architecture ??
                    'amd64';
                return arch;
            }
        } catch (e: any) {
            this.log.warn(
                `Unable to list K8s nodes to get architecture (${e.message}). Defaulting to 'amd64'.`,
            );
        }
        return 'amd64';
    }

    /**
     * Update the Prometheus gauge for the number of watched containers.
     */
    private updatePrometheusGauge(containers: Container[]) {
        const gauge = getWatchContainerGauge();
        if (gauge) {
            gauge.set({ type: this.type, name: this.name }, containers.length);
        }
    }
}

export default Kubernetes;
