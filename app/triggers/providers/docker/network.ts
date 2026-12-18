import path from 'path';
import Dockerode from 'dockerode';
import { Logger } from 'pino';

export interface EndpointSettingsWithLinkLocal
    extends Dockerode.EndpointSettings {
    LinkLocalIPs?: string[];
}

export interface MultiNetworkFallbackPlan {
    primaryNetwork: string;
    primaryEndpointConfig: Dockerode.EndpointSettings;
    secondaryNetworks: Array<{
        networkName: string;
        endpointConfig: Dockerode.EndpointSettings;
    }>;
}

export interface MultiNetworkFallbackOptions {
    multinetworkfallback?: boolean;
    cleanupOnFailure?: boolean;
    createContainer?: (
        options: Dockerode.ContainerCreateOptions,
    ) => Promise<Dockerode.Container>;
}

export interface TlsCertFiles {
    cafile?: string;
    certfile?: string;
    keyfile?: string;
}

export interface HelperNetworkAndHostConfig {
    HostConfig: Dockerode.HostConfig;
    NetworkingConfig?: {
        EndpointsConfig: Dockerode.EndpointsConfig;
    };
}

interface ParsedBind {
    source: string;
    destination: string;
}

/**
 * Return the IPv4 address of an endpoint as reported by inspect (live address first, then the IPAM request).
 */
export function getEndpointIPv4Address(
    endpointConfig?: Dockerode.EndpointSettings | null,
): string | undefined {
    if (!endpointConfig) {
        return undefined;
    }
    return (
        endpointConfig.IPAddress ||
        endpointConfig.IPAMConfig?.IPv4Address ||
        undefined
    );
}

/**
 * Tell whether a MAC address is the one Docker derives from an IPv4 address (02:42:<ip as 4 hex bytes>).
 *
 * Docker generates the MAC of every bridge/macvlan/ipvlan endpoint from the IPv4 address it assigns,
 * so a MAC equal to that derivation was not chosen by the user: it belongs to the address, not to the
 * container. Returns false when either value is missing or malformed (unknown => keep whatever is there).
 */
export function isDockerGeneratedMacAddress(
    macAddress?: string | null,
    ipv4Address?: string | null,
): boolean {
    if (!macAddress || !ipv4Address) {
        return false;
    }
    const octets = ipv4Address.trim().split('.');
    if (
        octets.length !== 4 ||
        octets.some((octet) => !/^\d{1,3}$/.test(octet) || Number(octet) > 255)
    ) {
        return false;
    }
    const derived = `02:42:${octets
        .map((octet) => Number(octet).toString(16).padStart(2, '0'))
        .join(':')}`;
    return macAddress.trim().toLowerCase() === derived;
}

/**
 * Forward a MAC address only if the user configured it.
 *
 * When recreating a container, the replacement gets a fresh IP (the current container still holds its address
 * while the new one is created), so forwarding the current, Docker-generated MAC pins the new container to a MAC
 * that belongs to another address. Whichever container is later assigned that address derives the same MAC and
 * the two then share it on the bridge, which misdelivers frames ("No route to host", 502s). See #1461.
 */
export function shouldForwardMacAddress(
    macAddress?: string | null,
    ipv4Address?: string | null,
): boolean {
    return (
        !!macAddress && !isDockerGeneratedMacAddress(macAddress, ipv4Address)
    );
}

/**
 * Sanitize endpoint config so it can be reused on create/connect calls.
 */
