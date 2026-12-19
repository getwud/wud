import { isAxiosError } from 'axios';
import type { Logger } from 'pino';
import type {
    Container,
    ContainerImage,
    ContainerResult,
} from '../model/container';
import type Registry from '../registries/Registry';
import type { RegistryManifest } from '../registries/Registry';
import { isOneshot } from '../runtime/mode';
import { getContainer } from '../store/container';

export async function resolveLocalManifestDigest(
    registry: Registry,
    container: Container,
    image: ContainerImage,
    remote: RegistryManifest | undefined,
    result: ContainerResult,
    candidateTag: string | undefined,
    log: Logger,
): Promise<boolean> {
    const { repo } = container.image.digest;
    if (repo === remote?.indexDigest || repo === remote?.digest) {
        container.image.digest.value = remote?.digest;
        return true;
    }

    try {
        const local = await registry.getImageManifestDigest(image, repo);
        if (local?.version === 1) {
            throw new Error(
                'incompatible manifest schema (local v1, remote v2)',
            );
        }
        if (!local?.digest) {
            throw new Error('missing platform manifest digest');
        }
        container.image.digest.value = local.digest;
        return true;
    } catch (error: unknown) {
        // Preserve the fallback for a missing immutable manifest, not for a
        // 404 during authentication or while resolving one of its child manifests.
        if (
            isAxiosError(error) &&
            error.response?.status === 404 &&
            error.config?.method?.toLowerCase() === 'get' &&
            error.config.url ===
                `${image.registry.url}/${image.name}/manifests/${repo}`
        ) {
            container.image.digest.value = repo;
            return true;
        }

        delete container.image.digest.value;
        const detail = error instanceof Error ? error.message : String(error);
        const message = `Failed to resolve local manifest digest ${repo} (${detail})`;
        log.warn(message);
        // Keep an independently resolved tag update actionable. The digest
        // failure is logged, but a container error would also block tag triggers.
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
        return false;
    }
}
