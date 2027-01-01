import parse from '../../../model/imageRef';
import {
    KubeConfig,
    AppsV1Api,
    CoreV1Api,
    BatchV1Api,
} from '@kubernetes/client-node';
import { parse as parseSemver, transform as transformTag } from '../../../tag';
import { getAnnotationValue, KEY_WATCH, KEY_WATCH_DIGEST } from './annotation';
import { extractCommonWudMetadata } from '../../metadata';
import * as storeContainer from '../../../store/container';
import { Container } from '../../../model/container';
import { getRegistries, hasRegistry } from '../../../registry';
import { findRegistryProvider } from '../../../registries/registryProvider';
import { isOneshot } from '../../../runtime/mode';
import Watcher, {
    CommonWatcherConfiguration,
    createCommonWatcherSchema,
    pruneOldContainers,
} from '../../Watcher';
import {
    wudVersionSource,
    workloadVersion,
} from '../../../model/versionSource';

// ─── Types & constants ────────────────────────────────────────────────────────

export type WorkloadKind =
    'Deployment' | 'StatefulSet' | 'DaemonSet' | 'CronJob';

export interface KubernetesWatcherConfiguration extends CommonWatcherConfiguration {
    kubeconfig?: string;
    namespace: string;
    workloadtypes: WorkloadKind[];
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

// ─── Pure helper functions (module-level, testable in isolation) ───────────────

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

    // ─── Configuration Schema ─────────────────────────────────────────────────