export function sanitizeEndpointConfig(
    endpointConfig: Dockerode.EndpointSettings | undefined,
    currentContainerId: string | undefined,
): Dockerode.EndpointSettings {
    if (!endpointConfig) {
        return {};
    }
    const sourceEndpoint = endpointConfig as EndpointSettingsWithLinkLocal;
    const sanitized: EndpointSettingsWithLinkLocal = {};

    if (sourceEndpoint.IPAMConfig) {
        sanitized.IPAMConfig = sourceEndpoint.IPAMConfig;
    }
    if (sourceEndpoint.Links && sourceEndpoint.Links.length > 0) {
        sanitized.Links = sourceEndpoint.Links;
    }
    if (sourceEndpoint.DriverOpts) {
        sanitized.DriverOpts = sourceEndpoint.DriverOpts;
    }
    // Only a user-configured MAC is reusable; a Docker-generated one belongs to the old IP (#1461)
    if (
        shouldForwardMacAddress(
            sourceEndpoint.MacAddress,
            getEndpointIPv4Address(sourceEndpoint),
        )
    ) {
        sanitized.MacAddress = sourceEndpoint.MacAddress;
    }
    if (sourceEndpoint.LinkLocalIPs && sourceEndpoint.LinkLocalIPs.length > 0) {
        sanitized.LinkLocalIPs = sourceEndpoint.LinkLocalIPs;
    }
    if (sourceEndpoint.Aliases && sourceEndpoint.Aliases.length > 0) {
        sanitized.Aliases = sourceEndpoint.Aliases.filter(
            (alias: string) =>
                !(
                    alias &&
                    ((currentContainerId &&
                        currentContainerId.startsWith(alias)) ||
                        /^[a-f0-9]{12,64}$/i.test(alias))
                ),
        );
    }

    return sanitized;
}

/**
 * Sanitize endpoint config for a concurrent helper container so it never
 * collides with the running container's IP, MAC, link-local IPs, or aliases.
 */
export function sanitizeHelperEndpointConfig(
    endpointConfig: Dockerode.EndpointSettings | undefined,
    currentContainerId: string | undefined,
): Dockerode.EndpointSettings {
    const sanitized = sanitizeEndpointConfig(
        endpointConfig,
        currentContainerId,
    ) as EndpointSettingsWithLinkLocal;
    delete sanitized.IPAMConfig;
    delete sanitized.MacAddress;
    delete sanitized.LinkLocalIPs;
    delete sanitized.Aliases;
    return sanitized;
}

/**
 * Build fallback plan for multi-network containers.
 */
export function buildMultiNetworkFallbackPlan(
    containerToCreate: Dockerode.ContainerCreateOptions,
    currentContainerId: string | undefined,
): MultiNetworkFallbackPlan | null {
    const endpointsConfig =
        containerToCreate?.NetworkingConfig?.EndpointsConfig;
    if (!endpointsConfig) {
        return null;
    }
    const networkNames = Object.keys(endpointsConfig);
    if (networkNames.length <= 1) {
        return null;
    }

    const sanitizedEndpoints: Record<string, Dockerode.EndpointSettings> = {};
    networkNames.forEach((networkName) => {
        sanitizedEndpoints[networkName] = sanitizeEndpointConfig(
            endpointsConfig[networkName],
            currentContainerId,
        );
    });

    const networkMode = containerToCreate?.HostConfig?.NetworkMode;
    let primaryNetwork: string;
    if (
        networkMode &&
        Object.prototype.hasOwnProperty.call(sanitizedEndpoints, networkMode)
    ) {
        primaryNetwork = networkMode;
    } else if (
        networkMode === 'default' &&
        Object.prototype.hasOwnProperty.call(sanitizedEndpoints, 'bridge')
    ) {
        primaryNetwork = 'bridge';
    } else {
        primaryNetwork = networkNames[0];
    }

    return {
        primaryNetwork,
        primaryEndpointConfig: sanitizedEndpoints[primaryNetwork],
        secondaryNetworks: networkNames
            .filter((networkName) => networkName !== primaryNetwork)
            .map((networkName) => ({
                networkName,
                endpointConfig: sanitizedEndpoints[networkName],
            })),
    };
}

/**
 * Create a container and fall back to sequential network attach for daemon/API combinations
 * that reject multiple endpoints in createContainer.
 */
