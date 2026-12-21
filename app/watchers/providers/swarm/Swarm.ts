import fs from 'fs';
import Dockerode from 'dockerode';
import Joi from 'joi';
import JoiCronExpression from 'joi-cron-expression';
const joi = JoiCronExpression(Joi);
import cron from 'node-cron';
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
    dockerStackNamespace,
    dockerStackImage,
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
    getLabelValue,
} from './label';
import * as storeContainer from '../../../store/container';
import {
    validate as validateContainer,
    resolveContainerMetadata,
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

export interface SwarmWatcherConfiguration extends ComponentConfiguration {
    socket: string;
    host?: string;
    port: number;
    cafile?: string;
    certfile?: string;
    keyfile?: string;
    cron: string;
    jitter: number;
    watchbydefault: boolean;
    watchdigestdefault?: boolean;
    watchatstart: boolean;
    stacks: string[];
    delay?: string;
    delaypatch?: string;
    delayminor?: string;
    delaymajor?: string;
    delayfrom?: string;
}

const START_WATCHER_DELAY_MS = 1000;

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

function getRegistries() {
    return registry.getState().registry;
}

function getRegistry(registryName: string) {
    return resolveRegistry(registryName, getRegistries());
}

function hasRegistry(registryName?: string) {
    return isRegistryRegistered(registryName, getRegistries());
}

export class Swarm extends Watcher {
    public configuration: SwarmWatcherConfiguration =
        {} as SwarmWatcherConfiguration;
    docker!: Dockerode;
    watchCron: any;
    watchCronTimeout: any;

    getConfigurationSchema() {
        return joi
            .object({
                socket: this.joi.string().default('/var/run/docker.sock'),
                host: this.joi.string().hostname().allow('').optional(),
                port: this.joi.number().port().default(2375),
                cafile: this.joi.string().allow('').optional(),
                certfile: this.joi.string().allow('').optional(),
                keyfile: this.joi.string().allow('').optional(),
                cron: joi.string().cron().default('0 * * * *'),
                jitter: this.joi.number().integer().min(0).default(60000),
                watchbydefault: this.joi.boolean().default(true),
                watchdigestdefault: this.joi.boolean().optional(),
                watchatstart: this.joi.boolean().default(true),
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
                ...createDelayConfigurationSchema(this.joi),
            })
            .unknown(true);
    }

    async init() {
        this.initDockerClient();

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

    async deregisterComponent() {
        if (this.watchCron) {
            this.watchCron.stop();
            delete this.watchCron;
        }
        if (this.watchCronTimeout) {
            clearTimeout(this.watchCronTimeout);
        }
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

            const includeTags = getLabelValue(mergedLabels, KEY_TAG_INCLUDE);
            const source = getLabelValue(mergedLabels, wudVersionSource);
            if (source !== undefined) mergedLabels[wudVersionSource] = source;
            const excludeTags = getLabelValue(mergedLabels, KEY_TAG_EXCLUDE);
            const transformTags = getLabelValue(
                mergedLabels,
                KEY_TAG_TRANSFORM,
            );
            const linkTemplate = getLabelValue(mergedLabels, KEY_LINK_TEMPLATE);
            const changelogUrl = getLabelValue(
                mergedLabels,
                KEY_LINK_CHANGELOG,
            );
            const upstreamUrl = getLabelValue(mergedLabels, KEY_LINK_UPSTREAM);
            const documentationUrl = getLabelValue(mergedLabels, KEY_LINK_DOC);
            const displayName = getLabelValue(mergedLabels, KEY_DISPLAY_NAME);
            const displayIcon =
                getLabelValue(mergedLabels, KEY_DISPLAY_ICON) || 'mdi:docker';
            const triggerInclude = getLabelValue(
                mergedLabels,
                KEY_TRIGGER_INCLUDE,
            );
            const triggerExclude = getLabelValue(
                mergedLabels,
                KEY_TRIGGER_EXCLUDE,
            );
            const { delay, delayPatch, delayMinor, delayMajor, delayFrom } =
                this.resolveContainerDelays(
                    {
                        delay:
                            getLabelValue(mergedLabels, KEY_WATCH_DELAY) ||
                            getLabelValue(mergedLabels, KEY_TAG_DELAY),
                        delayPatch: getLabelValue(
                            mergedLabels,
                            KEY_WATCH_DELAY_PATCH,
                        ),
                        delayMinor: getLabelValue(
                            mergedLabels,
                            KEY_WATCH_DELAY_MINOR,
                        ),
                        delayMajor: getLabelValue(
                            mergedLabels,
                            KEY_WATCH_DELAY_MAJOR,
                        ),
                        delayFrom: getLabelValue(
                            mergedLabels,
                            KEY_WATCH_DELAY_FROM,
                        ),
                    },
                    this.configuration,
                );

            const parsedTag = parseSemver(
                transformTag(transformTags, tagName, serviceName),
            );
            const isSemver = parsedTag !== null && parsedTag !== undefined;

            const watchDigestLabel = getLabelValue(
                mergedLabels,
                KEY_WATCH_DIGEST,
            );
            let watchDigest = false;
            if (watchDigestLabel !== undefined && watchDigestLabel !== '') {
                watchDigest = watchDigestLabel.toLowerCase() === 'true';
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
                } else if (
                    this.configuration.watchdigestdefault !== undefined
                ) {
                    watchDigest = this.configuration.watchdigestdefault;
                }
            }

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
                            containerInStore.image?.registry?.name !==
                                resolvedRegistry.getId()
                        ) {
                            containerInStore.image.registry.name =
                                resolvedRegistry.getId();
                            isUpdated = true;
                        }
                    }
                    if (
                        JSON.stringify(containerInStore.labels || {}) !==
                        JSON.stringify(mergedLabels || {})
                    ) {
                        containerInStore.labels = mergedLabels;
                        isUpdated = true;
                    }
                    if (containerInStore.includeTags !== includeTags) {
                        containerInStore.includeTags = includeTags;
                        isUpdated = true;
                    }
                    if (containerInStore.excludeTags !== excludeTags) {
                        containerInStore.excludeTags = excludeTags;
                        isUpdated = true;
                    }
                    if (containerInStore.transformTags !== transformTags) {
                        containerInStore.transformTags = transformTags;
                        isUpdated = true;
                    }
                    if (containerInStore.linkTemplate !== linkTemplate) {
                        containerInStore.linkTemplate = linkTemplate;
                        isUpdated = true;
                    }
                    const prevChangelogUrl = containerInStore.changelogUrl;
                    const prevUpstreamUrl = containerInStore.upstreamUrl;
                    const prevDocumentationUrl =
                        containerInStore.documentationUrl;
                    const prevLink = containerInStore.link;
                    const resolvedDisplayName = displayName || serviceName;
                    if (containerInStore.displayName !== resolvedDisplayName) {
                        containerInStore.displayName = resolvedDisplayName;
                        isUpdated = true;
                    }
                    if (containerInStore.displayIcon !== displayIcon) {
                        containerInStore.displayIcon = displayIcon;
                        isUpdated = true;
                    }
                    if (containerInStore.triggerInclude !== triggerInclude) {
                        containerInStore.triggerInclude = triggerInclude;
                        isUpdated = true;
                    }
                    if (containerInStore.triggerExclude !== triggerExclude) {
                        containerInStore.triggerExclude = triggerExclude;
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
                    const resolvedStack = stack || undefined;
                    if (containerInStore.stack !== resolvedStack) {
                        containerInStore.stack = resolvedStack;
                        isUpdated = true;
                    }
                    if (
                        containerInStore.image?.tag &&
                        containerInStore.image.tag.semver !== isSemver
                    ) {
                        containerInStore.image.tag.semver = isSemver;
                        isUpdated = true;
                    }
                    const ociVersion = workloadVersion(source, mergedLabels);
                    if (
                        source === undefined &&
                        containerInStore.image &&
                        containerInStore.image.version !== ociVersion
                    ) {
                        containerInStore.image.version = ociVersion;
                        isUpdated = true;
                    }
                    if (
                        containerInStore.image?.digest &&
                        containerInStore.image.digest.watch !== watchDigest
                    ) {
                        containerInStore.image.digest.watch = watchDigest;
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
            const currentContainerIds = new Set(
                currentContainers.map((c) => c.id),
            );
            try {
                const storedContainers = storeContainer.getContainers({
                    watcher: this.name,
                });

                for (const stored of storedContainers) {
                    if (!currentContainerIds.has(stored.id)) {
                        this.log.info(
                            `Service ${stored.name} no longer exists in Swarm; pruning from store`,
                        );
                        storeContainer.deleteContainer(stored.id);
                    }
                }
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                this.log.warn(
                    `Error when trying to prune old containers (${message})`,
                );
            }
        }

        return currentContainers;
    }

    async findNewVersion(
        container: Container,
        logContainer: any = this.log.child({ container: fullName(container) }),
    ): Promise<any> {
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

        const watchDigestLabel = getLabelValue(
            container.labels,
            KEY_WATCH_DIGEST,
        );
        let watchDigest = false;
        if (watchDigestLabel !== undefined && watchDigestLabel !== '') {
            watchDigest = watchDigestLabel.toLowerCase() === 'true';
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
            logContainer.warn(
                `Image ${container.image.name} is not semver and digest watching is disabled. ` +
                    `Configure getwud.app/watch.digest=true on the service or set watchdigestdefault.`,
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

    async watch() {
        let containers: Container[] = [];
        event.emitWatcherStart(this);

        try {
            containers = await this.getContainers();
        } catch (e: any) {
            this.log.warn(`Error getting Swarm services: ${e.message}`);
        }

        try {
            const containerReports =
                await this.processWatchContainers(containers);
            event.emitContainerReports(containerReports);
            this.updatePrometheusGauge(containers);
            return containerReports;
        } catch (e: any) {
            this.log.warn(
                `Error when processing some Swarm containers (${e.message})`,
            );
            return [];
        } finally {
            event.emitWatcherStop(this);
        }
    }

    async watchFromCron() {
        if (!this.log || typeof this.log.info !== 'function') return [];
        this.log.info(`Cron started (${this.configuration.cron})`);
        const containerReports = await this.watch();
        const total = containerReports.length;
        const errors = containerReports.filter(
            (report) => report.container.error !== undefined,
        ).length;
        const updates = containerReports.filter(
            (report) => report.container.updateAvailable,
        ).length;
        this.log.info(
            `Cron finished (${total} containers watched, ${errors} errors, ${updates} available updates)`,
        );
        return containerReports;
    }

    private getTagCandidates(
        container: Container,
        tags: string[],
        logContainer: Logger,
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

    private updatePrometheusGauge(containers: Container[]) {
        const gauge = getWatchContainerGauge();
        if (gauge) {
            gauge.set({ type: this.type, name: this.name }, containers.length);
        }
    }
}

export default Swarm;
