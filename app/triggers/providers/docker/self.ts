import fs from 'fs';
import Dockerode from 'dockerode';
import { Logger } from 'pino';
import { smokeTest, waitForHealthy as waitForHealthyVerdict } from './health';
import { createContainerWithMultiNetworkFallback } from './network';

/**
 * Environment variable carrying the self-update payload.
 * When set, WUD boots as a one-shot self-update helper instead of as a server.
 */
export const SELF_UPDATE_PAYLOAD_ENV = 'WUD_SELF_UPDATE_PAYLOAD';

/**
 * Environment variable allowing the user to declare the id of the container
 * WUD itself runs in. Only needed when auto-detection fails (exotic runtimes,
 * non-default data-root, ...).
 */
export const SELF_CONTAINER_ID_ENV = 'WUD_CONTAINER_ID';

/**
 * Name of the container that performs the swap. Fixed rather than unique, so
 * at most one is ever left behind; on success, the newly started WUD container
 * removes it (and prunes the previous image when configured), while on failure
 * it is kept so its logs remain available for diagnostics.
 */
export const SELF_UPDATE_HELPER_NAME = 'wud-self-update';

/**
 * Label set on the helper container when the originating trigger has `prune`
 * enabled, signaling the replacement WUD container to prune the superseded
 * image once the helper exits cleanly.
 */
export const SELF_UPDATE_PRUNE_LABEL = 'wud.selfupdate.prune';

const DEFAULT_CLEANUP_MAX_WAIT_MS = 150_000;
const DEFAULT_CLEANUP_POLL_INTERVAL_MS = 5_000;

/** Matches a full container id inside a Docker or Podman mountinfo path. */
const MOUNTINFO_CONTAINER_ID_PATTERNS = [
    /\/containers\/([0-9a-f]{64})\//i,
    /\/overlay-containers\/([0-9a-f]{64})\//i,
    /\/libpod-([0-9a-f]{64})(?:\.scope)?(?:\/|$)/i,
];

/** Matches a full container id inside `/proc/self/cgroup` (cgroup v1, v2, Docker, containerd, CRI-O, Podman). */
const CGROUP_CONTAINER_ID_PATTERNS = [
    /docker[-/]([0-9a-f]{64})(?:\.scope)?(?:\/|$|\s)/i,
    /libpod-([0-9a-f]{64})(?:\.scope)?(?:\/|$|\s)/i,
    /cri-containerd-([0-9a-f]{64})(?:\.scope)?(?:\/|$|\s)/i,
    /crio-([0-9a-f]{64})(?:\.scope)?(?:\/|$|\s)/i,
    /containerd[-/]([0-9a-f]{64})(?:\.scope)?(?:\/|$|\s)/i,
    /\/kubepods[^\n]*\/([0-9a-f]{64})(?:\.scope)?(?:\/|$|\s)/i,
];

/** Matches container runtime markers inside `/proc/self/cgroup` or `/proc/self/mountinfo`. */
const CGROUP_CONTAINER_MARKER_REGEX =
    /(docker|containerd|kubepods|libpod|podman|crio|lxc)/i;
const MOUNTINFO_CONTAINER_MARKER_REGEX =
    /(\/containers\/[0-9a-f]{64}\/|\/overlay-containers\/[0-9a-f]{64}\/|\/docker\/containers\/|\/libpod-)/i;

/** Matches a short or full container id. */
const CONTAINER_ID_REGEX = /^[0-9a-f]{12,64}$/i;

function matchFirstPattern(
    content: string,
    patterns: RegExp[],
): string | undefined {
    for (const pattern of patterns) {
        const match = content.match(pattern);
        if (match && match[1]) {
            return match[1];
        }
    }
    return undefined;
}

/**
 * Best-effort detection of whether the current WUD process is running inside
 * a container (Docker, Podman, containerd, Kubernetes, LXC).
 */
