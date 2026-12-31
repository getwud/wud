import fs from 'fs';
import Dockerode from 'dockerode';
import parse from '../../../model/imageRef';
import { parse as parseSemver, transform as transformTag } from '../../../tag';
import {
    dockerStackNamespace,
    dockerStackImage,
    KEY_WATCH,
    KEY_WATCH_DIGEST,
    KEY_STACK,
    getLabelValue,
} from './label';
import { extractCommonWudMetadata } from '../../metadata';
import * as storeContainer from '../../../store/container';
import {
    validate as validateContainer,
    resolveContainerMetadata,
    Container,
} from '../../../model/container';
import { hasRegistry } from '../../../registry';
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

export interface SwarmWatcherConfiguration extends CommonWatcherConfiguration {
    socket: string;
    host?: string;
    port: number;
    cafile?: string;
    certfile?: string;
    keyfile?: string;
    stacks: string[];
}

export function isServiceToWatch(
    watchLabelValue: string | undefined,
    watchByDefault: boolean,
): boolean {
    if (watchLabelValue !== undefined && watchLabelValue !== '') {
        return watchLabelValue.toLowerCase() === 'true';
    }
    return watchByDefault;
}

export function buildContainerId(
    watcherName: string,
    serviceName: string,
    stack?: string,
): string {
    return stack
        ? `${watcherName}_${stack}_${serviceName}`
        : `${watcherName}_${serviceName}`;
}

export function extractDigestFromImage(imageSpec?: string): string | undefined {
    if (!imageSpec) return undefined;
    const atIndex = imageSpec.indexOf('@sha256:');
    if (atIndex !== -1) {
        return imageSpec.substring(atIndex + 1);
    }
    return undefined;
}

/**
 * Determine if the image of a Swarm service differs from the image of
 * its store entry (e.g. after the service has been updated).
 * The container id is stable across service updates, so a stale store entry
 * must be detected by comparing:
 *   - the image id (fullImageSpec, which includes pinned digest if present)
 *   - the tag (a new tag can share the digest of the old one, e.g. 16 -> 16.4)
 *   - the pinned digest (if present in the image spec)
 */
export function isServiceImageChanged(
    containerInStore: Container,
    fullImageSpec: string,
    tagName?: string,
): boolean {
    const currentTag =
        tagName ?? (parse(fullImageSpec.split('@')[0])?.tag || 'latest');
    const pinnedDigest = extractDigestFromImage(fullImageSpec);
    return (
        containerInStore.image?.id !== fullImageSpec ||
        containerInStore.image?.tag?.value !== currentTag ||
        (pinnedDigest !== undefined &&
            containerInStore.image?.digest?.repo !== pinnedDigest &&
            containerInStore.image?.digest?.value !== pinnedDigest)
    );
}

/**
 * Normalize node architecture string to standard container registry architectures.
 */
export function normalizeArchitecture(arch?: string): string {
    if (!arch) {
        return 'amd64';
    }
    const lower = arch.toLowerCase().trim();
    if (lower === 'x86_64' || lower === 'amd64') {
        return 'amd64';
    }
    if (lower === 'aarch64' || lower === 'arm64') {
        return 'arm64';
    }
    if (lower.startsWith('arm')) {
        return 'arm';
    }
    return lower;
}

export class Swarm extends Watcher {
    public configuration: SwarmWatcherConfiguration =
        {} as SwarmWatcherConfiguration;
    docker!: Dockerode;

    getConfigurationSchema() {
        return this.joi
            .object({
                socket: this.joi.string().default('/var/run/docker.sock'),
                host: this.joi.string().hostname().allow('').optional(),
                port: this.joi.number().port().default(2375),
                cafile: this.joi.string().allow('').optional(),
                certfile: this.joi.string().allow('').optional(),
                keyfile: this.joi.string().allow('').optional(),
                stacks: this.joi
                    .alternatives([
                        this.joi.array().items(this.joi.string()),
                        this.joi
                            .string()
                            .empty('')
                            .custom((val) =>
                                val.split(',').map((s) => s.trim()),
                            ),
                    ])
                    .default([]),
                ...createCommonWatcherSchema(this.joi),
            })
            .unknown(true);
    }

