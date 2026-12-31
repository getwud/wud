import fs from 'fs';
import { HttpResponse, HttpTlsOptions, httpGet } from '../../../http/client';
import parse from '../../../model/imageRef';
import { parse as parseSemver, transform as transformTag } from '../../../tag';
import {
    NOMAD_META_PREFIXES,
    wudWatch,
    wudWatchCanonical,
    wudWatchDigest,
    wudWatchDigestCanonical,
    getMetaValue,
} from './annotation';
import { extractCommonWudMetadata, getPrefixedMetaValue } from '../../metadata';
import * as storeContainer from '../../../store/container';
import { Container } from '../../../model/container';
import { getRegistry, hasRegistry } from '../../../registry';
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
import Component, { ComponentConfiguration } from '../../../registry/Component';

// ─── Types & constants ────────────────────────────────────────────────────────

export interface NomadWatcherConfiguration extends CommonWatcherConfiguration {
    url: string;
    token?: string;
    namespace: string;
    cafile?: string;
    certfile?: string;
    keyfile?: string;
    drivers: string[];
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

// ─── Pure helper functions ───────────────────────────────────────────────────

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

// ─── Main Class ──────────────────────────────────────────────────────────────

/**
 * HashiCorp Nomad Watcher Component.
 *
 * Watches Nomad jobs and task groups running container images (Docker, Podman)
 * and reports update availability using the WUD pipeline.
 */
export interface NomadApiClient {
    get<T = unknown>(url: string): Promise<HttpResponse<T>>;
}

export class Nomad extends Watcher {
    public configuration: NomadWatcherConfiguration =
        {} as NomadWatcherConfiguration;

    public apiClient!: NomadApiClient;

    // ─── Configuration Schema ─────────────────────────────────────────────────

    getConfigurationSchema() {
        return this.joi.object().keys({
            /** Nomad HTTP API URL. */
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .default('http://localhost:4646'),

            /** Nomad ACL secret token (optional). */
            token: this.joi.string().allow('').default(''),

            /** Nomad namespace to watch ('*' for all namespaces, or a specific namespace). */
            namespace: this.joi.string().default('*'),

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

            ...createCommonWatcherSchema(this.joi),
        });
    }

    /**
     * Mask sensitive values in configuration logs.
     */
    maskConfiguration(
        configuration?: ComponentConfiguration,
    ): ComponentConfiguration {
        const conf = { ...(configuration || this.configuration) };
        if (conf.address) {
            conf.address = Component.maskUrl(conf.address);
        }
        if (conf.token) {
            conf.token = Component.mask(conf.token);
        }
        return conf;
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    async init() {
        this.initApiClient();
        this.scheduleWatchCron();
    }

    initApiClient() {
        let tls: HttpTlsOptions | undefined;
        if (
            this.configuration.cafile ||
            this.configuration.certfile ||
            this.configuration.keyfile
        ) {
            tls = {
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
            };
        }

        const headers: Record<string, string> = {};
        if (this.configuration.token) {
            headers['X-Nomad-Token'] = this.configuration.token;
        }

        const baseURL = this.configuration.url.replace(/\/$/, '');
        this.apiClient = {
            get: <T = unknown>(url: string) =>
                httpGet<T>(url, {
                    baseURL,
                    headers,
                    tls,
                    timeout: 10000,
                }),
        };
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

        // Prune old containers from store (never in one-shot mode)
        if (!isOneshot()) {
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
            stack: stackMeta,
            delayLabels,
        } = extractCommonWudMetadata((key) =>
            getPrefixedMetaValue(
                mergedMeta,
                key,
                NOMAD_META_PREFIXES,
                task.Name,
            ),
        );
        const source = getMeta(wudVersionSource, 'getwud.app/version.source');
        const stack =
            stackMeta ?? (namespace !== 'default' ? namespace : job.Name);
        const {
            delay,
            delayPatch,
            delayMinor,
            delayMajor,
            delayFrom,
            delayStrategy,
        } = this.resolveContainerDelays(delayLabels, this.configuration);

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
                const watchDigest = this.resolveWatchDigest({
                    watchDigestLabel: getMeta(
                        wudWatchDigest,
                        wudWatchDigestCanonical,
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

        const watchDigest = this.resolveWatchDigest({
            watchDigestLabel: getMeta(wudWatchDigest, wudWatchDigestCanonical),
            isSemver,
            registryUrl: parsedImage.domain || 'registry-1.docker.io',
            imageName: parsedImage.path,
        });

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
            delayStrategy,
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
        logContainer: TagCandidateLogger,
    ): string[] {
        return getTagCandidates(container, tags, logContainer);
    }

    async getClusterArchitecture(): Promise<string> {
        try {
            const response =
                await this.apiClient.get<Array<{ ID?: string }>>('/v1/nodes');
            const nodes = response.data || [];
            if (Array.isArray(nodes) && nodes.length > 0) {
                const firstNodeId = nodes[0].ID;
                if (firstNodeId) {
                    const nodeDetails = await this.apiClient.get<{
                        Attributes?: Record<string, string>;
                    }>(`/v1/node/${encodeURIComponent(firstNodeId)}`);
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
}

export default Nomad;