export function isRunningInContainer(
    pathExists: (filePath: string) => boolean = (filePath) =>
        fs.existsSync(filePath),
    readCgroup: () => string = () =>
        fs.readFileSync('/proc/self/cgroup', 'utf-8'),
    readMountInfo: () => string = () =>
        fs.readFileSync('/proc/self/mountinfo', 'utf-8'),
): boolean {
    try {
        if (pathExists('/.dockerenv') || pathExists('/run/.containerenv')) {
            return true;
        }
    } catch {
        // Ignore filesystem access errors
    }

    try {
        const cgroup = readCgroup();
        if (
            CGROUP_CONTAINER_MARKER_REGEX.test(cgroup) ||
            Boolean(matchFirstPattern(cgroup, CGROUP_CONTAINER_ID_PATTERNS))
        ) {
            return true;
        }
    } catch {
        // /proc/self/cgroup not available
    }

    try {
        const mountInfo = readMountInfo();
        if (MOUNTINFO_CONTAINER_MARKER_REGEX.test(mountInfo)) {
            return true;
        }
    } catch {
        // /proc/self/mountinfo not available
    }

    return false;
}

/** Everything the helper needs to swap the WUD container. */
export interface SelfUpdatePayload {
    /** Id of the WUD container to replace. */
    containerId: string;
    /** Create options for the replacement, already pointing at the new image. */
    createOptions: Dockerode.ContainerCreateOptions;
    /** Docker socket to talk to (when using a local Unix socket). */
    socketPath?: string;
    /** Remote Docker host or socket-proxy hostname/IP. */
    host?: string;
    /** Remote Docker or socket-proxy port. */
    port?: number;
    /** Path inside the helper container to the TLS CA certificate. */
    cafile?: string;
    /** Path inside the helper container to the TLS client certificate. */
    certfile?: string;
    /** Path inside the helper container to the TLS client private key. */
    keyfile?: string;
    /** Whether to fall back to sequential network attachment when multi-network create fails. */
    multinetworkfallback?: boolean;
    /** How long to wait for the replacement to become healthy. */
    healthTimeoutMs: number;
}

/**
 * Build Dockerode connection options from a self-update helper payload.
 */
export function buildDockerOptionsFromPayload(
    payload: SelfUpdatePayload,
    readFile: (filePath: string) => Buffer | string = fs.readFileSync,
): Dockerode.DockerOptions {
    if (payload.host) {
        const options: Dockerode.DockerOptions = {
            host: payload.host,
        };
        if (payload.port !== undefined) {
            options.port = payload.port;
        }
        if (payload.cafile) {
            options.ca = readFile(payload.cafile);
        }
        if (payload.certfile) {
            options.cert = readFile(payload.certfile);
        }
        if (payload.keyfile) {
            options.key = readFile(payload.keyfile);
        }
        return options;
    }
    if (payload.socketPath) {
        return { socketPath: payload.socketPath };
    }
    throw new Error(
        'Invalid self-update payload: missing both host and socketPath',
    );
}

/**
 * Resolve the id of the container WUD is running in.
 *
 * Three strategies, most reliable first:
 *  1. `WUD_CONTAINER_ID`, when the user declared it explicitly.
 *  2. `/proc/self/mountinfo`. Docker bind-mounts /etc/hostname, /etc/hosts and
 *     /etc/resolv.conf from `<data-root>/containers/<id>/`, so the id is there.
 *  3. `HOSTNAME`, but only when it still resolves to a live container whose id
 *     it actually prefixes.
 *
 * Strategy 3 is deliberately verified rather than trusted: the docker trigger
 * clones `Config.Hostname` onto replacement containers, so a container WUD has
 * already recreated keeps the *previous* container's id as its hostname. Taking
 * that at face value would mean mistaking another container for ourselves.
 *
 * @returns the container id, or undefined when WUD is not running in a container
 *          (or the runtime does not expose it).
 */