    async init() {
        this.initDockerClient();
        this.scheduleWatchCron();
    }

    initDockerClient() {
        if (this.configuration.host) {
            const options: Dockerode.DockerOptions = {
                host: this.configuration.host,
                port: this.configuration.port,
                ca: this.configuration.cafile
                    ? fs.readFileSync(this.configuration.cafile)
                    : undefined,
                cert: this.configuration.certfile
                    ? fs.readFileSync(this.configuration.certfile)
                    : undefined,
                key: this.configuration.keyfile
                    ? fs.readFileSync(this.configuration.keyfile)
                    : undefined,
            };
            this.docker = new Dockerode(options);
        } else {
            this.docker = new Dockerode({
                socketPath: this.configuration.socket,
            });
        }
    }

    async getClusterArchitecture(): Promise<string> {
        try {
            const nodes = await this.docker.listNodes();
            if (nodes && nodes.length > 0) {
                const arch = nodes[0]?.Description?.Platform?.Architecture;
                if (arch) {
                    return normalizeArchitecture(arch);
                }
            }
        } catch (e: any) {
            this.log.debug(`Unable to fetch Swarm nodes: ${e.message}`);
        }

        try {
            const info = await this.docker.info();
            if (info?.Architecture) {
                return normalizeArchitecture(info.Architecture);
            }
        } catch (e: any) {
            this.log.debug(`Unable to fetch Docker info: ${e.message}`);
        }

        return 'amd64';
    }

