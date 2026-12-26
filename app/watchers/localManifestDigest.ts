import { isAxiosError } from 'axios';
import { isHttpError } from '../http/client';
import type { Logger } from 'pino';
import type {
    Container,
    ContainerImage,
    ContainerResult,
} from '../model/container';
import type Registry from '../registries/Registry';
import type { RegistryManifest } from '../registries/Registry';
import { isDigest, MissingManifestError } from '../registries/imageManifest';
import { isOneshot } from '../runtime/mode';
import { getContainer } from '../store/container';
import { tagSemverSource, wudVersionSource } from '../model/versionSource';
import { resolveDigestConfig } from './imageConfig';

export interface LocalManifestDigestResult {
    resolved: boolean;
    installedDigest?: RegistryManifest;
}

export async function resolveLocalManifestDigest(
    registry: Registry,
    container: Container,
    image: ContainerImage,
    remote: RegistryManifest | undefined,
    result: ContainerResult,
    candidateTag: string | undefined,
    log: Logger,
    selectVersion: boolean | 'single-platform' = false,
): Promise<LocalManifestDigestResult> {
    const { repo } = container.image.digest;
    if (!repo) {
        return { resolved: false };
    }
    const installedMatch = remote?.installedManifestMatch;
    // Keep the installed version lookup for explicit sources with a verified
    // SHA-256 reference when the remote identity cannot supply a descriptor.
    const needsInstalledVersion =
        selectVersion &&
        isDigest(repo) &&
        installedMatch &&
        remote.digest !== repo &&
        !remote.versionTarget?.config;
    if (installedMatch && !needsInstalledVersion) {
        container.image.digest.value = remote.digest ?? repo;
        return { resolved: true, installedDigest: remote };
    }
    if (repo === remote?.indexDigest || repo === remote?.digest) {
        container.image.digest.value = remote?.digest;
        return { resolved: true, installedDigest: remote };
    }

    try {
        const local = await registry.getImageManifestDigest(
            image,
            repo,
            selectVersion,
        );
        if (local?.version === 1) {
            throw new Error(
                'incompatible manifest schema (local v1, remote v2)',
            );
        }
        if (!local?.digest) {
            throw new Error('missing platform manifest digest');
        }
        // An immutable direct manifest may be served at its requested address
        // while HEAD publishes another verified digest for comparison.
        container.image.digest.value = installedMatch
            ? (remote.digest ?? repo)
            : (local.comparisonDigest ?? local.digest);
        return { resolved: true, installedDigest: local };
    } catch (error: unknown) {
        // The extra request was only for selected metadata. Digest equality
        // was already verified by the remote manifest response.
        if (installedMatch) {
            log.debug('Cannot verify installed image manifest metadata');
            container.image.digest.value = remote.digest ?? repo;
            return { resolved: true, installedDigest: remote };
        }
        // Preserve the fallback for a missing immutable manifest, not for a
        // 404 during authentication or while resolving one of its child manifests.
        if (
            (error instanceof MissingManifestError && error.digest === repo) ||
            (isHttpError(error) &&
                error.status === 404 &&
                error.url ===
                    `${image.registry.url}/${image.name}/manifests/${repo}`) ||
            (isAxiosError(error) &&
                error.response?.status === 404 &&
                error.config?.method?.toLowerCase() === 'get' &&
                error.config.url ===
                    `${image.registry.url}/${image.name}/manifests/${repo}`)
        ) {
            container.image.digest.value = repo;
            return { resolved: true, installedDigest: remote };
        }

        delete container.image.digest.value;
        const detail = error instanceof Error ? error.message : String(error);
        const message = `Failed to resolve local manifest digest ${repo} (${detail})`;
        log.warn(message);
        // Keep an independently resolved tag update actionable. The digest
        // failure is logged, but a container error would also block tag triggers.
        if (
            candidateTag &&
            container.labels?.[wudVersionSource] === tagSemverSource
        ) {
            await resolveDigestConfig({
                registryProvider: registry,
                container,
                imageToGetDigestFrom: image,
                remoteDigest: remote,
                result,
                logContainer: log,
            });
        }
        if (!candidateTag) {
            container.error = { message };
            // Keep an already-detected remote identity, not a local comparison.
            // SQLite carries detectedAt across errors only for the same tag and digest.
            const detected =
                result.digest &&
                container.delay &&
                container.delayFrom === 'detected' &&
                !isOneshot()
                    ? getContainer(container.id)?.result
                    : undefined;
            if (
                !detected?.detectedAt ||
                detected.tag !== result.tag ||
                detected.digest !== result.digest
            ) {
                delete result.digest;
            }
            delete result.indexDigest;
            delete result.created;
        }
        return { resolved: false };
    }
}