export async function getSelfContainerId(
    dockerApi: Dockerode,
    log: Logger,
    env: NodeJS.ProcessEnv = process.env,
    readMountInfo: () => string = () =>
        fs.readFileSync('/proc/self/mountinfo', 'utf-8'),
    readCgroup: () => string = () =>
        fs.readFileSync('/proc/self/cgroup', 'utf-8'),
): Promise<string | undefined> {
    const declared = env[SELF_CONTAINER_ID_ENV];
    if (declared) {
        if (CONTAINER_ID_REGEX.test(declared)) {
            log.debug(`Self container id declared as ${declared}`);
            return declared;
        }
        log.warn(
            `${SELF_CONTAINER_ID_ENV} is not a valid container id (${declared}); ignoring it`,
        );
    }

    try {
        const mountInfo = readMountInfo();
        const mountMatch = matchFirstPattern(
            mountInfo,
            MOUNTINFO_CONTAINER_ID_PATTERNS,
        );
        if (mountMatch) {
            log.debug(
                `Self container id resolved from mountinfo (${mountMatch})`,
            );
            return mountMatch;
        }
    } catch {
        // Not running in a container, or /proc is not available.
    }

    try {
        const cgroup = readCgroup();
        const cgroupMatch = matchFirstPattern(
            cgroup,
            CGROUP_CONTAINER_ID_PATTERNS,
        );
        if (cgroupMatch) {
            log.debug(
                `Self container id resolved from cgroup (${cgroupMatch})`,
            );
            return cgroupMatch;
        }
    } catch {
        // /proc/self/cgroup is not available.
    }

    const hostname = env.HOSTNAME;
    if (hostname && CONTAINER_ID_REGEX.test(hostname)) {
        try {
            const inspect = await dockerApi.getContainer(hostname).inspect();
            if (inspect.Id.startsWith(hostname)) {
                log.debug(
                    `Self container id resolved from hostname (${hostname})`,
                );
                return inspect.Id;
            }
        } catch {
            // Stale hostname (cloned from a container that no longer exists).
        }
    }

    log.debug('Unable to resolve the id of the container WUD runs in');
    return undefined;
}

/**
 * Whether the given container is the one WUD itself runs in.
 */
export function isSelfContainer(
    containerId: string | undefined,
    selfContainerId: string | undefined,
): boolean {
    if (!containerId || !selfContainerId) {
        return false;
    }
    return (
        containerId === selfContainerId ||
        containerId.startsWith(selfContainerId) ||
        selfContainerId.startsWith(containerId)
    );
}

/**
 * Name given to the replacement container while the swap is in flight.
 */
export function buildTemporaryName(containerName: string): string {
    return `${containerName}-wud-self-update-${Date.now()}`;
}

/**
 * Wait until the replacement looks good.
 *
 * With a healthcheck, wait for `healthy`. Without one, the best available
 * signal is that the container is still running after a short settle time.
 *
 * Delegates the health evaluation to `health.ts` and preserves the historical
 * boolean contract of the self-update flow (`no-healthcheck` maps to a bounded
 * settle instead of a full-window wait).
 */
export async function waitForHealthy(
    container: Dockerode.Container,
    healthTimeoutMs: number,
    log: Logger,
): Promise<boolean> {
    const verdict = await waitForHealthyVerdict(
        container,
        { window: healthTimeoutMs, interval: 1000 },
        log,
    );

    if (verdict === 'healthy') {
        return true;
    }

    if (verdict === 'no-healthcheck') {
        // No healthcheck to rely on; give it a moment and confirm it stayed up.
        const settled = await smokeTest(
            container,
            { grace: Math.min(5000, healthTimeoutMs), interval: 1000 },
            log,
        );
        return settled === 'healthy';
    }

    return false;
}

/**
 * Replace the WUD container with a new one.
 *
 * Runs inside a short-lived helper container, because the process performing
 * the swap cannot be the process being stopped. Modelled on the sequence
 * Portainer uses in portainer-updater: build the replacement first, stop the
 * old one, start the replacement, gate on health, and roll back to the old
 * container if anything fails.
 */