    async getContainers(): Promise<Container[]> {
        let services: any[];
        try {
            services = await this.docker.listServices();
        } catch (e: any) {
            if (
                e.message &&
                e.message.toLowerCase().includes('not a swarm manager')
            ) {
                this.log.warn(
                    `Docker node is not a Swarm manager (${e.message}). Skipping Swarm watcher cycle.`,
                );
                return [];
            }
            throw new Error(`Failed to list Swarm services: ${e.message}`, {
                cause: e,
            });
        }

        const architecture = await this.getClusterArchitecture();
        const currentContainers: Container[] = [];

        for (const service of services) {
            const serviceName = service.Spec?.Name;
            if (!serviceName) continue;

            const serviceLabels: Record<string, string> =
                service.Spec?.Labels || {};
            const containerLabels: Record<string, string> =
                service.Spec?.TaskTemplate?.ContainerSpec?.Labels || {};

            // Merged labels: container labels override service labels
            const mergedLabels = {
                ...serviceLabels,
                ...containerLabels,
            };

            const stack =
                mergedLabels[dockerStackNamespace] ||
                getLabelValue(mergedLabels, KEY_STACK) ||
                '';

            // Filter by stack if configured
            if (
                this.configuration.stacks &&
                this.configuration.stacks.length > 0 &&
                (!stack || !this.configuration.stacks.includes(stack))
            ) {
                this.log.debug(
                    `Service ${serviceName} skipped (stack '${stack}' not in configured stacks)`,
                );
                continue;
            }

            const watchVal = getLabelValue(mergedLabels, KEY_WATCH);
            if (
                !isServiceToWatch(watchVal, this.configuration.watchbydefault)
            ) {
                this.log.debug(`Service ${serviceName} is not to be watched`);
                continue;
            }

            // Determine image name, tag, and digest
            const fullImageSpec: string =
                service.Spec?.TaskTemplate?.ContainerSpec?.Image || '';
            if (!fullImageSpec) {
                this.log.warn(`Service ${serviceName} has no image specified`);
                continue;
            }

            // Digest can be pinned directly in the image spec
            const pinnedDigest = extractDigestFromImage(fullImageSpec);

            // User's original stack image (if deployed with docker stack deploy)
            const stackOriginalImage = serviceLabels[dockerStackImage];

            // Image string without @sha256:
            const imageWithoutDigest = fullImageSpec.split('@')[0];
            const imageToParse = stackOriginalImage || imageWithoutDigest;

            let parsedImage = parse(imageToParse);
            const tagName =
                parsedImage && parsedImage.tag ? parsedImage.tag : 'latest';

            if (!parsedImage) {
                parsedImage = {
                    domain: '',
                    path: imageToParse,
                    tag: tagName,
                };
            }

            const containerId = buildContainerId(
                this.name,
                serviceName,
                stack || undefined,
            );

            const {
                includeTags,
                excludeTags,
                transformTags,
                linkTemplate,
                changelogUrl,
                upstreamUrl,
                documentationUrl,
                displayName,
                displayIcon: rawDisplayIcon,
                triggerInclude,
                triggerExclude,
                delayLabels,
            } = extractCommonWudMetadata((key) =>
                getLabelValue(mergedLabels, key),
            );
            const source = getLabelValue(mergedLabels, wudVersionSource);
            if (source !== undefined) mergedLabels[wudVersionSource] = source;
            const displayIcon = rawDisplayIcon || 'mdi:docker';
            const {
                delay,
                delayPatch,
                delayMinor,
                delayMajor,
                delayFrom,
                delayStrategy,
            } = this.resolveContainerDelays(delayLabels, this.configuration);

            const parsedTag = parseSemver(
                transformTag(transformTags, tagName, serviceName),
            );
            const isSemver = parsedTag !== null && parsedTag !== undefined;

            const watchDigest = this.resolveWatchDigest({
                watchDigestLabel: getLabelValue(mergedLabels, KEY_WATCH_DIGEST),
                isSemver,
                registryUrl: parsedImage.domain || 'registry-1.docker.io',
                imageName: parsedImage.path,
            });

            // One-shot mode: never read from the store (not initialized)
            const containerInStore = isOneshot()
                ? undefined
                : storeContainer.getContainer(containerId);
            const imageChanged =
                containerInStore !== undefined &&
                (isServiceImageChanged(
                    containerInStore,
                    fullImageSpec,
                    tagName,
                ) ||
                    containerInStore.labels?.[wudVersionSource] !== source ||
                    (source !== undefined &&
                        containerInStore.image.architecture !== architecture));
            if (
                imageChanged &&
                this.log &&
                typeof this.log.info === 'function'
            ) {
                this.log.info(
                    `Container ${containerId} image changed, re-evaluating container`,
                );
            }
            if (
                containerInStore !== undefined &&
                containerInStore.error === undefined &&
                !imageChanged
            ) {
                const storeRegistryName =
                    containerInStore.image?.registry?.name;
                if (storeRegistryName && !hasRegistry(storeRegistryName)) {
                    if (this.log && typeof this.log.info === 'function') {
                        this.log.info(
                            `Container ${containerId} registry (${storeRegistryName}) is no longer registered, re-evaluating container`,
                        );
                    }
                } else {
                    const prevChangelogUrl = containerInStore.changelogUrl;
                    const prevUpstreamUrl = containerInStore.upstreamUrl;
                    const prevDocumentationUrl =
                        containerInStore.documentationUrl;
                    const prevLink = containerInStore.link;
                    let isUpdated = this.syncStoredContainerFields(
                        containerInStore,
                        {
                            watcher: this.name,
                            resolveRegistryAlias: true,
                            includeTags,
                            excludeTags,
                            transformTags,
                            linkTemplate,
                            displayName: displayName || serviceName,
                            displayIcon,
                            triggerInclude,
                            triggerExclude,
                            delay,
                            delayPatch,
                            delayMinor,
                            delayMajor,
                            delayFrom,
                            delayStrategy,
                            stack: stack || undefined,
                            isSemver,
                            watchDigest,
                            ...(source === undefined
                                ? {
                                      imageVersion: workloadVersion(
                                          source,
                                          mergedLabels,
                                      ),
                                  }
                                : {}),
                        },
                    );
                    if (
                        JSON.stringify(containerInStore.labels || {}) !==
                        JSON.stringify(mergedLabels || {})
                    ) {
                        containerInStore.labels = mergedLabels;
                        isUpdated = true;
                    }

                    containerInStore.changelogUrl = changelogUrl;
                    containerInStore.upstreamUrl = upstreamUrl;
                    containerInStore.documentationUrl = documentationUrl;
                    if (
                        !linkTemplate &&
                        prevLink !== undefined &&
                        (prevLink === prevDocumentationUrl ||
                            prevLink === prevUpstreamUrl ||
                            prevLink === prevChangelogUrl)
                    ) {
                        delete containerInStore.link;
                    }

                    resolveContainerMetadata(containerInStore);

                    if (
                        !linkTemplate &&
                        !containerInStore.link &&
                        containerInStore.changelogUrl
                    ) {
                        containerInStore.link = containerInStore.changelogUrl;
                    }

                    if (
                        containerInStore.changelogUrl !== prevChangelogUrl ||
                        containerInStore.upstreamUrl !== prevUpstreamUrl ||
                        containerInStore.documentationUrl !==
                            prevDocumentationUrl ||
                        containerInStore.link !== prevLink
                    ) {
                        isUpdated = true;
                    }

                    if (isUpdated) {
                        storeContainer.updateContainer(containerInStore);
                    }
                    currentContainers.push(containerInStore);
                    continue;
                }
            }

            const rawContainer: any = {
                id: containerId,
                name: serviceName,
                watcher: this.name,
                includeTags,
                excludeTags,
                transformTags,
                linkTemplate,
                changelogUrl,
                upstreamUrl,
                documentationUrl,
                displayName: displayName || serviceName,
                displayIcon,
                triggerInclude,
                triggerExclude,
                delay,
                delayPatch,
                delayMinor,
                delayMajor,
                delayFrom,
                delayStrategy,
                image: {
                    id: fullImageSpec,
                    name: parsedImage.path,
                    registry: {
                        url: parsedImage.domain || 'registry-1.docker.io',
                        name: 'unknown',
                    },
                    tag: {
                        value: tagName,
                        semver: isSemver,
                    },
                    digest: {
                        watch: watchDigest,
                        repo: pinnedDigest,
                        value: pinnedDigest,
                    },
                    architecture,
                    os: 'linux',
                    version: workloadVersion(source, mergedLabels),
                },
                labels: mergedLabels,
                stack: stack || undefined,
                snoozedVersion: containerInStore?.snoozedVersion,
                snoozedUntil: containerInStore?.snoozedUntil,
                result:
                    imageChanged &&
                    (source !== undefined ||
                        containerInStore.labels?.[wudVersionSource] !==
                            undefined)
                        ? { tag: tagName }
                        : (containerInStore?.result ?? { tag: tagName }),
                updateAvailable: false,
                updateKind: { kind: 'unknown' },
            };

            const normalized = this.normalizeContainer(rawContainer);
            const validated = validateContainer(normalized);
            currentContainers.push(validated);
        }

        // Prune removed services from container store (never in one-shot mode)
        if (!isOneshot()) {
            try {
                const storedContainers = storeContainer.getContainers({
                    watcher: this.name,
                });
                pruneOldContainers(
                    currentContainers,
                    storedContainers,
                    (stored) => {
                        this.log.info(
                            `Service ${stored.name} no longer exists in Swarm; pruning from store`,
                        );
                    },
                );
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                this.log.warn(
                    `Error when trying to prune old containers (${message})`,
                );
            }
        }

        return currentContainers;
    }

    protected getWatchDigestLabel(container: Container): string | undefined {
        return getLabelValue(container.labels, KEY_WATCH_DIGEST);
    }

    protected afterWatchReports(containers: Container[]): void {
        this.updatePrometheusGauge(containers);
    }
}

export default Swarm;
