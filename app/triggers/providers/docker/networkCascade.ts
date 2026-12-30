import Dockerode from 'dockerode';
import { Container } from '../../../model/container';
import * as storeContainer from '../../../store/container';
import { SELF_UPDATE_HELPER_NAME } from './self';

const CONTAINER_MODE_PREFIX = 'container:';
// Require >= 12 hex characters so short hex-like container names (e.g. "cafe")
// never falsely match a container ID prefix.
const HEX_SHORT_ID_REGEX = /^[0-9a-f]{12,64}$/i;
const ROLLBACK_ARCHIVE_REGEX = /-wud-old-\d+$/;
const SELF_UPDATE_TEMP_REGEX = /-wud-self-update-\d+$/;
const DOCKER_RECREATE_TEMP_REGEX = /^[0-9a-f]{12}_/;

export interface DependentNetworkMeta {
    providerId: string;
    providerName: string;
    currentNetworkMode: string;
}

export interface NetworkDependencyWavePlan {
    waves: Container[][];
    dependentToProvider: Map<string, string>;
    dependentMeta: Map<string, DependentNetworkMeta>;
}

/**
 * Tell whether a listed container is an internal WUD/Docker transient artifact
 * (rollback archive, Docker Compose recreate temp container, WUD self-update
 * helper, or in-flight self-update temp container) that must never be
 * cascade-recreated or treated as a dependency node.
 */