export async function runSelfUpdate(
    payload: SelfUpdatePayload,
    dockerApi: Dockerode,
    log: Logger,
): Promise<void> {
    const oldContainer = dockerApi.getContainer(payload.containerId);
    const oldInspect = await oldContainer.inspect();
    const containerName = oldInspect.Name.replace('/', '');
    const wasRunning = oldInspect.State.Running;

    const temporaryName = buildTemporaryName(containerName);
    log.info(
        `Self-update: replacing container ${containerName} (${payload.containerId})`,
    );

    // 1. Create the replacement under a temporary name, before touching the old
    //    container, so a failure here costs nothing.
    const newContainer = await createContainerWithMultiNetworkFallback(
        dockerApi,
        {
            ...payload.createOptions,
            name: temporaryName,
        },
        oldInspect,
        temporaryName,
        log,
        {
            multinetworkfallback: payload.multinetworkfallback !== false,
            cleanupOnFailure: true,
        },
    );
    log.info(`Self-update: created replacement container ${temporaryName}`);

    // Tracks whether the old container still needs to be brought back up if we
    // have to roll back. Stopping is the only thing that makes it true.
    let oldContainerStopped = false;

    const rollback = async (reason: string): Promise<never> => {
        log.warn(`Self-update failed (${reason}); rolling back`);
        try {
            await newContainer.remove({ force: true });
        } catch (e) {
            log.warn(`Self-update: unable to remove the replacement (${e})`);
        }
        if (oldContainerStopped) {
            try {
                await oldContainer.start();
                log.info(`Self-update: restarted ${containerName}`);
            } catch (e) {
                log.error(
                    `Self-update: unable to restart ${containerName} (${e}). Manual intervention required`,
                );
            }
        }
        throw new Error(`Self-update failed: ${reason}`);
    };

    // 2. Stop the old container. This is the step that kills WUD when the swap
    //    is attempted in-process; here it only stops our parent.
    if (wasRunning) {
        try {
            await oldContainer.stop();
            oldContainerStopped = true;
            log.info(`Self-update: stopped ${containerName}`);
        } catch (e) {
            return rollback(`unable to stop ${containerName} (${e})`);
        }
    }

    // 3. Start the replacement.
    try {
        await newContainer.start();
        log.info(`Self-update: started ${temporaryName}`);
    } catch (e) {
        return rollback(`unable to start the replacement (${e})`);
    }

    // 4. Gate on health before destroying the old container.
    const healthy = await waitForHealthy(
        newContainer,
        payload.healthTimeoutMs,
        log,
    );
    if (!healthy) {
        return rollback('the replacement did not become healthy');
    }

    // 5. The replacement is good: drop the old container and claim its name.
    try {
        await oldContainer.remove({ force: true });
        log.info(`Self-update: removed the previous ${containerName}`);
    } catch (e) {
        log.warn(`Self-update: unable to remove the previous container (${e})`);
    }

    try {
        await newContainer.rename({ name: containerName });
        log.info(`Self-update: renamed the replacement to ${containerName}`);
    } catch (e) {
        log.warn(
            `Self-update: unable to rename the replacement to ${containerName} (${e}). ` +
                `It is running as ${temporaryName}`,
        );
    }

    log.info(`Self-update: ${containerName} updated successfully`);
}

/**
 * Read the payload injected into the helper container, if any.
 */
export function readSelfUpdatePayload(
    env: NodeJS.ProcessEnv = process.env,
): SelfUpdatePayload | undefined {
    const raw = env[SELF_UPDATE_PAYLOAD_ENV];
    if (!raw) {
        return undefined;
    }
    return JSON.parse(raw) as SelfUpdatePayload;
}

export interface CleanupSelfUpdateHelperOptions {
    /** Whether to also prune the old WUD image after removing the helper container. */
    prune?: boolean;
    /** Maximum time to wait for an in-flight helper container to exit (ms). */
    maxWaitMs?: number;
    /** Poll interval while waiting for an in-flight helper container to exit (ms). */
    pollIntervalMs?: number;
    /** Optional self container id (to avoid attempting to remove the active WUD image). */
    selfContainerId?: string;
}

function sleepUnref(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
    });
}

function isHelperStillActive(
    state?: Dockerode.ContainerInspectInfo['State'],
): boolean {
    if (!state) {
        return false;
    }
    return (
        state.Running === true ||
        state.Status === 'created' ||
        state.Status === 'restarting'
    );
}