export async function createContainerWithMultiNetworkFallback(
    dockerApi: Dockerode,
    containerToCreate: Dockerode.ContainerCreateOptions,
    currentContainerSpec: Partial<Dockerode.ContainerInspectInfo> | undefined,
    containerName: string,
    logContainer: Logger,
    options: MultiNetworkFallbackOptions = {},
): Promise<Dockerode.Container> {
    const createFn =
        options.createContainer ??
        ((createOptions: Dockerode.ContainerCreateOptions) =>
            dockerApi.createContainer(createOptions));
    const multinetworkfallback = options.multinetworkfallback === true;
    const cleanupOnFailure = options.cleanupOnFailure === true;

    try {
        return await createFn(containerToCreate);
    } catch (createError: unknown) {
        if (
            !multinetworkfallback ||
            !(
                createError instanceof Error &&
                createError.message
                    .toLowerCase()
                    .includes('cannot be connected to network endpoints')
            )
        ) {
            throw createError;
        }

        logContainer.info(
            `create-primary: failed for ${containerName} on multiple networks, trying fallback with sequential network attach...`,
        );
        const fallbackPlan = buildMultiNetworkFallbackPlan(
            containerToCreate,
            currentContainerSpec?.Id,
        );
        if (!fallbackPlan) {
            throw createError;
        }

        logContainer.warn(
            `create-primary: retry create for ${containerName} on network ${fallbackPlan.primaryNetwork} after multi-network create failure`,
        );

        const networkMode = containerToCreate?.HostConfig?.NetworkMode;
        const hasBridge = Object.prototype.hasOwnProperty.call(
            containerToCreate?.NetworkingConfig?.EndpointsConfig ?? {},
            'bridge',
        );
        const primaryHostConfig =
            networkMode === 'default' && !hasBridge
                ? {
                      ...containerToCreate.HostConfig,
                      NetworkMode: fallbackPlan.primaryNetwork,
                  }
                : containerToCreate.HostConfig;

        const containerToCreatePrimary: Dockerode.ContainerCreateOptions = {
            ...containerToCreate,
            ...(primaryHostConfig ? { HostConfig: primaryHostConfig } : {}),
            NetworkingConfig: {
                EndpointsConfig: {
                    [fallbackPlan.primaryNetwork]:
                        fallbackPlan.primaryEndpointConfig,
                },
            },
        };

        let newContainer: Dockerode.Container;
        try {
            newContainer = await createFn(containerToCreatePrimary);
        } catch (primaryCreateError: unknown) {
            const msg =
                primaryCreateError instanceof Error
                    ? primaryCreateError.message
                    : String(primaryCreateError);
            logContainer.warn(
                `create-primary: failed for ${containerName} (${msg})`,
            );
            throw primaryCreateError;
        }

        const newContainerIdOrName = newContainer.id || containerName;
        for (const secondaryNetwork of fallbackPlan.secondaryNetworks) {
            const { networkName, endpointConfig } = secondaryNetwork;
            logContainer.info(
                `connect-secondary:${networkName}: attach ${containerName}`,
            );
            try {
                const network = dockerApi.getNetwork(networkName);
                await network.connect({
                    Container: newContainerIdOrName,
                    EndpointConfig: endpointConfig,
                });
            } catch (connectError: unknown) {
                const msg =
                    connectError instanceof Error
                        ? connectError.message
                        : String(connectError);
                logContainer.warn(
                    `connect-secondary:${networkName}: failed for ${containerName} (${msg})`,
                );
                if (
                    cleanupOnFailure &&
                    typeof newContainer?.remove === 'function'
                ) {
                    try {
                        await newContainer.remove({ force: true });
                    } catch (cleanupError: unknown) {
                        const cleanupMsg =
                            cleanupError instanceof Error
                                ? cleanupError.message
                                : String(cleanupError);
                        logContainer.warn(
                            `Unable to clean up partially created container ${containerName} (${cleanupMsg})`,
                        );
                    }
                }
                throw connectError;
            }
        }

        return newContainer;
    }
}

function isSharedOrIsolatedNetworkMode(networkMode?: string): boolean {
    if (!networkMode) {
        return false;
    }
    return (
        networkMode === 'none' ||
        networkMode.startsWith('container:') ||
        networkMode.startsWith('service:')
    );
}

