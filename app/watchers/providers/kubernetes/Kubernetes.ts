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
import { getRegistries, getRegistry, hasRegistry } from '../../../registry';
import { findRegistryProvider } from '../../../registries/registryProvider';
import { isNonContainerArtifactError } from '../../../registries/Registry';
import { isOneshot } from '../../../runtime/mode';
import Watcher, {
    CommonWatcherConfiguration,
    createCommonWatcherSchema,
    pruneOldContainers,
} from '../../Watcher';
import { resolveCandidateUpdate } from '../../candidateResolution';
import { prepareVersionSource, resolveDigestConfig } from '../../imageConfig';
import { resolveLocalManifestDigest } from '../../localManifestDigest';
import { getTagCandidates, type TagCandidateLogger } from '../../tagCandidates';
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
                if (containerInStore.delayStrategy !== delayStrategy) {
                    containerInStore.delayStrategy = delayStrategy;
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
            await resolveCandidateUpdate({
                registryProvider,
                container,
                tagsCandidates,
                result,
                logContainer,
                selectVersion,
                maxCandidates: this.configuration.delaymaxcandidates,
            });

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
        logContainer: TagCandidateLogger,
    ): string[] {
        return getTagCandidates(container, tags, logContainer);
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
