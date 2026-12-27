import fs from 'fs/promises';
import path from 'path';
import yaml, { isMap, isScalar, Scalar } from 'yaml';
import Docker, {
    DockerConfiguration,
    PerformUpdateOptions,
} from '../docker/Docker';
import Trigger, { TriggerConfiguration } from '../Trigger';
import { getState } from '../../../registry';
import { fullName, Container } from '../../../model/container';
import Registry from '../../../registries/Registry';
import { HookManager } from '../../hooks/HookManager';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import {
    ProjectTransactionOptions,
    performProjectTransaction,
} from './rollback';
import { isSelfContainer } from '../docker/self';
import { waitForHealthy } from '../docker/health';
import { projectMutex } from './mutex';
import { InFlightOperation, startOperation } from '../docker/inFlight';
import { verifyContainerLabelsLive } from '../../../watchers/providers/docker/labelSanitizer';

interface ComposeImageUpdate {
    service?: string;
    current?: string;
    update: string;
}

interface ImageReplacement {
    start: number;
    end: number;
    text: string;
}

interface FileMetadata {
    mode: number;
    uid: number;
    gid: number;
}

/**
 * Locate the Scalar node corresponding to the target image in the YAML AST.
 */
function findImageNode(
    doc: yaml.Document,
    service?: string,
    current?: string,
    matchedNodes?: Set<Scalar>,
): Scalar | undefined {
    if (service) {
        const candidate = doc.getIn(['services', service, 'image'], true);
        if (isScalar(candidate) && !matchedNodes?.has(candidate)) {
            return candidate;
        }
        const v1Candidate = doc.getIn([service, 'image'], true);
        if (isScalar(v1Candidate) && !matchedNodes?.has(v1Candidate)) {
            return v1Candidate;
        }
    }

    if (current) {
        const services = doc.get('services', true);
        if (isMap(services)) {
            for (const item of services.items) {
                if (isMap(item.value)) {
                    const imgNode = item.value.get('image', true);
                    if (
                        isScalar(imgNode) &&
                        String(imgNode.value) === current &&
                        !matchedNodes?.has(imgNode)
                    ) {
                        return imgNode;
                    }
                }
            }
        }

        if (isMap(doc.contents)) {
            for (const item of doc.contents.items) {
                if (isMap(item.value)) {
                    const imgNode = item.value.get('image', true);
                    if (
                        isScalar(imgNode) &&
                        String(imgNode.value) === current &&
                        !matchedNodes?.has(imgNode)
                    ) {
                        return imgNode;
                    }
                }
            }
            const rootImgNode = doc.get('image', true);
            if (
                isScalar(rootImgNode) &&
                String(rootImgNode.value) === current &&
                !matchedNodes?.has(rootImgNode)
            ) {
                return rootImgNode;
            }
        }
    }

    return undefined;
}

/**
 * Format image replacement text, preserving double or single quote style of the original token.
 */
function formatImageReplacement(
    node: Scalar,
    rawSlice: string,
    newImage: string,
): string {
    const isDoubleQuoted =
        node.type === 'QUOTE_DOUBLE' ||
        (rawSlice.startsWith('"') && rawSlice.endsWith('"'));
    const isSingleQuoted =
        node.type === 'QUOTE_SINGLE' ||
        (rawSlice.startsWith("'") && rawSlice.endsWith("'"));

    const alreadyQuoted =
        (newImage.startsWith('"') && newImage.endsWith('"')) ||
        (newImage.startsWith("'") && newImage.endsWith("'"));

    if (alreadyQuoted) {
        return newImage;
    }
    if (isDoubleQuoted) {
        return `"${newImage}"`;
    }
    if (isSingleQuoted) {
        return `'${newImage}'`;
    }
    return newImage;
}

/**
 * Return true if the image reference (without digest) includes an explicit tag.
 */
function hasExplicitTag(imageRef: string): boolean {
    const lastSlash = imageRef.lastIndexOf('/');
    const lastPart =
        lastSlash !== -1 ? imageRef.substring(lastSlash + 1) : imageRef;
    return lastPart.includes(':');
}

/**
 * Match a compose service image against a container image, supporting:
 * - standard images (repo:tag)
 * - digest-pinned images with tag (repo:tag@sha256:...)
 * - digest-pinned images without tag (repo@sha256:...)
 * - implied latest tags (repo)
 */
function isMatchingServiceImage(
    serviceImage: string,
    container: Container,
    registry?: Registry,
): boolean {
    if (!serviceImage || typeof serviceImage !== 'string') {
        return false;
    }

    const currentImage = registry?.getImageFullName
        ? registry.getImageFullName(
              container.image,
              container.image?.tag?.value,
          )
        : undefined;

    if (currentImage && serviceImage.includes(currentImage)) {
        return true;
    }

    // Handle digest-pinned image: e.g. "repo:tag@sha256:..." or "repo@sha256:..."
    const atIndex = serviceImage.indexOf('@');
    if (atIndex === -1) {
        return Boolean(
            currentImage &&
            !hasExplicitTag(serviceImage) &&
            `${serviceImage}:latest`.includes(currentImage),
        );
    }

    const imageWithoutDigest = serviceImage.substring(0, atIndex);
    const digest = serviceImage.substring(atIndex + 1);

    if (
        currentImage &&
        imageWithoutDigest &&
        imageWithoutDigest.includes(currentImage)
    ) {
        return true;
    }

    if (
        currentImage &&
        !hasExplicitTag(imageWithoutDigest) &&
        `${imageWithoutDigest}:latest`.includes(currentImage)
    ) {
        return true;
    }

    // Check matching by repository name and/or digest
    const repoFullName = registry?.getImageFullName
        ? registry.getImageFullName(container.image, '').replace(/:$/, '')
        : container.image?.name;

    if (repoFullName && imageWithoutDigest.includes(repoFullName)) {
        if (
            digest &&
            (digest === container.image?.digest?.repo ||
                digest === container.image?.digest?.value)
        ) {
            return true;
        }
        if (!hasExplicitTag(imageWithoutDigest)) {
            return true;
        }
    }

    return false;
}

/**
 * Find the compose service key corresponding to a container.
 * Priority:
 * 1. Docker compose service label ('com.docker.compose.service')
 * 2. Service definition container_name matching container name
 * 3. Service definition key matching container name
 * 4. Fallback to any service whose image matches the container image (only if no label specified)
 *
 * @param compose
 * @param container
 * @param processedServices - Optional Set to skip already-processed services
 * @returns {string|undefined}
 */