function isNonEndpointNetworkMode(networkMode?: string): boolean {
    return networkMode === 'host' || isSharedOrIsolatedNetworkMode(networkMode);
}

/**
 * Inherit network mode, resolver settings, and sanitized network endpoints onto
 * the self-update helper container when reaching Docker over a remote host or socket proxy.
 */
export function buildHelperNetworkAndHostConfig(
    currentContainerSpec: Partial<Dockerode.ContainerInspectInfo> | undefined,
    helperHostConfig: Dockerode.HostConfig,
): HelperNetworkAndHostConfig {
    const sourceHostConfig = currentContainerSpec?.HostConfig;
    const networkMode = sourceHostConfig?.NetworkMode;
    const hostConfig: Dockerode.HostConfig = { ...helperHostConfig };

    if (networkMode !== undefined) {
        hostConfig.NetworkMode = networkMode;
    }

    if (!isSharedOrIsolatedNetworkMode(networkMode) && sourceHostConfig) {
        if (
            Array.isArray(sourceHostConfig.ExtraHosts) &&
            sourceHostConfig.ExtraHosts.length > 0
        ) {
            hostConfig.ExtraHosts = [...sourceHostConfig.ExtraHosts];
        }
        if (
            Array.isArray(sourceHostConfig.Dns) &&
            sourceHostConfig.Dns.length > 0
        ) {
            hostConfig.Dns = [...sourceHostConfig.Dns];
        }
        if (
            Array.isArray(sourceHostConfig.DnsOptions) &&
            sourceHostConfig.DnsOptions.length > 0
        ) {
            hostConfig.DnsOptions = [...sourceHostConfig.DnsOptions];
        }
        if (
            Array.isArray(sourceHostConfig.DnsSearch) &&
            sourceHostConfig.DnsSearch.length > 0
        ) {
            hostConfig.DnsSearch = [...sourceHostConfig.DnsSearch];
        }
    }

    const networks = currentContainerSpec?.NetworkSettings?.Networks;
    const networkEntries =
        !isNonEndpointNetworkMode(networkMode) && networks
            ? Object.entries(networks)
            : [];

    if (networkEntries.length > 0) {
        const endpointsConfig: Dockerode.EndpointsConfig = {};
        for (const [networkName, endpointConfig] of networkEntries) {
            endpointsConfig[networkName] = sanitizeHelperEndpointConfig(
                endpointConfig,
                currentContainerSpec?.Id,
            );
        }
        return {
            HostConfig: hostConfig,
            NetworkingConfig: {
                EndpointsConfig: endpointsConfig,
            },
        };
    }

    return { HostConfig: hostConfig };
}

function normalizeContainerPath(filePath: string): string {
    const normalized = path.posix.normalize(filePath);
    return normalized.length > 1 && normalized.endsWith('/')
        ? normalized.slice(0, -1)
        : normalized;
}

function isContainerPathPrefixMatch(
    containerFilePath: string,
    mountDestination: string,
): boolean {
    if (mountDestination === '/') {
        return containerFilePath.startsWith('/');
    }
    return (
        containerFilePath === mountDestination ||
        containerFilePath.startsWith(`${mountDestination}/`)
    );
}

function findLongestPrefixMatch<T>(
    items: T[],
    getDestination: (item: T) => string | undefined,
    normalizedFilePath: string,
): { item: T; destination: string } | undefined {
    let bestMatch: { item: T; destination: string } | undefined;

    for (const item of items) {
        const rawDestination = getDestination(item);
        if (!rawDestination) {
            continue;
        }
        const normalizedDestination = normalizeContainerPath(rawDestination);
        if (
            isContainerPathPrefixMatch(
                normalizedFilePath,
                normalizedDestination,
            ) &&
            (!bestMatch ||
                normalizedDestination.length > bestMatch.destination.length)
        ) {
            bestMatch = { item, destination: normalizedDestination };
        }
    }

    return bestMatch;
}