    getConfigurationSchema() {
        return this.joi.object().keys({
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

            ...createCommonWatcherSchema(this.joi),
        });
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    /**
     * Initialize the K8s API clients and schedule the cron.
     */
    async init() {
        this.initK8sClient();
        this.scheduleWatchCron();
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

    private async listWorkloadKind<
        TItem extends {
            metadata?: {
                namespace?: string;
                name?: string;
                annotations?: Record<string, string>;
            };
        },
    >(options: {
        kind: WorkloadKind;
        namespace: string;
        listNamespaced: (
            namespace: string,
        ) => Promise<{ items?: TItem[] } | undefined>;
        listAllNamespaces: () => Promise<{ items?: TItem[] } | undefined>;
        getPodSpec: (
            item: TItem,
        ) =>
            | { containers?: Array<{ name: string; image?: string }> }
            | undefined;
        getMatchLabels?: (item: TItem) => Record<string, string> | undefined;
    }): Promise<K8sWorkload[]> {
        const response = options.namespace
            ? await options.listNamespaced(options.namespace)
            : await options.listAllNamespaces();
        const workloads: K8sWorkload[] = [];
        for (const item of response?.items ?? []) {
            const podSpec = options.getPodSpec(item);
            if (!podSpec) continue;
            const ns = item.metadata?.namespace ?? 'default';
            const statusMap = options.getMatchLabels
                ? await this.getImageIDsFromPods(
                      ns,
                      options.getMatchLabels(item) ?? {},
                  )
                : undefined;
            workloads.push({
                kind: options.kind,
                namespace: ns,
                name: item.metadata?.name ?? '',
                annotations: item.metadata?.annotations ?? {},
                containers: (podSpec.containers ?? []).map((c) => ({
                    name: c.name,
                    image: c.image ?? '',
                    imageID: statusMap?.get(c.name),
                })),
            });
        }
        return workloads;
    }

    private async listDeployments(namespace: string): Promise<K8sWorkload[]> {
        return this.listWorkloadKind({
            kind: 'Deployment',
            namespace,
            listNamespaced: (ns) =>
                this.appsV1Api.listNamespacedDeployment({ namespace: ns }),
            listAllNamespaces: () =>
                this.appsV1Api.listDeploymentForAllNamespaces(),
            getPodSpec: (d) => d.spec?.template?.spec,
            getMatchLabels: (d) => d.spec?.selector?.matchLabels,
        });
    }

    private async listStatefulSets(namespace: string): Promise<K8sWorkload[]> {
        return this.listWorkloadKind({
            kind: 'StatefulSet',
            namespace,
            listNamespaced: (ns) =>
                this.appsV1Api.listNamespacedStatefulSet({ namespace: ns }),
            listAllNamespaces: () =>
                this.appsV1Api.listStatefulSetForAllNamespaces(),
            getPodSpec: (s) => s.spec?.template?.spec,
            getMatchLabels: (s) => s.spec?.selector?.matchLabels,
        });
    }

    private async listDaemonSets(namespace: string): Promise<K8sWorkload[]> {
        return this.listWorkloadKind({
            kind: 'DaemonSet',
            namespace,
            listNamespaced: (ns) =>
                this.appsV1Api.listNamespacedDaemonSet({ namespace: ns }),
            listAllNamespaces: () =>
                this.appsV1Api.listDaemonSetForAllNamespaces(),
            // DaemonSet: no single Pod to query imageID from -> imageID undefined
            getPodSpec: (ds) => ds.spec?.template?.spec,
        });
    }

    private async listCronJobs(namespace: string): Promise<K8sWorkload[]> {
        return this.listWorkloadKind({
            kind: 'CronJob',
            namespace,
            listNamespaced: (ns) =>
                this.batchV1Api.listNamespacedCronJob({ namespace: ns }),
            listAllNamespaces: () =>
                this.batchV1Api.listCronJobForAllNamespaces(),
            // CronJob: containers are not running -> no imageID
            getPodSpec: (cj) => cj.spec?.jobTemplate?.spec?.template?.spec,
        });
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

        const {
            includeTags,
            excludeTags,
            transformTags,
            linkTemplate,
            changelogUrl,
            upstreamUrl,
            documentationUrl,
            displayName,
            displayIcon,
            triggerInclude,
            triggerExclude,
            stack: stackAnnotation,
            delayLabels,
        } = extractCommonWudMetadata(getAnnotation);
        const source =
            getAnnotation('version.source') ?? annotations?.[wudVersionSource];
        const stack = stackAnnotation ?? workload.namespace;
        const {
            delay,
            delayPatch,
            delayMinor,
            delayMajor,
            delayFrom,
            delayStrategy,
        } = this.resolveContainerDelays(delayLabels, this.configuration);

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
                const watchDigest = this.resolveWatchDigest({
                    watchDigestLabel: getAnnotationValue(
                        annotations,
                        KEY_WATCH_DIGEST,
                        containerInStore.name,
                    ),
                    isSemver: containerInStore.image?.tag?.semver,
                    registryUrl: containerInStore.image?.registry?.url,
                    imageName: containerInStore.image?.name,
                });
                const isUpdated = this.syncStoredContainerFields(
                    containerInStore,
                    {
                        watcher: this.name,
                        resolveRegistryAlias: true,
                        watchDigest,
                        delay,
                        delayPatch,
                        delayMinor,
                        delayMajor,
                        delayFrom,
                        delayStrategy,
                    },
                );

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
        const watchDigest = this.resolveWatchDigest({
            watchDigestLabel: getAnnotation(KEY_WATCH_DIGEST),
            isSemver,
            registryUrl: parsedImage.domain || 'registry-1.docker.io',
            imageName: parsedImage.path,
        });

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
            delayStrategy,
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

    // ─── Version lookup hooks ─────────────────────────────────────────────────

    protected getWatchDigestLabel(container: Container): string | undefined {
        return getAnnotationValue(
            container.labels,
            KEY_WATCH_DIGEST,
            container.name,
        );
    }

    protected isInstalledImageCurrent(
        container: Container,
        selectVersion: boolean | 'single-platform',
    ): boolean {
        return (
            !selectVersion ||
            (Boolean(
                container.image.id?.endsWith('@' + container.image.digest.repo),
            ) &&
                matchesRepository(container.image, container.image.id))
        );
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
}

export default Kubernetes;