function findServiceKeyForContainer(
    compose,
    container,
    processedServices = undefined,
) {
    if (!compose || !compose.services || typeof compose.services !== 'object') {
        return undefined;
    }

    const registry = getState().registry[container.image?.registry?.name];
    if (!registry) {
        return undefined;
    }

    const serviceKeys = Object.keys(compose.services);
    const containerName = container.name
        ? container.name.replace(/^\//, '')
        : '';

    // 1. Check com.docker.compose.service label
    const labelService =
        container.labels && container.labels['com.docker.compose.service'];
    if (labelService) {
        if (compose.services[labelService]) {
            const service = compose.services[labelService];
            if (
                Boolean(service.image) &&
                isMatchingServiceImage(service.image, container, registry)
            ) {
                if (
                    !processedServices ||
                    !processedServices.has(labelService)
                ) {
                    return labelService;
                }
            }
        }
        return undefined;
    }

    // 2. Check service.container_name matching container name
    if (containerName) {
        for (const key of serviceKeys) {
            const service = compose.services[key];
            const serviceContainerName = service?.container_name
                ? service.container_name.replace(/^\//, '')
                : '';
            if (
                serviceContainerName &&
                serviceContainerName === containerName
            ) {
                if (
                    Boolean(service.image) &&
                    isMatchingServiceImage(service.image, container, registry)
                ) {
                    if (!processedServices || !processedServices.has(key)) {
                        return key;
                    }
                    return undefined;
                }
            }
        }
    }

    // 3. Check service key matching container name
    if (containerName) {
        for (const key of serviceKeys) {
            if (key === containerName) {
                const service = compose.services[key];
                if (
                    Boolean(service.image) &&
                    isMatchingServiceImage(service.image, container, registry)
                ) {
                    if (!processedServices || !processedServices.has(key)) {
                        return key;
                    }
                    return undefined;
                }
            }
        }
    }

    // 4. Fallback only if container has no compose service label
    if (!labelService) {
        for (const key of serviceKeys) {
            const service = compose.services[key];
            if (
                Boolean(service.image) &&
                isMatchingServiceImage(service.image, container, registry)
            ) {
                if (!processedServices || !processedServices.has(key)) {
                    return key;
                }
            }
        }
    }

    return undefined;
}

/**
 * Return true if the container belongs to the compose file.
 * @param compose
 * @param container
 * @returns true/false
 */
function doesContainerBelongToCompose(compose, container) {
    return Boolean(findServiceKeyForContainer(compose, container));
}

const ROLLBACK_ARCHIVE_REGEX = /-wud-old-\d+$/;

/**
 * Target of a compose `network_mode: service:<name>` or `container:<name>`.
 */
export interface NetworkModeTarget {
    kind: 'service' | 'container';
    target: string;
}

/**
 * Parse a compose service's `network_mode` when it references another
 * service (`service:<name>`) or container (`container:<name>`).
 */
function getNetworkModeTarget(service: unknown): NetworkModeTarget | undefined {
    if (!service || typeof service !== 'object') {
        return undefined;
    }
    const raw = (service as { network_mode?: unknown }).network_mode;
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('service:')) {
        const target = trimmed.slice('service:'.length).trim();
        return target ? { kind: 'service', target } : undefined;
    }
    if (trimmed.startsWith('container:')) {
        const target = trimmed.slice('container:'.length).trim();
        return target ? { kind: 'container', target } : undefined;
    }
    return undefined;
}

/**
 * Resolve a `NetworkModeTarget` to a service key in `compose.services`, if it
 * refers to a service defined in the same compose object.
 */
function resolveNetworkTargetServiceKey(
    compose: unknown,
    nmTarget: NetworkModeTarget | undefined,
): string | undefined {
    if (
        !nmTarget ||
        !compose ||
        typeof compose !== 'object' ||
        !(compose as { services?: unknown }).services ||
        typeof (compose as { services?: unknown }).services !== 'object'
    ) {
        return undefined;
    }
    const services = (compose as { services: Record<string, unknown> })
        .services;
    if (nmTarget.kind === 'service') {
        return Object.prototype.hasOwnProperty.call(services, nmTarget.target)
            ? nmTarget.target
            : undefined;
    }
    for (const [serviceKey, serviceDef] of Object.entries(services)) {
        const cname =
            serviceDef &&
            typeof serviceDef === 'object' &&
            typeof (serviceDef as { container_name?: unknown })
                .container_name === 'string'
                ? (serviceDef as { container_name: string }).container_name
                      .replace(/^\//, '')
                      .trim()
                : undefined;
        if (cname && cname === nmTarget.target) {
            return serviceKey;
        }
    }
    return Object.prototype.hasOwnProperty.call(services, nmTarget.target)
        ? nmTarget.target
        : undefined;
}

/**
 * Find all compose services that transitively depend on any service in
 * `updatedServiceKeys` via `network_mode: service:<name>` or
 * `network_mode: container:<name>`. Cycle-safe BFS; excludes services
 * already present in `updatedServiceKeys`.
 */
function findNetworkDependentServices(
    compose: unknown,
    updatedServiceKeys: Iterable<string>,
): Set<string> {
    const dependents = new Set<string>();
    if (
        !compose ||
        typeof compose !== 'object' ||
        !(compose as { services?: unknown }).services ||
        typeof (compose as { services?: unknown }).services !== 'object'
    ) {
        return dependents;
    }
    const services = (compose as { services: Record<string, unknown> })
        .services;

    const dependentsByProvider = new Map<string, Set<string>>();
    for (const [serviceKey, serviceDef] of Object.entries(services)) {
        const providerKey = resolveNetworkTargetServiceKey(
            compose,
            getNetworkModeTarget(serviceDef),
        );
        if (providerKey && providerKey !== serviceKey) {
            if (!dependentsByProvider.has(providerKey)) {
                dependentsByProvider.set(providerKey, new Set());
            }
            dependentsByProvider.get(providerKey)!.add(serviceKey);
        }
    }

    const visited = new Set<string>(updatedServiceKeys);
    const queue = [...visited];
    while (queue.length > 0) {
        const current = queue.shift()!;
        const children = dependentsByProvider.get(current);
        if (!children) {
            continue;
        }
        for (const child of children) {
            if (!visited.has(child)) {
                visited.add(child);
                dependents.add(child);
                queue.push(child);
            }
        }
    }
    return dependents;
}

/**
 * One `depends_on` entry of a compose service.
 */
interface ServiceDependency {
    name: string;
    condition?: string;
}

/**
 * Read the `depends_on` entries of a compose service (short list syntax or
 * long map syntax with `{ condition }`).
 */
function getServiceDependencies(service: unknown): ServiceDependency[] {
    if (!service || typeof service !== 'object') {
        return [];
    }
    const dependsOn = (service as { depends_on?: unknown }).depends_on;
    if (Array.isArray(dependsOn)) {
        return dependsOn
            .filter((dep): dep is string => typeof dep === 'string')
            .map((name) => ({ name }));
    }
    if (dependsOn && typeof dependsOn === 'object') {
        return Object.entries(dependsOn as Record<string, unknown>).map(
            ([name, spec]) => ({
                name,
                condition:
                    spec && typeof spec === 'object'
                        ? (spec as { condition?: string }).condition
                        : undefined,
            }),
        );
    }
    return [];
}

/**
 * How the containers of a compose file must be recreated.
 */
export interface RecreationPlan {
    /** Recreation waves: dependencies first, dependents last (WUD itself excluded). */
    waves: Container[][];
    /**
     * The container(s) WUD runs in: recreated as a final post-commit step,
     * after the waves, their post hooks and success events, never inside the
     * rollback transaction (the self-update helper replaces WUD asynchronously).
     */
    selfContainers: Container[];
    /** Services involved in a `depends_on` cycle (recreated together, last). */
    cyclicServices: string[];
    /** Services a later wave waits on with `condition: service_healthy`. */
    healthyDependencies: Set<string>;
}

/**
 * Plan the recreation of the containers of a compose file honoring
 * `depends_on`: the dependency graph is built over all the services of the
 * file (so a dependency through a service that is not updated still orders
 * the updated ones), then the containers to update are projected onto the
 * topological levels. Services of the same wave have no dependency relation
 * and can be recreated in parallel.
 *
 * A dependency cycle is reported and its services are recreated together in
 * the last regular wave. The container WUD itself runs in, when present, is
 * kept out of the waves (`selfContainers`) so WUD does not stop itself before
 * the rest of the stack is committed.
 */
function orderContainersByDependencies(
    compose,
    containers: Container[],
    isSelf: (container: Container) => boolean = () => false,
    serviceOfContainer?: Map<Container, string>,
): RecreationPlan {
    const services: Record<string, unknown> =
        compose && compose.services && typeof compose.services === 'object'
            ? compose.services
            : {};

    // Topological levels over the whole file (Kahn).
    const pendingDeps = new Map<string, Set<string>>();
    Object.keys(services).forEach((serviceKey) => {
        const deps = getServiceDependencies(services[serviceKey])
            .map((dep) => dep.name)
            .filter((dep) => dep !== serviceKey && dep in services);
        const nmProviderKey = resolveNetworkTargetServiceKey(
            compose,
            getNetworkModeTarget(services[serviceKey]),
        );
        if (
            nmProviderKey &&
            nmProviderKey !== serviceKey &&
            nmProviderKey in services
        ) {
            deps.push(nmProviderKey);
        }
        pendingDeps.set(serviceKey, new Set(deps));
    });
    const levelOfService = new Map<string, number>();
    const cyclicServices: string[] = [];
    let level = 0;
    while (pendingDeps.size > 0) {
        let ready = [...pendingDeps.entries()]
            .filter(([, deps]) => deps.size === 0)
            .map(([serviceKey]) => serviceKey);
        if (ready.length === 0) {
            // Cycle: whatever is left is recreated together.
            ready = [...pendingDeps.keys()];
            cyclicServices.push(...ready);
        }
        ready.forEach((serviceKey) => {
            levelOfService.set(serviceKey, level);
            pendingDeps.delete(serviceKey);
        });
        pendingDeps.forEach((deps) =>
            ready.forEach((serviceKey) => deps.delete(serviceKey)),
        );
        level += 1;
    }

    // Project the containers to update onto the levels.
    const updatedServices = new Set<string>();
    const selfContainers: Container[] = [];
    const containersByLevel = new Map<number, Container[]>();
    containers.forEach((container) => {
        const serviceKey =
            serviceOfContainer?.get(container) ??
            findServiceKeyForContainer(compose, container);
        if (serviceKey) {
            // Counted even for WUD itself: its `service_healthy` dependencies
            // must be awaited before it is recreated.
            updatedServices.add(serviceKey);
        }
        if (isSelf(container)) {
            selfContainers.push(container);
            return;
        }
        // Unknown services cannot be ordered: recreate them first.
        const containerLevel = serviceKey
            ? (levelOfService.get(serviceKey) ?? 0)
            : 0;
        if (!containersByLevel.has(containerLevel)) {
            containersByLevel.set(containerLevel, []);
        }
        containersByLevel.get(containerLevel).push(container);
    });
    const waves = [...containersByLevel.keys()]
        .sort((a, b) => a - b)
        .map((containerLevel) => containersByLevel.get(containerLevel));

    // Updated services that an updated dependent waits on for health.
    const healthyDependencies = new Set<string>();
    updatedServices.forEach((serviceKey) => {
        getServiceDependencies(services[serviceKey])
            .filter(
                (dep) =>
                    dep.condition === 'service_healthy' &&
                    dep.name !== serviceKey &&
                    updatedServices.has(dep.name),
            )
            .forEach((dep) => healthyDependencies.add(dep.name));
    });

    return {
        waves,
        selfContainers,
        cyclicServices: cyclicServices.filter((serviceKey) =>
            updatedServices.has(serviceKey),
        ),
        healthyDependencies,
    };
}

export interface DockercomposeConfiguration extends DockerConfiguration {
    file?: string;
    pathmapping?: {
        host: string;
        container: string;
    };
    backup?: boolean;
    composeFileLabel?: string;
    strict_digest?: boolean;
    recreate?: boolean;
}

/**
 * Update a Docker compose stack with an updated one.
 */
class Dockercompose extends Docker {
    private readonly composeBatches = new WeakMap<
        Container[],
        {
            operation: InFlightOperation;
            selfUpdates: Array<() => Promise<void>>;
        }
    >();
    private readonly enclosingOperations = new WeakMap<
        Container,
        InFlightOperation
    >();

    protected getEnclosingOperation(
        container: Container,
    ): InFlightOperation | undefined {
        return this.enclosingOperations.get(container);
    }

    declare public configuration: DockercomposeConfiguration;
    private readonly verifiedContainerProvenance = new WeakMap<
        Container,
        boolean
    >();

    constructor() {
        super();
        this.type = 'dockercompose';
    }

    /**
     * Live-verify container labels against the immutable image before using
     * compose file labels, strict_digest, rollback config, or hooks.
     */
    private async verifyContainerLabels(container: Container): Promise<{
        container: Container;
        provenanceVerified: boolean;
    }> {
        const watcher = this.getWatcher(container);
        const extraProtectedKeys = this.configuration.composeFileLabel
            ? [this.configuration.composeFileLabel]
            : undefined;
        const verified = await verifyContainerLabelsLive(
            watcher?.dockerApi,
            container,
            {
                extraProtectedKeys,
                log: this.log,
            },
        );
        this.verifiedContainerProvenance.set(
            verified.container,
            verified.provenanceVerified,
        );
        return {
            container: verified.container,
            provenanceVerified: verified.provenanceVerified,
        };
    }
    /**
     * Get the Trigger configuration schema.
     * @returns {*}
     */
    getConfigurationSchema() {
        const schemaDocker = super.getConfigurationSchema();
        return schemaDocker.append({
            // Make file optional since we now support per-container compose files
            file: this.joi.string().optional(),
            pathmapping: this.joi
                .object()
                .keys({
                    host: this.joi.string().required(),
                    container: this.joi.string().required(),
                })
                .optional(),
            backup: this.joi.boolean().default(false),
            // Add configuration for the label name to look for
            composeFileLabel: this.joi.string().default('wud.compose.file'),
            strict_digest: this.joi.boolean().default(false),
            // When false, only the compose file is rewritten; services are
            // left for the operator to recreate (`docker compose up -d`).
            recreate: this.joi.boolean().default(true),
        });
    }

    validateConfiguration(
        configuration: TriggerConfiguration,
    ): DockercomposeConfiguration {
        const conf = { ...configuration } as Record<string, unknown>;
        const strictObj = conf.strict as Record<string, unknown> | undefined;
        if (strictObj && strictObj.digest !== undefined) {
            conf.strict_digest = strictObj.digest;
            delete conf.strict;
        } else if (conf.strictdigest !== undefined) {
            conf.strict_digest = conf.strictdigest;
            delete conf.strictdigest;
        }
        return super.validateConfiguration(
            conf as TriggerConfiguration,
        ) as DockercomposeConfiguration;
    }

    /**
     * Return true if strict digest mode is enabled for this container.
     * When enabled, updates to digest-pinned services will fail if no replacement digest is available.
     */
    isStrictDigestEnabled(container?: Container): boolean {
        const defaultStrict = Boolean(this.configuration.strict_digest);
        if (!container) {
            return defaultStrict;
        }
        const labels = container.labels as Record<string, unknown> | undefined;
        if (!labels) {
            return defaultStrict;
        }

        const suffixes = ['strict_digest', 'strict-digest', 'strictdigest'];

        for (const suffix of suffixes) {
            if (this.type && this.name) {
                const instanceVal = Trigger.parseBooleanLabel(
                    Trigger.findLabelValue(
                        labels,
                        `trigger.${this.type}.${this.name}.${suffix}`,
                    ),
                );
                if (instanceVal !== undefined) {
                    return instanceVal;
                }
            }

            if (this.type) {
                const typeVal = Trigger.parseBooleanLabel(
                    Trigger.findLabelValue(
                        labels,
                        `trigger.${this.type}.${suffix}`,
                    ),
                );
                if (typeVal !== undefined) {
                    return typeVal;
                }
            }

            const genericVal = Trigger.parseBooleanLabel(
                Trigger.findLabelValue(labels, `trigger.${suffix}`),
            );
            if (genericVal !== undefined) {
                return genericVal;
            }
        }

        return defaultStrict;
    }

    async initTrigger() {
        // Force mode=batch to avoid docker-compose concurrent operations
        this.configuration.mode = 'batch';

        // Check default docker-compose file exists if specified and not templated
        if (
            this.configuration.file &&
            !this.configuration.file.includes('${')
        ) {
            const filePathToCheck = this.mapPath(this.configuration.file);
            try {
                await fs.access(filePathToCheck);
            } catch (e) {
                this.log.error(
                    `The default file ${filePathToCheck} does not exist`,
                );
                throw e;
            }
        }
    }

    /**
     * Map host path to container path if pathmapping is configured.
     * Handles Windows backslashes and case-insensitive Windows drive letters.
     * @param filePath
     * @returns {string}
     */
    mapPath(filePath: string): string {
        if (!this.configuration.pathmapping || !filePath) {
            return filePath;
        }
        const { host, container } = this.configuration.pathmapping;

        const normalizedFilePath = filePath.replace(/\\/g, '/');
        const normalizedHost = host.replace(/\\/g, '/');
        const normalizedContainer = container.replace(/\\/g, '/');

        // Check if both paths start with a Windows drive letter (e.g. C: or D:)
        const isWindowsPath = /^[a-zA-Z]:(\/|$)/.test(normalizedFilePath);
        const isWindowsHost = /^[a-zA-Z]:(\/|$)/.test(normalizedHost);

        let cleanHost = normalizedHost.replace(/\/+$/, '');
        if (cleanHost === '' && normalizedHost.startsWith('/')) {
            cleanHost = '/';
        }

        let match = false;
        let matchLength = cleanHost.length;

        if (isWindowsPath && isWindowsHost) {
            // Compare Windows drive letter and path case-insensitively
            const driveMatch =
                normalizedFilePath[0].toLowerCase() ===
                cleanHost[0].toLowerCase();
            if (driveMatch) {
                const restFilePath = normalizedFilePath.substring(2);
                const restHost = cleanHost.substring(2);

                if (restFilePath.toLowerCase() === restHost.toLowerCase()) {
                    match = true;
                } else if (
                    restFilePath
                        .toLowerCase()
                        .startsWith(restHost.toLowerCase() + '/')
                ) {
                    match = true;
                } else if (restHost === '' && restFilePath.startsWith('/')) {
                    match = true;
                }
            }
        } else {
            if (normalizedFilePath === cleanHost) {
                match = true;
            } else if (cleanHost === '/') {
                if (normalizedFilePath.startsWith('/')) {
                    match = true;
                    matchLength = 1;
                }
            } else if (normalizedFilePath.startsWith(cleanHost + '/')) {
                match = true;
            }
        }

        if (match) {
            const relativePath = normalizedFilePath
                .substring(matchLength)
                .replace(/^\/+/, '');
            return path.posix.join(normalizedContainer, relativePath);
        }

        return filePath;
    }

    /**
     * Get the compose file path for a specific container.
     * Priority:
     * 1. Container label override (e.g. wud.compose.file)
     * 2. Configured template file (this.configuration.file)
     * 3. Auto-detection (com.docker.compose.project.config_files or com.docker.compose.project.working_dir)
     * 4. Path mapping translation if configured
     * @param container
     * @returns {string|null}
     */
    getComposeFileForContainer(container) {
        // 1. Check if container has a custom wud compose file label
        const composeFileLabel = this.configuration.composeFileLabel;
        if (container.labels && container.labels[composeFileLabel]) {
            const labelValue = container.labels[composeFileLabel];
            // Convert relative paths to absolute paths
            const isAbsolute =
                path.isAbsolute(labelValue) ||
                path.win32.isAbsolute(labelValue);
            const resolvedPath = isAbsolute
                ? labelValue
                : path.resolve(labelValue);
            return this.mapPath(resolvedPath);
        }

        // 2. Configured template file
        if (this.configuration.file) {
            let filePath = this.configuration.file;
            if (filePath.includes('${')) {
                try {
                    filePath = this.renderTemplate(filePath, container);
                } catch (e) {
                    this.log.warn(
                        `Error rendering compose file template '${this.configuration.file}' for container ${container.name || 'unknown'}: ${e.message}`,
                    );
                    return null;
                }
            }
            return this.mapPath(filePath);
        }

        // 3. Fall back to Docker Compose's automatically generated labels
        if (
            container.labels &&
            container.labels['com.docker.compose.project.config_files']
        ) {
            const configFiles =
                container.labels['com.docker.compose.project.config_files'];
            const firstFile = configFiles.split(',')[0].trim();
            if (firstFile) {
                return this.mapPath(firstFile);
            }
        }

        if (
            container.labels &&
            container.labels['com.docker.compose.project.working_dir']
        ) {
            const workingDir =
                container.labels[
                    'com.docker.compose.project.working_dir'
                ].trim();
            if (workingDir) {
                const normalizedWorkingDir = workingDir
                    .replace(/\\/g, '/')
                    .replace(/\/+$/, '');
                const composePath = `${normalizedWorkingDir}/docker-compose.yml`;
                return this.mapPath(composePath);
            }
        }

        return null;
    }

    /**
     * Follow the compose `include:` directive to the file that defines the
     * container's service. The auto-detected file (first entry of
     * com.docker.compose.project.config_files) can be a root file that only
     * includes others, and it's the included file whose image tag must change.
     * @param composeFile the compose file found for the container
     * @param container the container
     * @param visited normalized file paths already checked, to stop include cycles
     * @param parseCache optional per-batch cache of parsed compose objects
     * @returns {Promise<string|null>} the file defining the service, or null
     */
    async resolveComposeFileWithIncludes(
        composeFile: string,
        container: Container,
        visited: Set<string> = new Set(),
        parseCache: Map<string, Record<string, unknown> | null> = new Map(),
    ): Promise<string | null> {
        const normalizedFile = path.resolve(composeFile);
        if (visited.has(normalizedFile)) {
            return null;
        }
        visited.add(normalizedFile);

        let compose: Record<string, unknown> | null;
        if (parseCache.has(normalizedFile)) {
            compose = parseCache.get(normalizedFile) ?? null;
        } else {
            try {
                const parsed: unknown =
                    await this.getComposeFileAsObject(composeFile);
                compose =
                    parsed && typeof parsed === 'object'
                        ? (parsed as Record<string, unknown>)
                        : null;
            } catch {
                compose = null;
            }
            parseCache.set(normalizedFile, compose);
        }
        if (!compose) {
            return null;
        }
        if (doesContainerBelongToCompose(compose, container)) {
            return composeFile;
        }
        const rawIncludes = compose.include;
        if (!Array.isArray(rawIncludes)) {
            return null;
        }

        // An entry is a path, or an object whose `path` is a path or a list of them.
        const includePaths: unknown[] = rawIncludes.flatMap(
            (entry: unknown) => {
                if (typeof entry === 'string') return [entry];
                if (entry && typeof entry === 'object' && 'path' in entry) {
                    const entryPath = (entry as { path?: unknown }).path;
                    if (typeof entryPath === 'string') return [entryPath];
                    if (Array.isArray(entryPath)) return entryPath;
                }
                return [];
            },
        );
        for (const includePath of includePaths) {
            // Skip non-strings, empty/whitespace paths (which resolve to a directory),
            // and remote includes (oci://, git URLs) that can't be rewritten in place.
            if (
                typeof includePath !== 'string' ||
                !includePath.trim() ||
                includePath.includes('://')
            ) {
                continue;
            }
            // Relative paths are relative to the including file, which is already mapped.
            const isAbsoluteInclude =
                path.isAbsolute(includePath) ||
                path.win32.isAbsolute(includePath);
            const includedFile = isAbsoluteInclude
                ? this.mapPath(includePath)
                : path.resolve(path.dirname(composeFile), includePath);
            try {
                await fs.access(includedFile);
            } catch {
                continue;
            }
            const found = await this.resolveComposeFileWithIncludes(
                includedFile,
                container,
                visited,
                parseCache,
            );
            if (found) {
                return found;
            }
        }
        return null;
    }

    /**
     * Update the container.
     * @param container the container
     * @returns {Promise<void>}
     */
    async trigger(container) {
        if (!container.updateAvailable) {
            this.log.info(
                `No update available for container ${fullName(container)} => skip trigger`,
            );
            return;
        }
        this.assertNotUpstreamTracked(container);
        return this.triggerBatch([container]);
    }

    /**
     * Update the docker-compose stack.
     * @param containers the containers
     * @returns {Promise<void>}
     */
    async triggerBatch(containers) {
        const operation = startOperation();
        try {
            await this.updateComposeStacks(containers, operation);
        } finally {
            operation.done();
        }
    }

    private async updateComposeStacks(
        containers: Container[],
        operation: InFlightOperation,
    ) {
        const containersToUpdate = containers
            .filter((c) => c.updateAvailable)
            .filter((c) => {
                const reason = this.getUpstreamRefusalReason(c);
                if (reason) {
                    this.log.warn(`${reason} => skip`);
                    return false;
                }
                return true;
            });
        if (containersToUpdate.length === 0) {
            this.log.info(
                'No containers with updates available => skip trigger',
            );
            return;
        }

        // Group containers by their compose file
        const containersByComposeFile = new Map();
        const composeParseCache = new Map<
            string,
            Record<string, unknown> | null
        >();

        for (const container of containersToUpdate) {
            // Filter on containers running on local host
            const watcher = this.getWatcher(container);
            if (!watcher || !watcher.dockerApi) {
                this.log.warn(
                    `Cannot update container ${container.name} because watcher ${container.watcher} not found`,
                );
                continue;
            }

            const modem = watcher.dockerApi.modem as {
                socketPath?: string;
            };
            if (modem?.socketPath === '') {
                this.log.warn(
                    `Cannot update container ${container.name} because not running on local host`,
                );
                continue;
            }

            const { container: verifiedContainer } =
                await this.verifyContainerLabels(container);

            let composeFile =
                this.getComposeFileForContainer(verifiedContainer);
            if (!composeFile) {
                this.log.warn(
                    `No compose file found for container ${verifiedContainer.name} (no label '${this.configuration.composeFileLabel}' and no default file configured)`,
                );
                continue;
            }

            // Check if compose file exists
            try {
                await fs.access(composeFile);
            } catch (e: any) {
                this.log.warn(
                    `Compose file ${composeFile} for container ${verifiedContainer.name} does not exist (${e.message})`,
                );
                continue;
            }

            const serviceFile = await this.resolveComposeFileWithIncludes(
                composeFile,
                verifiedContainer,
                new Set(),
                composeParseCache,
            );
            if (serviceFile && serviceFile !== composeFile) {
                this.log.debug(
                    `Container ${verifiedContainer.name} is defined in ${serviceFile}, included from ${composeFile}`,
                );
                composeFile = serviceFile;
            }

            if (!containersByComposeFile.has(composeFile)) {
                containersByComposeFile.set(composeFile, []);
            }
            containersByComposeFile.get(composeFile).push(verifiedContainer);
        }

        // Process each compose file group
        const selfUpdates: Array<() => Promise<void>> = [];
        try {
            for (const [
                composeFile,
                containersInFile,
            ] of containersByComposeFile) {
                for (const container of containersInFile) {
                    this.enclosingOperations.set(container, operation);
                }
                this.composeBatches.set(containersInFile, {
                    operation,
                    selfUpdates,
                });
                await this.processComposeFile(composeFile, containersInFile);
            }
        } finally {
            for (const selfUpdate of selfUpdates) {
                await selfUpdate();
            }
        }
    }

    /**
     * Process a specific compose file with its associated containers.
     * @param composeFile
     * @param containers
     * @returns {Promise<void>}
     */
    async processComposeFile(composeFile, containers) {
        const batch = this.composeBatches.get(containers);
        let selfUpdate: (() => Promise<void>) | undefined;
        await projectMutex.withLock(composeFile, async () => {
            this.log.info(`Processing compose file: ${composeFile}`);

            // Ensure every container's labels are live-verified even when
            // processComposeFile is invoked directly instead of via triggerBatch.
            const verifiedContainers: Container[] = await Promise.all(
                containers.map(async (container: Container) => {
                    if (this.verifiedContainerProvenance.has(container)) {
                        return container;
                    }
                    const { container: verified } =
                        await this.verifyContainerLabels(container);
                    return verified;
                }),
            );

            const compose = await this.getComposeFileAsObject(composeFile);

            // Filter containers that belong to this compose file
            const containersFiltered = verifiedContainers.filter((container) =>
                doesContainerBelongToCompose(compose, container),
            );

            if (containersFiltered.length === 0) {
                this.log.warn(
                    `No containers found in compose file ${composeFile}`,
                );
                return;
            }

            // Track which services have already been mapped to avoid duplicates
            // (multiple containers can share the same image/service)
            const processedServices = new Set();

            let currentVersionToUpdateVersionArray: {
                current: string;
                update: string;
                service?: string;
            }[];
            let containersToUpdate: Container[] = [];
            let selfContainerId: string | undefined;

            const hookContextFor = (container: Container) => {
                const watcher = this.getWatcher(container);
                return this.buildHookContext(
                    watcher?.dockerApi,
                    this.log,
                    this.verifiedContainerProvenance.get(container) === true,
                    selfContainerId,
                );
            };

            const reportFailure = async (e: any) => {
                this.log.error(`Compose update failed: ${e.message}`);
                if (this.configuration.recreate === false) {
                    // File-only mode: no hooks, no update events
                    return;
                }
                const failedContainers =
                    containersToUpdate && containersToUpdate.length > 0
                        ? containersToUpdate
                        : containersFiltered;
                for (const container of failedContainers) {
                    container.error = e.message;
                    try {
                        await HookManager.runFailureHooks(
                            container,
                            this.configuration.hooks,
                            hookContextFor(container),
                        );
                    } catch (hookErr: any) {
                        this.log.error(
                            `Failure hooks failed for ${container.name}: ${hookErr.message}`,
                        );
                    }
                    event.emitContainerUpdateFailure(container);
                }
            };

            try {
                // [{ current: '1.0.0', update: '2.0.0' }, {...}]
                currentVersionToUpdateVersionArray = containersFiltered.flatMap(
                    (container) => {
                        const mapping = this.mapCurrentVersionToUpdateVersion(
                            compose,
                            container,
                            processedServices,
                        );
                        const hasDigestUpdate =
                            container.updateKind?.kind === 'digest' &&
                            this.hasResolvableUpdate(container);

                        return mapping &&
                            (mapping.current !== mapping.update ||
                                hasDigestUpdate)
                            ? [mapping]
                            : [];
                    },
                );

                if (currentVersionToUpdateVersionArray.length === 0) {
                    this.log.info(
                        `No updates to apply for containers in compose file ${composeFile}`,
                    );
                    return;
                }

                const updateServiceKeys = new Set(
                    currentVersionToUpdateVersionArray
                        .map((m) => m.service)
                        .filter((s): s is string => Boolean(s)),
                );
                containersToUpdate = containersFiltered.filter((container) => {
                    const serviceKey = findServiceKeyForContainer(
                        compose,
                        container,
                    );
                    return serviceKey && updateServiceKeys.has(serviceKey);
                });

                if (containersToUpdate.length === 0) {
                    this.log.info(
                        `No containers to update in compose file ${composeFile}`,
                    );
                    return;
                }

                const recreate = this.configuration.recreate !== false;

                if (!recreate) {
                    await this.updateComposeFileOnly(
                        composeFile,
                        containersToUpdate,
                        currentVersionToUpdateVersionArray,
                    );
                    return;
                }

                const serviceOfContainer = new Map<Container, string>();
                for (const container of containersToUpdate) {
                    const svcKey = findServiceKeyForContainer(
                        compose,
                        container,
                    );
                    if (svcKey) {
                        serviceOfContainer.set(container, svcKey);
                    }
                }
                const recreateOnlyContainers = new Set<Container>();
                const networkDependentServices = findNetworkDependentServices(
                    compose,
                    updateServiceKeys,
                );
                if (
                    !this.configuration.dryrun &&
                    networkDependentServices.size > 0
                ) {
                    const dependentContainers =
                        await this.findLiveContainersForServices(
                            compose,
                            networkDependentServices,
                            containersFiltered,
                        );
                    const updatedIds = new Set(
                        containersToUpdate.map((c) => c.id).filter(Boolean),
                    );
                    for (const {
                        serviceKey: depSvcKey,
                        container: depContainer,
                    } of dependentContainers) {
                        if (updatedIds.has(depContainer.id)) {
                            continue;
                        }
                        const { container: verifiedDep } =
                            await this.verifyContainerLabels(depContainer);
                        recreateOnlyContainers.add(verifiedDep);
                        serviceOfContainer.set(verifiedDep, depSvcKey);
                    }
                }

                const allContainersToRecreate = [
                    ...containersToUpdate,
                    ...recreateOnlyContainers,
                ];

                if (batch) {
                    for (const container of allContainersToRecreate) {
                        this.enclosingOperations.set(
                            container,
                            batch.operation,
                        );
                    }
                }

                const extraUpdateOptions = (
                    container: Container,
                ): Partial<PerformUpdateOptions> => {
                    const isRecreateOnly =
                        recreateOnlyContainers.has(container);
                    const svcKey =
                        serviceOfContainer.get(container) ??
                        findServiceKeyForContainer(compose, container);
                    const svcDef =
                        svcKey &&
                        compose &&
                        typeof compose.services === 'object'
                            ? (compose.services as Record<string, unknown>)[
                                  svcKey
                              ]
                            : undefined;
                    const hasNetworkMode = Boolean(
                        svcKey && getNetworkModeTarget(svcDef),
                    );
                    if (!isRecreateOnly && !hasNetworkMode) {
                        return {};
                    }
                    const options: Partial<PerformUpdateOptions> = {};
                    if (isRecreateOnly) {
                        options.recreateOnly = true;
                    }
                    if (hasNetworkMode && svcKey) {
                        options.resolveNetworkMode = () =>
                            this.resolveComposeNetworkMode(
                                compose,
                                svcKey,
                                container,
                            );
                    }
                    return options;
                };

                const anyRecreatedHasNetworkMode = allContainersToRecreate.some(
                    (container) => {
                        const svcKey =
                            serviceOfContainer.get(container) ??
                            findServiceKeyForContainer(compose, container);
                        const svcDef =
                            svcKey &&
                            compose &&
                            typeof compose.services === 'object'
                                ? (compose.services as Record<string, unknown>)[
                                      svcKey
                                  ]
                                : undefined;
                        return Boolean(svcKey && getNetworkModeTarget(svcDef));
                    },
                );

                // Recreate services only after the services they depend on
                // (dependencies first, dependents last, WUD itself last).
                selfContainerId = await this.resolveSelfContainerIdFor(
                    allContainersToRecreate,
                );
                const plan = orderContainersByDependencies(
                    compose,
                    allContainersToRecreate,
                    (container) =>
                        isSelfContainer(container.id, selfContainerId),
                    serviceOfContainer,
                );
                if (plan.cyclicServices.length > 0) {
                    this.log.warn(
                        `Dependency cycle between services ${plan.cyclicServices.join(', ')} in ${composeFile}; they will be recreated together`,
                    );
                }
                const recreationSteps = [
                    ...plan.waves,
                    plan.selfContainers,
                ].filter((step) => step.length > 0);
                if (recreationSteps.length > 1) {
                    this.log.info(
                        `Recreation order for ${composeFile}: ${recreationSteps
                            .map((wave) => wave.map((c) => c.name).join(', '))
                            .join(' -> ')}`,
                    );
                }
                // WUD itself is handled post-commit (see recreateSelfContainers)
                const orderedContainersToUpdate = plan.waves.flat();
                const updatedContainersInWaveOrder =
                    orderedContainersToUpdate.filter(
                        (container) => !recreateOnlyContainers.has(container),
                    );
                const recreateSelf = async () => {
                    try {
                        await this.recreateSelfContainers(
                            plan.selfContainers,
                            extraUpdateOptions,
                        );
                    } catch (e: unknown) {
                        await reportFailure(e);
                        throw e;
                    }
                };
                const gateDependency = (container: Container) =>
                    this.waitForHealthyDependencies(
                        compose,
                        [container],
                        plan.healthyDependencies,
                        serviceOfContainer,
                    );

                if (!this.configuration.dryrun) {
                    for (const container of containersToUpdate) {
                        event.emitContainerUpdatePre(container);
                    }
                }

                // Dry-run?
                if (this.configuration.dryrun) {
                    this.log.info(
                        `Do not replace existing docker-compose file ${composeFile} (dry-run mode enabled)`,
                    );
                } else if (
                    allContainersToRecreate.some(
                        (container) => this.resolveRollback(container).enabled,
                    )
                ) {
                    // Quality Gate Pre-update hooks for all containers in this compose stack
                    for (const container of containersToUpdate) {
                        await HookManager.runPreHooks(
                            container,
                            this.configuration.hooks,
                            hookContextFor(container),
                        );
                    }

                    // CLI-free project transaction with whole-project revert
                    // (WUD itself stays out of it: the self-update helper
                    // replaces WUD asynchronously and cannot be gated).
                    const transactionOptions:
                        ProjectTransactionOptions | undefined =
                        recreateOnlyContainers.size > 0 ||
                        anyRecreatedHasNetworkMode
                            ? {
                                  resolveContainerUpdateOptions:
                                      extraUpdateOptions,
                                  isRecreateOnly: (container) =>
                                      recreateOnlyContainers.has(container),
                              }
                            : undefined;
                    const committed = transactionOptions
                        ? await performProjectTransaction(
                              this,
                              composeFile,
                              orderedContainersToUpdate,
                              currentVersionToUpdateVersionArray,
                              gateDependency,
                              transactionOptions,
                          )
                        : await performProjectTransaction(
                              this,
                              composeFile,
                              orderedContainersToUpdate,
                              currentVersionToUpdateVersionArray,
                              gateDependency,
                          );

                    // Post-update or rollback hooks for all updated containers in this compose stack
                    if (committed) {
                        for (const container of updatedContainersInWaveOrder) {
                            await HookManager.runPostHooks(
                                container,
                                this.configuration.hooks,
                                hookContextFor(container),
                            );
                            event.emitContainerUpdateSuccess(container);
                        }
                        selfUpdate = recreateSelf;
                    } else {
                        // Rolled back
                        if (plan.selfContainers.length > 0) {
                            this.log.warn(
                                `Stack ${composeFile} was rolled back; WUD itself is not updated`,
                            );
                        }
                        for (const container of updatedContainersInWaveOrder) {
                            await HookManager.runRollbackHooks(
                                container,
                                this.configuration.hooks,
                                hookContextFor(container),
                            );
                        }
                    }
                    return;
                } else {
                    // Quality Gate Pre-update hooks for all containers in this compose stack
                    for (const container of containersToUpdate) {
                        await HookManager.runPreHooks(
                            container,
                            this.configuration.hooks,
                            hookContextFor(container),
                        );
                    }

                    // Backup docker-compose file
                    if (this.configuration.backup) {
                        const backupFile = `${composeFile}.back`;
                        await this.backup(composeFile, backupFile);
                    }

                    // Read the compose file as a string
                    const composeFileStr = (
                        await this.getComposeFile(composeFile)
                    ).toString();

                    // Replace all versions targeting specific services in YAML
                    const updatedComposeFileStr = this.updateComposeYaml(
                        composeFileStr,
                        currentVersionToUpdateVersionArray,
                    );

                    // Write docker-compose.yml file back
                    await this.writeComposeFile(
                        composeFile,
                        updatedComposeFileStr,
                    );
                }

                // Update all containers, one dependency wave at a time; a
                // failed wave aborts the recreation of the dependent services
                // (super.notify will take care of the dry-run mode for each container as well)
                for (let i = 0; i < plan.waves.length; i += 1) {
                    const wave = plan.waves[i];
                    const hasDependents =
                        i < plan.waves.length - 1 ||
                        plan.selfContainers.length > 0;
                    const results = await Promise.allSettled(
                        wave.map((container) =>
                            super.trigger(container, {
                                runHooks: false,
                                emitEvents: false,
                                ...extraUpdateOptions(container),
                            }),
                        ),
                    );
                    this.throwOnFailedWave(wave, results, hasDependents);
                    if (hasDependents && !this.configuration.dryrun) {
                        await this.waitForHealthyDependencies(
                            compose,
                            wave,
                            plan.healthyDependencies,
                            serviceOfContainer,
                        );
                    }
                }

                // Post-update hooks for all updated containers in this compose stack
                if (!this.configuration.dryrun) {
                    for (const container of updatedContainersInWaveOrder) {
                        await HookManager.runPostHooks(
                            container,
                            this.configuration.hooks,
                            hookContextFor(container),
                        );
                        event.emitContainerUpdateSuccess(container);
                    }
                }

                // WUD itself, last: nothing is left to cut short when it stops
                selfUpdate = recreateSelf;
            } catch (e: any) {
                await reportFailure(e);
                throw e;
            }
        });

        if (selfUpdate) {
            if (batch) {
                batch.selfUpdates.push(selfUpdate);
            } else {
                await selfUpdate();
            }
        }
    }

    /**
     * File-only mode (`recreate=false`): rewrite the compose file with the new
     * versions and stop there (no pull, no recreation, no hooks, no rollback).
     * Only mappings that actually change the file are written, so a digest
     * check with `once=false` never clobbers the `.back` copy.
     */
    async updateComposeFileOnly(
        composeFile: string,
        containers: Container[],
        mappings: ComposeImageUpdate[],
    ): Promise<void> {
        const fileMappings = mappings.filter(
            (mapping) => mapping.current !== mapping.update,
        );
        const names = containers.map((c) => c.name).join(', ');
        if (fileMappings.length === 0) {
            this.log.info(
                `Compose file ${composeFile} already references the target images for ${names} => nothing to rewrite (recreate=false)`,
            );
            return;
        }
        if (this.configuration.dryrun) {
            this.log.info(
                `Would update compose file ${composeFile} for ${names} (dry-run mode enabled, recreate=false)`,
            );
            return;
        }
        if (this.configuration.backup) {
            await this.backup(composeFile, `${composeFile}.back`);
        }
        await this.rewriteComposeFile(composeFile, fileMappings);
        this.log.info(
            `Compose file ${composeFile} updated for ${names}; services not recreated (recreate=false), run "docker compose up -d" to apply`,
        );
    }

    /**
     * Match a candidate container (from store, batch input, or Docker API)
     * against a set of compose service keys, respecting project isolation and
     * ignoring temporary rollback archive containers.
     */
    private matchCandidateServiceKey(
        compose: Record<string, unknown>,
        serviceKeys: Set<string>,
        candidateName: string | undefined,
        candidateLabels: Record<string, string> | undefined,
        projectNames: Set<string>,
    ): string | undefined {
        const services =
            compose && typeof compose.services === 'object'
                ? (compose.services as Record<string, unknown>)
                : {};
        const normalizedName = (candidateName || '').replace(/^\//, '');
        if (normalizedName && ROLLBACK_ARCHIVE_REGEX.test(normalizedName)) {
            return undefined;
        }
        const candProject = candidateLabels?.['com.docker.compose.project'];
        if (
            projectNames.size > 0 &&
            candProject &&
            !projectNames.has(candProject)
        ) {
            return undefined;
        }
        const labelService = candidateLabels?.['com.docker.compose.service'];
        if (labelService) {
            return serviceKeys.has(labelService) ? labelService : undefined;
        }
        if (normalizedName) {
            for (const serviceKey of serviceKeys) {
                const serviceDef = services[serviceKey];
                const serviceContainerName =
                    serviceDef &&
                    typeof serviceDef === 'object' &&
                    typeof (serviceDef as { container_name?: unknown })
                        .container_name === 'string'
                        ? (
                              serviceDef as { container_name: string }
                          ).container_name
                              .replace(/^\//, '')
                              .trim()
                        : undefined;
                if (
                    serviceContainerName &&
                    serviceContainerName === normalizedName
                ) {
                    return serviceKey;
                }
            }
            for (const serviceKey of serviceKeys) {
                if (serviceKey === normalizedName) {
                    return serviceKey;
                }
            }
        }
        return undefined;
    }

    /**
     * Find live containers belonging to the given compose service keys (used for
     * `network_mode: service:<name>` dependents that did not have an image update
     * of their own). Checks store first, then passed-in reference containers,
     * then live `dockerApi.listContainers` for unmanaged (`wud.watch=false`) containers.
     */
    async findLiveContainersForServices(
        compose: Record<string, unknown>,
        serviceKeys: Set<string>,
        referenceContainers: Container[],
    ): Promise<Array<{ serviceKey: string; container: Container }>> {
        if (serviceKeys.size === 0 || !compose || typeof compose !== 'object') {
            return [];
        }

        const watchers = new Set<string>(
            referenceContainers
                .map((c) => c.watcher)
                .filter((w): w is string => Boolean(w)),
        );
        const projectNames = new Set<string>(
            referenceContainers
                .map((c) => c.labels?.['com.docker.compose.project'])
                .filter((p): p is string => Boolean(p)),
        );
        if (
            projectNames.size === 0 &&
            typeof (compose as { name?: unknown }).name === 'string' &&
            (compose as { name: string }).name
        ) {
            projectNames.add((compose as { name: string }).name);
        }

        const matched: Array<{ serviceKey: string; container: Container }> = [];
        const seenIds = new Set<string>();
        const foundServiceKeys = new Set<string>();

        for (const candidate of storeContainer.getContainers()) {
            if (
                watchers.size > 0 &&
                candidate.watcher &&
                !watchers.has(candidate.watcher)
            ) {
                continue;
            }
            const serviceKey = this.matchCandidateServiceKey(
                compose,
                serviceKeys,
                candidate.name,
                candidate.labels,
                projectNames,
            );
            if (serviceKey && !seenIds.has(candidate.id)) {
                matched.push({ serviceKey, container: candidate });
                seenIds.add(candidate.id);
                foundServiceKeys.add(serviceKey);
            }
        }

        for (const candidate of referenceContainers) {
            const serviceKey = this.matchCandidateServiceKey(
                compose,
                serviceKeys,
                candidate.name,
                candidate.labels,
                projectNames,
            );
            if (
                serviceKey &&
                !foundServiceKeys.has(serviceKey) &&
                !seenIds.has(candidate.id)
            ) {
                matched.push({ serviceKey, container: candidate });
                seenIds.add(candidate.id);
                foundServiceKeys.add(serviceKey);
            }
        }

        const remainingServiceKeys = new Set(
            [...serviceKeys].filter((key) => !foundServiceKeys.has(key)),
        );
        if (remainingServiceKeys.size > 0) {
            for (const refContainer of referenceContainers) {
                const dockerApi = this.getWatcher(refContainer)?.dockerApi;
                if (typeof dockerApi?.listContainers !== 'function') {
                    continue;
                }
                try {
                    const listed = await dockerApi.listContainers({
                        all: true,
                    });
                    for (const info of listed || []) {
                        const rawName = (
                            info.Names?.[0] ||
                            info.Id ||
                            ''
                        ).replace(/^\//, '');
                        const serviceKey = this.matchCandidateServiceKey(
                            compose,
                            remainingServiceKeys,
                            rawName,
                            info.Labels,
                            projectNames,
                        );
                        if (serviceKey && info.Id && !seenIds.has(info.Id)) {
                            const synthContainer = {
                                id: info.Id,
                                name: rawName || info.Id,
                                watcher: refContainer.watcher,
                                labels: info.Labels || {},
                                status: info.State || 'unknown',
                                image: {
                                    id: info.ImageID,
                                    name: info.Image || '',
                                    registry: { name: 'unknown', url: '' },
                                    tag: { value: 'latest', semver: false },
                                    digest: { watch: false },
                                },
                            } as Container;
                            matched.push({
                                serviceKey,
                                container: synthContainer,
                            });
                            seenIds.add(info.Id);
                            foundServiceKeys.add(serviceKey);
                        }
                    }
                } catch (e: unknown) {
                    const message = e instanceof Error ? e.message : String(e);
                    this.log.debug(
                        `Unable to list containers while looking up network-dependent services (${message})`,
                    );
                }
                break;
            }
        }

        return matched;
    }

    /**
     * Resolve the live container ID for a compose service target and return
     * `container:<id>` so recreated containers never inherit stale container IDs
     * in `HostConfig.NetworkMode`.
     */
    private async resolveTargetServiceNetworkMode(
        compose: Record<string, unknown>,
        targetServiceKey: string,
        container: Container,
        dockerApi: NonNullable<
            ReturnType<Dockercompose['getWatcher']>
        >['dockerApi'],
    ): Promise<string | undefined> {
        const projectName =
            container.labels?.['com.docker.compose.project'] ||
            (typeof (compose as { name?: unknown }).name === 'string'
                ? (compose as { name: string }).name
                : undefined);

        if (typeof dockerApi.listContainers === 'function') {
            try {
                const listed = await dockerApi.listContainers({ all: true });
                const matching = (listed || []).filter((info) => {
                    const name = (info.Names?.[0] || '').replace(/^\//, '');
                    if (name && ROLLBACK_ARCHIVE_REGEX.test(name)) {
                        return false;
                    }
                    if (
                        info.Labels?.['com.docker.compose.service'] !==
                        targetServiceKey
                    ) {
                        return false;
                    }
                    if (
                        projectName &&
                        info.Labels?.['com.docker.compose.project'] &&
                        info.Labels['com.docker.compose.project'] !==
                            projectName
                    ) {
                        return false;
                    }
                    return true;
                });
                const chosen =
                    matching.find((info) => info.State === 'running') ||
                    matching[0];
                if (chosen?.Id) {
                    return `container:${chosen.Id}`;
                }
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                this.log.debug(
                    `Unable to list containers while resolving network_mode for service ${targetServiceKey} (${message})`,
                );
            }
        }

        const liveTargets = await this.findLiveContainersForServices(
            compose,
            new Set([targetServiceKey]),
            [container],
        );
        for (const { container: targetContainer } of liveTargets) {
            for (const idOrName of [targetContainer.id, targetContainer.name]) {
                if (!idOrName) {
                    continue;
                }
                try {
                    const handle = await dockerApi.getContainer(idOrName);
                    const spec = await handle?.inspect?.();
                    if (spec?.Id) {
                        return `container:${spec.Id}`;
                    }
                } catch {
                    // Try next candidate
                }
            }
            if (targetContainer.id) {
                return `container:${targetContainer.id}`;
            }
        }

        const services =
            compose && typeof compose.services === 'object'
                ? (compose.services as Record<string, unknown>)
                : undefined;
        const targetDef = services?.[targetServiceKey];
        const explicitName =
            targetDef &&
            typeof targetDef === 'object' &&
            typeof (targetDef as { container_name?: unknown })
                .container_name === 'string'
                ? (targetDef as { container_name: string }).container_name
                      .replace(/^\//, '')
                      .trim()
                : undefined;
        for (const candidateName of [explicitName, targetServiceKey]) {
            if (!candidateName) {
                continue;
            }
            try {
                const handle = await dockerApi.getContainer(candidateName);
                const spec = await handle?.inspect?.();
                if (spec?.Id) {
                    return `container:${spec.Id}`;
                }
            } catch {
                // Continue to fallback
            }
        }

        return undefined;
    }

    /**
     * Resolve a fresh `HostConfig.NetworkMode` (`container:<id>`) for a
     * compose service declaring `network_mode: service:<target>` or
     * `network_mode: container:<target>`.
     */
    async resolveComposeNetworkMode(
        compose: Record<string, unknown>,
        serviceKey: string,
        container: Container,
    ): Promise<string | undefined> {
        const services =
            compose && typeof compose.services === 'object'
                ? (compose.services as Record<string, unknown>)
                : undefined;
        const serviceDef = services?.[serviceKey];
        const nmTarget = getNetworkModeTarget(serviceDef);
        if (!nmTarget) {
            return undefined;
        }

        const dockerApi = this.getWatcher(container)?.dockerApi;
        if (!dockerApi) {
            return undefined;
        }

        if (nmTarget.kind === 'container') {
            try {
                const targetContainer = await dockerApi.getContainer(
                    nmTarget.target,
                );
                const spec = await targetContainer?.inspect?.();
                if (spec?.Id) {
                    return `container:${spec.Id}`;
                }
            } catch {
                // Fall through to service lookup or direct reference
            }
            const matchedSvc = resolveNetworkTargetServiceKey(
                compose,
                nmTarget,
            );
            if (!matchedSvc) {
                return `container:${nmTarget.target}`;
            }
            return this.resolveTargetServiceNetworkMode(
                compose,
                matchedSvc,
                container,
                dockerApi,
            );
        }

        return this.resolveTargetServiceNetworkMode(
            compose,
            nmTarget.target,
            container,
            dockerApi,
        );
    }

    /**
     * Recreate the container(s) WUD runs in, once the rest of the stack has
     * been committed and its post hooks and success events have run. The
     * self-update helper replaces WUD asynchronously, so this step never
     * joins the rollback transaction and runs no hooks of its own.
     */
    async recreateSelfContainers(
        selfContainers: Container[],
        resolveExtraUpdateOptions?: (
            container: Container,
        ) => Partial<PerformUpdateOptions>,
    ): Promise<void> {
        for (const container of selfContainers) {
            const extraOptions = resolveExtraUpdateOptions
                ? resolveExtraUpdateOptions(container)
                : {};
            if (extraOptions.recreateOnly && !this.configuration.selfupdate) {
                this.log.warn(
                    `Skipping network-dependent recreation of WUD container ${container.name} because selfupdate is disabled`,
                );
                continue;
            }
            await super.trigger(container, {
                runHooks: false,
                emitEvents: false,
                ...extraOptions,
            });
        }
    }

    /**
     * Resolve the id of the container WUD runs in, using the Docker API of
     * the first container's watcher (undefined when unavailable).
     */
    async resolveSelfContainerIdFor(
        containers: Container[],
    ): Promise<string | undefined> {
        const dockerApi = containers
            .map((container) => this.getWatcher(container)?.dockerApi)
            .find((api) => Boolean(api));
        if (!dockerApi) {
            return undefined;
        }
        try {
            return await this.resolveSelfContainerId(dockerApi);
        } catch (e: unknown) {
            this.log.debug(
                `Unable to resolve the WUD container id (${e instanceof Error ? e.message : String(e)})`,
            );
            return undefined;
        }
    }

    /**
     * Fail the batch when a recreation wave has rejected members. A single
     * failure is rethrown as is; several are aggregated.
     */
    throwOnFailedWave(
        wave: Container[],
        results: PromiseSettledResult<unknown>[],
        hasDependents: boolean,
    ): void {
        const failures = results
            .map((result, index) => ({ result, container: wave[index] }))
            .filter(
                (
                    entry,
                ): entry is {
                    result: PromiseRejectedResult;
                    container: Container;
                } => entry.result.status === 'rejected',
            );
        if (failures.length === 0) {
            return;
        }
        if (hasDependents) {
            this.log.warn(
                `${failures.length} service(s) failed to update; dependent services are not recreated`,
            );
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
        throw new Error(
            `${failures.length} services failed to update (${details})`,
        );
    }

    /**
     * Before recreating the next wave (or the next swap of the rollback
     * transaction), wait for the services of this wave that a dependent
     * requires with `condition: service_healthy`.
     */
    async waitForHealthyDependencies(
        compose,
        wave: Container[],
        healthyDependencies: Set<string>,
        serviceOfContainer?: Map<Container, string>,
    ): Promise<void> {
        for (const container of wave) {
            const serviceKey =
                serviceOfContainer?.get(container) ??
                findServiceKeyForContainer(compose, container);
            if (!serviceKey || !healthyDependencies.has(serviceKey)) {
                continue;
            }
            const dockerApi = this.getWatcher(container)?.dockerApi;
            if (!dockerApi) {
                continue;
            }
            const verdict = await waitForHealthy(
                dockerApi.getContainer(container.name),
                {
                    window: this.configuration.rollbackwindow ?? 300_000,
                    interval: this.configuration.rollbackinterval ?? 10_000,
                },
                this.log,
            );
            if (verdict === 'healthy' || verdict === 'no-healthcheck') {
                this.log.info(
                    `Dependency ${container.name} is ${verdict === 'healthy' ? 'healthy' : 'running (no healthcheck)'}; recreating dependent services`,
                );
                continue;
            }
            throw new Error(
                `Dependency ${container.name} did not become healthy (${verdict}); dependent services are not recreated`,
            );
        }
    }

    /**
     * Resolve the registry manager of a container.
     * @param container the container
     * @returns {Registry}
     */
    resolveRegistry(container) {
        return getState().registry[container.image.registry.name];
    }

    /**
     * Read file permissions and ownership metadata.
     * Returns undefined if stat fails or does not expose numeric metadata.
     */
    private async getFileMetadata(
        filePath: string,
    ): Promise<FileMetadata | undefined> {
        try {
            const stats = await fs.stat(filePath);
            if (
                !stats ||
                typeof stats.mode !== 'number' ||
                typeof stats.uid !== 'number' ||
                typeof stats.gid !== 'number'
            ) {
                return undefined;
            }
            return {
                mode: stats.mode & 0o7777,
                uid: stats.uid,
                gid: stats.gid,
            };
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.debug(
                `Unable to stat ${filePath} to preserve file metadata (${message})`,
            );
            return undefined;
        }
    }

    /**
     * Best-effort restore of file permissions and ownership metadata on a target file.
     * Errors (such as EPERM, ENOTSUP, ENOSYS, EINVAL, EROFS when running non-root
     * or on non-POSIX mounts) are logged at debug level and never fail the operation.
     */
    private async applyFileMetadata(
        filePath: string,
        metadata: FileMetadata,
    ): Promise<void> {
        try {
            await fs.chmod(filePath, metadata.mode);
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.debug(
                `Unable to preserve permissions on ${filePath} (${message})`,
            );
        }
        try {
            await fs.chown(filePath, metadata.uid, metadata.gid);
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.debug(
                `Unable to preserve ownership on ${filePath} (${message})`,
            );
        }
    }

    /**
     * Copy a file and best-effort preserve the source file's permissions and ownership.
     */
    private async copyFilePreservingMetadata(
        src: string,
        dest: string,
    ): Promise<void> {
        await fs.copyFile(src, dest);
        const metadata = await this.getFileMetadata(src);
        if (metadata) {
            await this.applyFileMetadata(dest, metadata);
        }
    }

    /**
     * Force a backup of the compose file (implicit rollback requirement).
     * Throws when the backup cannot be written so the transaction can abort
     * before mutating anything.
     * @param composeFile the compose file path
     * @returns {Promise<void>}
     */
    async ensureComposeBackup(composeFile: string): Promise<void> {
        await this.copyFilePreservingMetadata(
            composeFile,
            `${composeFile}.back`,
        );
    }

    /**
     * Restore the compose file from its `.back` copy.
     * @param composeFile the compose file path
     * @returns {Promise<void>}
     */
    async restoreComposeFileFromBackup(composeFile: string): Promise<void> {
        await this.copyFilePreservingMetadata(
            `${composeFile}.back`,
            composeFile,
        );
    }

    /**
     * Rewrite the compose file replacing the current versions with the update
     * versions. Throws on failure (unlike writeComposeFile).
     * @param composeFile the compose file path
     * @param mappings [{ current, update }]
     * @returns {Promise<void>}
     */
    async rewriteComposeFile(
        composeFile: string,
        mappings: ComposeImageUpdate[],
    ): Promise<void> {
        const composeFileStr = (await fs.readFile(composeFile)).toString();
        const metadata = await this.getFileMetadata(composeFile);
        const updatedComposeFileStr = this.updateComposeYaml(
            composeFileStr,
            mappings,
        );
        const tmpFile = `${composeFile}.tmp.${Date.now()}`;
        try {
            await fs.writeFile(tmpFile, updatedComposeFileStr);
            if (metadata) {
                await this.applyFileMetadata(tmpFile, metadata);
            }
            try {
                await fs.rename(tmpFile, composeFile);
            } catch (renameError) {
                const code = (renameError as NodeJS.ErrnoException)?.code;
                if (code !== 'EBUSY' && code !== 'EXDEV') {
                    throw renameError;
                }
                // A compose file bind-mounted on its own cannot be replaced by
                // a rename (EBUSY, or EXDEV across mounts): write it in place.
                this.log.debug(
                    `Cannot rename ${tmpFile} to ${composeFile} (${code}); writing in place`,
                );
                try {
                    await fs.unlink(tmpFile);
                } catch {
                    // The in-place write below does not depend on the temp file
                }
                await fs.writeFile(composeFile, updatedComposeFileStr);
            }
        } catch (error) {
            try {
                await fs.unlink(tmpFile);
            } catch {
                // Ignore failure if temp file was already removed or does not exist
            }
            try {
                const backupFile = `${composeFile}.back`;
                await fs.access(backupFile);
                await fs.copyFile(backupFile, composeFile);
                if (metadata) {
                    await this.applyFileMetadata(composeFile, metadata);
                }
            } catch {
                // Ignore failure if backup does not exist or restore fails
            }
            throw error;
        }
    }

    /**
     * Backup a file.
     * @param file
     * @param backupFile
     * @returns {Promise<void>}
     */
    async backup(file: string, backupFile: string): Promise<void> {
        try {
            this.log.debug(`Backup ${file} as ${backupFile}`);
            await this.copyFilePreservingMetadata(file, backupFile);
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(
                `Error when trying to backup file ${file} to ${backupFile} (${message})`,
            );
        }
    }

    /**
     * Return a map containing the image declaration
     * with the current version
     * and the image declaration with the update version.
     * @param compose
     * @param container
     * @param processedServices - Set to track which services have already been processed
     * @returns {{service, current, update}|undefined}
     */
    mapCurrentVersionToUpdateVersion(compose, container, processedServices) {
        // Get registry configuration
        this.log.debug(`Get ${container.image.registry.name} registry manager`);
        const registry = getState().registry[container.image.registry.name];

        const serviceKeyToUpdate = findServiceKeyForContainer(
            compose,
            container,
            processedServices,
        );

        if (!serviceKeyToUpdate) {
            const alreadyProcessed =
                processedServices &&
                findServiceKeyForContainer(compose, container);
            if (alreadyProcessed && processedServices.has(alreadyProcessed)) {
                this.log.debug(
                    `Service ${alreadyProcessed} already processed for container ${container.name} (duplicate image)`,
                );
            } else {
                const currentImage = registry?.getImageFullName
                    ? registry.getImageFullName(
                          container.image,
                          container.image?.tag?.value,
                      )
                    : 'unknown';
                this.log.warn(
                    `Could not find service for container ${container.name} with image ${currentImage}`,
                );
            }
            return undefined;
        }

        // Mark this service as processed
        if (processedServices) {
            processedServices.add(serviceKeyToUpdate);
        }

        // Rebuild image definition string
        const currentImageInCompose =
            compose.services[serviceKeyToUpdate].image;
        const newImage = this.getNewComposeImage(
            registry,
            container,
            currentImageInCompose,
        );

        return {
            service: serviceKeyToUpdate,
            current: currentImageInCompose,
            update: newImage,
        };
    }

    /**
     * Compute the new image string to write into the compose file,
     * preserving or updating pinned image digests.
     * @param registry
     * @param container
     * @param currentImageInCompose
     * @returns {string}
     */
    getNewComposeImage(
        registry: Registry,
        container: Container,
        currentImageInCompose: string,
    ): string {
        const trimmed = (currentImageInCompose || '').trim();
        const atIndex = trimmed.indexOf('@');
        const hasPinnedDigest = atIndex !== -1;

        if (!hasPinnedDigest) {
            return this.getNewImageFullName(registry, container);
        }

        const currentImageWithoutDigest = trimmed.substring(0, atIndex);
        const lastSlash = currentImageWithoutDigest.lastIndexOf('/');
        const lastPart =
            lastSlash !== -1
                ? currentImageWithoutDigest.substring(lastSlash + 1)
                : currentImageWithoutDigest;
        const currentHadTag = lastPart.includes(':');

        // Resolve new remote digest if available
        let remoteDigest: string | undefined;
        if (container.updateKind?.kind === 'digest') {
            remoteDigest =
                container.updateKind.remoteValue || container.result?.digest;
        } else {
            remoteDigest = container.result?.digest;
            if (
                !remoteDigest &&
                container.updateKind?.remoteValue &&
                container.updateKind.remoteValue.includes('@')
            ) {
                remoteDigest = container.updateKind.remoteValue.split('@')[1];
            }
        }

        if (remoteDigest && !remoteDigest.includes(':')) {
            remoteDigest = `sha256:${remoteDigest}`;
        }

        // Digest update on a digest-pinned image
        if (container.updateKind?.kind === 'digest') {
            if (remoteDigest) {
                return `${currentImageWithoutDigest}@${remoteDigest}`;
            }
            if (this.isStrictDigestEnabled(container)) {
                throw new Error(
                    `Image ${currentImageInCompose} is pinned by digest, but no remote digest is available for ${currentImageWithoutDigest} and strict_digest is enabled`,
                );
            }
            return currentImageInCompose;
        }

        // Tag update on a digest-pinned image
        let newTag =
            container.updateKind?.remoteValue ??
            container.result?.tag ??
            container.image?.tag?.value;

        if (newTag && newTag.includes('@')) {
            newTag = newTag.split('@')[0];
        }

        let newBaseImage: string;
        if (currentHadTag) {
            const lastColonIndex = currentImageWithoutDigest.lastIndexOf(':');
            newBaseImage = `${currentImageWithoutDigest.substring(0, lastColonIndex)}:${newTag}`;
        } else if (newTag && newTag !== 'latest') {
            newBaseImage = `${currentImageWithoutDigest}:${newTag}`;
        } else {
            newBaseImage = currentImageWithoutDigest;
        }

        if (remoteDigest) {
            return `${newBaseImage}@${remoteDigest}`;
        }

        if (this.isStrictDigestEnabled(container)) {
            throw new Error(
                `Image ${currentImageInCompose} is pinned by digest, but no remote digest is available for ${newBaseImage} and strict_digest is enabled`,
            );
        }

        this.log.info(
            `No remote digest available for ${newBaseImage}; removing stale digest pin`,
        );
        return newBaseImage;
    }

    /**
     * Update compose file YAML string with target service image updates.
     * Preserves comments, quotes, indentation, flow sequences, and document structure via AST range replacement.
     * @param composeFileStr
     * @param updates Array of { service?, current?, update }
     * @returns {string}
     */
    updateComposeYaml(
        composeFileStr: string,
        updates: ComposeImageUpdate[],
    ): string {
        try {
            const doc = yaml.parseDocument(composeFileStr, {
                maxAliasCount: 10000,
            } as Record<string, unknown>);
            if (doc.errors && doc.errors.length > 0) {
                this.log.warn(
                    `YAML parse errors in compose file (${doc.errors[0].message}), falling back to string replacement`,
                );
                return this.fallbackStringReplace(composeFileStr, updates);
            }

            const replacements: ImageReplacement[] = [];
            const matchedNodes = new Set<Scalar>();
            const seenRanges = new Set<string>();
            const unhandledUpdates: ComposeImageUpdate[] = [];

            for (const updateItem of updates) {
                if (!updateItem.update) {
                    continue;
                }
                const node = findImageNode(
                    doc,
                    updateItem.service,
                    updateItem.current,
                    matchedNodes,
                );
                if (
                    node &&
                    node.range &&
                    typeof node.range[0] === 'number' &&
                    typeof node.range[1] === 'number'
                ) {
                    matchedNodes.add(node);
                    const [start, valueEnd] = node.range;
                    const rangeKey = `${start}:${valueEnd}`;
                    if (seenRanges.has(rangeKey)) {
                        continue;
                    }
                    seenRanges.add(rangeKey);
                    const rawSlice = composeFileStr.slice(start, valueEnd);
                    const text = formatImageReplacement(
                        node,
                        rawSlice,
                        updateItem.update,
                    );
                    replacements.push({ start, end: valueEnd, text });
                } else if (
                    updateItem.service &&
                    doc.hasIn(['services', updateItem.service])
                ) {
                    // Service exists in YAML but lacks an image Scalar node
                    unhandledUpdates.push(updateItem);
                }
            }

            if (replacements.length === 0 && unhandledUpdates.length === 0) {
                return this.fallbackStringReplace(composeFileStr, updates);
            }

            // If a service existed without an image node, we must mutate AST and serialize
            if (unhandledUpdates.length > 0) {
                for (const { service, update } of updates) {
                    if (service && doc.hasIn(['services', service])) {
                        doc.setIn(['services', service, 'image'], update);
                    }
                }
                return doc.toString({ lineWidth: 0 });
            }

            // Apply replacements in descending offset order so earlier indices remain untouched
            replacements.sort((a, b) => b.start - a.start);
            let result = composeFileStr;
            for (const { start, end, text } of replacements) {
                result = result.slice(0, start) + text + result.slice(end);
            }

            // Check if any updates with `current` were not matched via AST
            const unmatchedUpdates = updates.filter(
                (u) =>
                    u.current &&
                    u.update &&
                    !replacements.some(
                        (r) =>
                            r.text === u.update ||
                            r.text === `"${u.update}"` ||
                            r.text === `'${u.update}'`,
                    ),
            );
            if (unmatchedUpdates.length > 0) {
                result = this.fallbackStringReplace(result, unmatchedUpdates);
            }

            return result;
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(
                `Failed to update compose YAML via AST (${message}), falling back to string replacement`,
            );
            return this.fallbackStringReplace(composeFileStr, updates);
        }
    }

    /**
     * Fallback replacement of image strings.
     * @param composeFileStr
     * @param updates
     * @returns {string}
     */
    fallbackStringReplace(
        composeFileStr: string,
        updates: { current?: string; update: string }[],
    ): string {
        let result = composeFileStr;
        updates.forEach(({ current, update }) => {
            if (current && update) {
                result = result.replaceAll(current, update);
            }
        });
        return result;
    }

    /**
     * Write docker-compose file.
     * @param file
     * @param data
     * @returns {Promise<void>}
     */
    async writeComposeFile(file, data) {
        try {
            await fs.writeFile(file, data);
        } catch (e) {
            this.log.error(`Error when writing ${file} (${e.message})`);
            this.log.debug(e);
        }
    }

    /**
     * Read docker-compose file as a buffer.
     * @param file - Optional file path, defaults to configuration file
     * @returns {Promise<any>}
     */
    getComposeFile(file = null) {
        const filePath = file || this.configuration.file;
        try {
            return fs.readFile(filePath);
        } catch (e) {
            this.log.error(
                `Error when reading the docker-compose yaml file ${filePath} (${e.message})`,
            );
            throw e;
        }
    }

    /**
     * Whether this trigger supports background image preloading.
     */
    supportsPreload(): boolean {
        return true;
    }

    /**
     * Whether this docker-compose trigger can preload the image for the given container.
     * Matches triggerBatch scoping: local watcher only, accessible compose file, and
     * container service defined in the compose file (or one of its includes).
     */
    async canPreload(container: Container): Promise<boolean> {
        const watcher = this.getWatcher(container);
        if (!watcher?.dockerApi) {
            this.log.debug(
                `Skip preload for container ${container.name}: watcher ${container.watcher} not found`,
            );
            return false;
        }

        const modem = watcher.dockerApi.modem as
            { socketPath?: string } | undefined;
        if (modem?.socketPath === '') {
            this.log.debug(
                `Skip preload for container ${container.name}: not running on local host`,
            );
            return false;
        }

        const composeFile = this.getComposeFileForContainer(container);
        if (!composeFile) {
            this.log.debug(
                `Skip preload for container ${container.name}: no compose file found`,
            );
            return false;
        }

        try {
            await fs.access(composeFile);
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.debug(
                `Skip preload for container ${container.name}: compose file ${composeFile} not accessible (${message})`,
            );
            return false;
        }

        const resolvedFile = await this.resolveComposeFileWithIncludes(
            composeFile,
            container,
        );
        if (!resolvedFile) {
            this.log.debug(
                `Skip preload for container ${container.name}: container not defined in compose file ${composeFile}`,
            );
            return false;
        }

        return true;
    }

    /**
     * Preload image for container: delegate to Docker trigger only when scoped to this compose trigger.
     */
    async preload(container: Container): Promise<void> {
        if (!(await this.canPreload(container))) {
            return;
        }
        return super.preload(container);
    }

    /**
     * Read docker-compose file as an object.
     * @param file - Optional file path, defaults to configuration file
     * @returns {Promise<any>}
     */
    async getComposeFileAsObject(file = null) {
        try {
            return yaml.parse((await this.getComposeFile(file)).toString(), {
                maxAliasCount: 10000,
            } as Record<string, unknown>);
        } catch (e) {
            const filePath = file || this.configuration.file;
            this.log.error(
                `Error when parsing the docker-compose yaml file ${filePath} (${e.message})`,
            );
            throw e;
        }
    }
}

export default Dockercompose;
export {
    doesContainerBelongToCompose,
    findNetworkDependentServices,
    findServiceKeyForContainer,
    getNetworkModeTarget,
    getServiceDependencies,
    orderContainersByDependencies,
    isMatchingServiceImage,
    findImageNode,
    formatImageReplacement,
};