function parseBindString(bind: string): ParsedBind | undefined {
    if (typeof bind !== 'string' || !bind) {
        return undefined;
    }

    if (/^[A-Za-z]:[\\/]/.test(bind)) {
        const separatorIndex = bind.indexOf(':', 2);
        if (separatorIndex === -1) {
            return undefined;
        }
        const source = bind.slice(0, separatorIndex);
        const remainder = bind.slice(separatorIndex + 1);
        const optionSeparatorIndex = remainder.indexOf(':');
        const destination =
            optionSeparatorIndex === -1
                ? remainder
                : remainder.slice(0, optionSeparatorIndex);
        return source && destination ? { source, destination } : undefined;
    }

    const parts = bind.split(':');
    if (parts.length < 2 || !parts[0] || !parts[1]) {
        return undefined;
    }
    return {
        source: parts[0],
        destination: parts[1],
    };
}

/**
 * Resolve deduplicated read-only (`:ro`) binds for mTLS certificate files
 * from the running container's mounts (`Mounts` -> `HostConfig.Mounts` -> `HostConfig.Binds`).
 */
export function resolveTlsCertBinds(
    currentContainerSpec: Partial<Dockerode.ContainerInspectInfo> | undefined,
    tlsFiles: TlsCertFiles,
    log: Logger,
): string[] {
    const filePaths = [
        tlsFiles.cafile,
        tlsFiles.certfile,
        tlsFiles.keyfile,
    ].filter((filePath): filePath is string => Boolean(filePath));

    if (filePaths.length === 0) {
        return [];
    }

    const inspectMounts = currentContainerSpec?.Mounts ?? [];
    const hostConfigMounts = currentContainerSpec?.HostConfig?.Mounts ?? [];
    const parsedBinds = (currentContainerSpec?.HostConfig?.Binds ?? [])
        .map(parseBindString)
        .filter((parsed): parsed is ParsedBind => Boolean(parsed));

    const resolvedBinds = new Set<string>();

    for (const filePath of filePaths) {
        const normalizedFilePath = normalizeContainerPath(filePath);

        const inspectMatch = findLongestPrefixMatch(
            inspectMounts,
            (mount) => mount.Destination,
            normalizedFilePath,
        );
        if (inspectMatch) {
            const mount = inspectMatch.item;
            if (mount.Type === 'tmpfs') {
                log.warn(
                    `Self-update TLS file ${filePath} resides on a tmpfs mount (${inspectMatch.destination}) and cannot be bind-mounted into the helper container`,
                );
                continue;
            }
            const source =
                mount.Type === 'volume'
                    ? mount.Name || mount.Source
                    : mount.Source;
            if (
                source &&
                (!mount.Type ||
                    mount.Type === 'bind' ||
                    mount.Type === 'volume')
            ) {
                resolvedBinds.add(`${source}:${inspectMatch.destination}:ro`);
            }
            continue;
        }

        const hostMountMatch = findLongestPrefixMatch(
            hostConfigMounts,
            (mount) => mount.Target,
            normalizedFilePath,
        );
        if (hostMountMatch) {
            const mount = hostMountMatch.item;
            if (mount.Type === 'tmpfs') {
                log.warn(
                    `Self-update TLS file ${filePath} resides on a tmpfs mount (${hostMountMatch.destination}) and cannot be bind-mounted into the helper container`,
                );
                continue;
            }
            if (
                mount.Source &&
                (!mount.Type ||
                    mount.Type === 'bind' ||
                    mount.Type === 'volume')
            ) {
                resolvedBinds.add(
                    `${mount.Source}:${hostMountMatch.destination}:ro`,
                );
            }
            continue;
        }

        const bindMatch = findLongestPrefixMatch(
            parsedBinds,
            (bind) => bind.destination,
            normalizedFilePath,
        );
        if (bindMatch) {
            resolvedBinds.add(
                `${bindMatch.item.source}:${bindMatch.destination}:ro`,
            );
        }
    }

    return Array.from(resolvedBinds);
}