/**
 * Clean up a completed `wud-self-update` helper container after a successful
 * self-update, and optionally prune the superseded WUD image.
 *
 * - If the helper is still running (e.g. waiting for this container's health
 *   check and finishing the old-container removal/rename), polls until it
 *   exits or `maxWaitMs` elapses without ever interrupting it.
 * - If the helper exited with a non-zero status code, leaves it untouched so
 *   its logs remain available via `docker logs wud-self-update`.
 * - If the helper exited with status code 0, removes the helper container and
 *   prunes its image when `prune` is enabled (either via options or via the
 *   `wud.selfupdate.prune=true` label on the helper).
 *
 * @returns true when the helper container was removed, false otherwise.
 */
export async function cleanupSelfUpdateHelper(
    dockerApi: Dockerode,
    log: Logger,
    options: CleanupSelfUpdateHelperOptions = {},
): Promise<boolean> {
    const helperContainer = dockerApi.getContainer(SELF_UPDATE_HELPER_NAME);
    const maxWaitMs = options.maxWaitMs ?? DEFAULT_CLEANUP_MAX_WAIT_MS;
    const pollIntervalMs = Math.max(
        1,
        options.pollIntervalMs ?? DEFAULT_CLEANUP_POLL_INTERVAL_MS,
    );

    let inspect: Dockerode.ContainerInspectInfo;
    try {
        inspect = await helperContainer.inspect();
    } catch {
        // No helper container present (404) or inaccessible.
        return false;
    }

    const deadline = Date.now() + maxWaitMs;
    while (isHelperStillActive(inspect.State)) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
            log.debug(
                `Self-update helper ${SELF_UPDATE_HELPER_NAME} is still active after ${maxWaitMs}ms; skipping cleanup`,
            );
            return false;
        }
        await sleepUnref(Math.min(pollIntervalMs, remainingMs));
        try {
            inspect = await helperContainer.inspect();
        } catch {
            // Helper was removed externally while waiting.
            return false;
        }
    }

    const exitCode = inspect.State?.ExitCode;
    if (exitCode !== 0) {
        log.info(
            `Keeping ${SELF_UPDATE_HELPER_NAME} container for diagnostics (exit code ${exitCode ?? 'unknown'})`,
        );
        return false;
    }

    const oldImageId = inspect.Image;
    const shouldPrune =
        options.prune === true ||
        inspect.Config?.Labels?.[SELF_UPDATE_PRUNE_LABEL] === 'true';

    try {
        await helperContainer.remove({ force: true, v: true });
        log.info(
            `Removed completed self-update helper container ${SELF_UPDATE_HELPER_NAME}`,
        );
    } catch (e: unknown) {
        log.warn(
            `Unable to remove completed self-update helper container ${SELF_UPDATE_HELPER_NAME} (${e instanceof Error ? e.message : e})`,
        );
        return false;
    }

    if (shouldPrune && oldImageId) {
        const selfId =
            options.selfContainerId ??
            (await getSelfContainerId(dockerApi, log));
        if (selfId) {
            try {
                const selfInspect = await dockerApi
                    .getContainer(selfId)
                    .inspect();
                if (selfInspect.Image === oldImageId) {
                    log.debug(
                        `Skipping prune of self-update image ${oldImageId} because it is in use by the running WUD container`,
                    );
                    return true;
                }
            } catch {
                // Best-effort check; Docker will still reject removing an in-use image.
            }
        }

        try {
            await dockerApi.getImage(oldImageId).remove();
            log.info(`Pruned previous self-update image ${oldImageId}`);
        } catch (e: unknown) {
            const statusCode =
                typeof e === 'object' && e !== null && 'statusCode' in e
                    ? (e as { statusCode?: number }).statusCode
                    : undefined;
            if (statusCode === 404) {
                log.debug(
                    `Previous self-update image ${oldImageId} was already removed`,
                );
            } else {
                log.warn(
                    `Unable to prune previous self-update image ${oldImageId} (${e instanceof Error ? e.message : e})`,
                );
            }
        }
    }

    return true;
}