export function isTransientContainerName(rawName?: string | null): boolean {
    if (!rawName) {
        return false;
    }
    const name = rawName.replace(/^\//, '');
    return (
        name === SELF_UPDATE_HELPER_NAME ||
        ROLLBACK_ARCHIVE_REGEX.test(name) ||
        SELF_UPDATE_TEMP_REGEX.test(name) ||
        DOCKER_RECREATE_TEMP_REGEX.test(name)
    );
}

/**
 * Extract the target container reference from a Docker `HostConfig.NetworkMode`
 * string of the form `container:<id|name>`. Returns undefined for all other
 * network modes (`bridge`, `host`, `none`, `service:*`, empty, ...).
 */
export function extractContainerNetworkTarget(
    networkMode?: string | null,
): string | undefined {
    if (!networkMode) {
        return undefined;
    }
    const trimmed = networkMode.trim();
    if (trimmed.toLowerCase().startsWith(CONTAINER_MODE_PREFIX)) {
        const target = trimmed.slice(CONTAINER_MODE_PREFIX.length).trim();
        return target || undefined;
    }
    return undefined;
}

/**
 * Tell whether a `container:<ref>` network-mode target matches a container
 * identified by `containerId` and `containerName`.
 *
 * Supports exact full ID, container name (with or without a leading `/`),
 * and hexadecimal short-ID prefixes of at least 12 characters.
 */
export function matchesContainerReference(
    ref: string,
    containerId: string,
    containerName: string,
): boolean {
    const normalizedRef = ref.trim();
    if (!normalizedRef) {
        return false;
    }
    const normalizedId = containerId.trim().toLowerCase();
    const normalizedName = containerName.trim().replace(/^\//, '');
    const refWithoutSlash = normalizedRef.replace(/^\//, '');

    if (
        (normalizedId !== '' && normalizedRef.toLowerCase() === normalizedId) ||
        (normalizedName !== '' && refWithoutSlash === normalizedName)
    ) {
        return true;
    }

    if (
        normalizedId !== '' &&
        HEX_SHORT_ID_REGEX.test(normalizedRef) &&
        normalizedId.startsWith(normalizedRef.toLowerCase())
    ) {
        return true;
    }

    return false;
}

/**
 * Compute the `HostConfig.NetworkMode` value for a recreated dependent.
 *
 * Preserves a portable name reference (`container:<providerName>`) when the
 * dependent was originally configured by name (still recreating the dependent
 * so Docker attaches it to the provider's new network namespace), and rewrites
 * ID/short-ID references (including Docker Compose `network_mode: service:*`)
 * to `container:<newProviderId>`.
 */
export function resolveUpdatedNetworkMode(
    currentNetworkMode: string | undefined,
    providerOldId: string,
    providerName: string,
    providerNewId: string,
): string {
    const target = extractContainerNetworkTarget(currentNetworkMode);
    const normalizedName = providerName.trim().replace(/^\//, '');
    if (
        target &&
        normalizedName !== '' &&
        target.replace(/^\//, '') === normalizedName &&
        !matchesContainerReference(target, providerOldId, '')
    ) {
        return `${CONTAINER_MODE_PREFIX}${normalizedName}`;
    }
    return `${CONTAINER_MODE_PREFIX}${providerNewId}`;
}

/**
 * Find all non-transient containers in `listedContainers` whose
 * `HostConfig.NetworkMode` attaches them to `providerId` / `providerName`.
 *
 * Excludes the provider itself, transient archive/helper containers, and any
 * IDs in `excludeIds`, returning matches sorted deterministically by name/ID.
 */
export function findNetworkModeDependents(
    listedContainers: Dockerode.ContainerInfo[],
    providerId: string,
    providerName: string,
    excludeIds: Set<string> = new Set(),
): Dockerode.ContainerInfo[] {
    const matches: Dockerode.ContainerInfo[] = [];
    for (const info of listedContainers || []) {
        if (!info?.Id || info.Id === providerId || excludeIds.has(info.Id)) {
            continue;
        }
        if (isTransientContainerName(info.Names?.[0])) {
            continue;
        }
        const target = extractContainerNetworkTarget(
            info.HostConfig?.NetworkMode,
        );
        if (
            target &&
            matchesContainerReference(target, providerId, providerName)
        ) {
            matches.push(info);
        }
    }

    return matches.sort((a, b) => {
        const nameA = (a.Names?.[0] || a.Id).replace(/^\//, '');
        const nameB = (b.Names?.[0] || b.Id).replace(/^\//, '');
        return nameA.localeCompare(nameB) || a.Id.localeCompare(b.Id);
    });
}

/**
 * Resolve a live dependent container to a WUD `Container` object: performs an
 * O(1) primary-key lookup in the store when watched, and falls back to a
 * minimal synthetic descriptor for unmanaged (`wud.watch=false`) containers.
 */
export function buildDependentContainer(
    info: Dockerode.ContainerInfo,
    watcherName: string,
): Container {
    const stored = storeContainer.getContainer(info.Id);
    if (stored && (!stored.watcher || stored.watcher === watcherName)) {
        return stored;
    }

    const rawName = (info.Names?.[0] || info.Id).replace(/^\//, '');
    return {
        id: info.Id,
        name: rawName || info.Id,
        watcher: watcherName,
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
}

interface LiveNode {
    id: string;
    name: string;
    networkMode: string;
    directProviderId?: string;
    directProviderName?: string;
}

/**
 * Partition a batch of containers into topological dependency waves so network
 * providers (`network_mode: container:<provider>`) are updated before their
 * dependents — including transitive chains through unchanged intermediate
 * containers (e.g. `A <- B <- C` when `A` and `C` are in the batch and `B` is
 * recreated via cascade). Independent containers stay in the earliest wave;
 * cycles are broken safely by placing any remaining nodes in a final wave.
 */
export function planNetworkDependencyWaves(
    containers: Container[],
    listedByWatcher: Map<string, Dockerode.ContainerInfo[]>,
): NetworkDependencyWavePlan {
    const dependentToProvider = new Map<string, string>();
    const dependentMeta = new Map<string, DependentNetworkMeta>();
    if (containers.length <= 1) {
        return {
            waves: containers.length === 1 ? [containers] : [],
            dependentToProvider,
            dependentMeta,
        };
    }

    const batchIdsByWatcher = new Map<string, Set<string>>();
    const batchByWatcherAndId = new Map<string, Container>();
    for (const container of containers) {
        let ids = batchIdsByWatcher.get(container.watcher);
        if (!ids) {
            ids = new Set<string>();
            batchIdsByWatcher.set(container.watcher, ids);
        }
        ids.add(container.id);
        batchByWatcherAndId.set(
            `${container.watcher}:${container.id}`,
            container,
        );
    }

    // Build full live network-dependency graph per watcher (ignoring transient
    // rollback archives, recreate temp containers, and self-update helpers).
    const liveGraphByWatcher = new Map<string, Map<string, LiveNode>>();
    for (const [watcherName, listed] of listedByWatcher.entries()) {
        const validListed = (listed || []).filter(
            (info) => info?.Id && !isTransientContainerName(info.Names?.[0]),
        );
        const nodes = new Map<string, LiveNode>();
        for (const info of validListed) {
            nodes.set(info.Id, {
                id: info.Id,
                name: (info.Names?.[0] || info.Id).replace(/^\//, ''),
                networkMode: info.HostConfig?.NetworkMode || '',
            });
        }
        for (const node of nodes.values()) {
            const target = extractContainerNetworkTarget(node.networkMode);
            if (!target) {
                continue;
            }
            for (const candidate of nodes.values()) {
                if (
                    candidate.id !== node.id &&
                    matchesContainerReference(
                        target,
                        candidate.id,
                        candidate.name,
                    )
                ) {
                    node.directProviderId = candidate.id;
                    node.directProviderName = candidate.name;
                    break;
                }
            }
        }
        liveGraphByWatcher.set(watcherName, nodes);
    }

    const keyOf = (c: Container) => `${c.watcher}:${c.id}`;
    const inDegree = new Map<string, number>();
    const dependentsOf = new Map<string, string[]>();
    for (const container of containers) {
        const key = keyOf(container);
        inDegree.set(key, 0);
        dependentsOf.set(key, []);
    }

    for (const dependent of containers) {
        const nodes = liveGraphByWatcher.get(dependent.watcher);
        const batchIds = batchIdsByWatcher.get(dependent.watcher);
        const startNode = nodes?.get(dependent.id);
        if (!nodes || !batchIds || !startNode?.directProviderId) {
            continue;
        }

        // Walk up the live provider chain to locate the nearest ancestor that
        // is also in the batch (handles both direct edges A <- B and transitive
        // chains A <- B <- C with unchanged intermediate B).
        const seen = new Set<string>([dependent.id]);
        let cursorId: string | undefined = startNode.directProviderId;
        let batchAncestorId: string | undefined;
        while (cursorId && !seen.has(cursorId)) {
            seen.add(cursorId);
            if (batchIds.has(cursorId)) {
                batchAncestorId = cursorId;
                break;
            }
            cursorId = nodes.get(cursorId)?.directProviderId;
        }

        if (batchAncestorId) {
            const ancestorKey = `${dependent.watcher}:${batchAncestorId}`;
            const dependentKey = keyOf(dependent);
            dependentsOf.get(ancestorKey)!.push(dependentKey);
            inDegree.set(dependentKey, (inDegree.get(dependentKey) ?? 0) + 1);
            // Record the direct live provider ID so Wave 2+ resolves against
            // either the batch provider's new ID or the cascaded intermediate's
            // new ID populated via onContainerReplaced.
            dependentToProvider.set(dependent.id, startNode.directProviderId);
            dependentMeta.set(dependent.id, {
                providerId: startNode.directProviderId,
                providerName: startNode.directProviderName || '',
                currentNetworkMode: startNode.networkMode,
            });
        }
    }

    const waves: Container[][] = [];
    const remaining = new Set<string>(containers.map(keyOf));

    while (remaining.size > 0) {
        const readyKeys = containers
            .map(keyOf)
            .filter(
                (key) => remaining.has(key) && (inDegree.get(key) ?? 0) === 0,
            );

        if (readyKeys.length === 0) {
            // Cycle detected: emit remaining containers in deterministic order
            const cycleWave = containers.filter((c) => remaining.has(keyOf(c)));
            waves.push(cycleWave);
            break;
        }

        waves.push(readyKeys.map((key) => batchByWatcherAndId.get(key)!));
        for (const key of readyKeys) {
            remaining.delete(key);
            for (const depKey of dependentsOf.get(key) || []) {
                inDegree.set(
                    depKey,
                    Math.max(0, (inDegree.get(depKey) ?? 0) - 1),
                );
            }
        }
    }

    return { waves, dependentToProvider, dependentMeta };
}
