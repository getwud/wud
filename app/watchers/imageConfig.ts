import { Container, ContainerImage, ContainerResult } from '../model/container';
import { Registry, RegistryManifest } from '../registries/Registry';
import {
    isImageVersion,
    isVersionSource,
    wudVersionSource,
} from '../model/versionSource';
import { isDigest, matchesPlatform } from '../registries/imageManifest';
import { isOneshot } from '../runtime/mode';
import * as storeContainer from '../store/container';

export async function resolveAndCacheImageConfig(
    registryProvider: Registry,
    container: Container,
    image: ContainerImage,
    manifestDigest: string,
    configDigest: string | undefined,
    result: ContainerResult,
    isMatchCached: (prev: ContainerResult) => boolean,
    logContainer?: { debug?: (msg: any) => void },
    target?: RegistryManifest['versionTarget'],
): Promise<void> {
    const source = container.labels?.[wudVersionSource];
    const previous =
        source !== undefined && isOneshot()
            ? undefined
            : storeContainer.getContainer(container.id);
    const previousResult = previous?.result;
    const previousTarget = previous?.image?.upstream ?? previous?.image;
    const sameSource = source === previous?.labels?.[wudVersionSource];
    if (
        source === undefined &&
        sameSource &&
        previousResult &&
        isMatchCached(previousResult)
    ) {
        result.created ??= previousResult.created;
        if (!result.version && previousResult.version)
            result.version = previousResult.version;
        return;
    }
    if (
        (source !== undefined || !sameSource) &&
        previousResult &&
        isDigest(manifestDigest) &&
        previousResult.digest === manifestDigest &&
        previousTarget?.name === image.name &&
        previousTarget.registry.url === image.registry.url &&
        previousTarget.registry.name === image.registry.name &&
        matchesPlatform(image, previous.image)
    ) {
        // Keep the same build's cooldown across selector changes and failed lookups.
        // Its date alone is not proof of a missing setting.
        result.created ??= previousResult.created;
        if (
            target &&
            !target.createdOnly &&
            sameSource &&
            isVersionSource(source) &&
            isImageVersion(previousResult.version)
        ) {
            result.version = previousResult.version;
            return;
        }
    }

    if (
        typeof registryProvider.getImageConfig !== 'function' ||
        (source !== undefined && !target) ||
        (source !== undefined &&
            (!isVersionSource(source) || target.createdOnly) &&
            result.created !== undefined)
    ) {
        return;
    }

    try {
        const remoteConfig =
            source === undefined
                ? await registryProvider.getImageConfig(
                      image,
                      manifestDigest,
                      configDigest,
                  )
                : await registryProvider.getImageConfig(
                      image,
                      manifestDigest,
                      configDigest,
                      { source, target },
                  );
        result.created = remoteConfig.created ?? result.created;
        if (!result.version && remoteConfig.version) {
            result.version = remoteConfig.version;
        }
    } catch (e: any) {
        if (logContainer && typeof logContainer.debug === 'function') {
            logContainer.debug(
                source === undefined
                    ? `Cannot get remote image config (${e.message})`
                    : 'Cannot verify remote image config',
            );
        }
    }
}

export interface ResolveCandidateConfigOptions {
    registryProvider: Registry;
    container: Container;
    candidateTag: string;
    candidateRemoteDigest?: RegistryManifest;
    result: ContainerResult;
    logContainer?: { debug?: (msg: any) => void };
}

export async function resolveCandidateConfig(
    options: ResolveCandidateConfigOptions,
): Promise<void> {
    const {
        registryProvider,
        container,
        candidateTag,
        candidateRemoteDigest,
        result,
        logContainer,
    } = options;

    if (result.created === undefined && candidateRemoteDigest?.created) {
        result.created = candidateRemoteDigest.created;
    }

    const selectVersion = container.labels?.[wudVersionSource] !== undefined;
    if (
        (selectVersion
            ? container.image.digest.watch && container.image.digest.repo
            : result.created !== undefined) ||
        candidateRemoteDigest?.version === 1 ||
        !candidateRemoteDigest?.digest
    ) {
        return;
    }

    const candidateImage: ContainerImage = {
        ...container.image,
        tag: {
            ...container.image.tag,
            value: candidateTag,
        },
    };

    await resolveAndCacheImageConfig(
        registryProvider,
        container,
        candidateImage,
        candidateRemoteDigest.digest,
        candidateRemoteDigest.configDigest,
        result,
        (prev) =>
            Boolean(
                (prev.digest && prev.digest === candidateRemoteDigest.digest) ||
                // Keep tag-only legacy cache rows, but never reuse metadata
                // known to belong to a different direct manifest digest.
                ((!prev.digest || !candidateRemoteDigest.configDigest) &&
                    prev.tag === candidateTag &&
                    prev.created !== undefined),
            ),
        logContainer,
        candidateRemoteDigest.versionTarget,
    );
}

export interface ResolveDigestConfigOptions {
    registryProvider: Registry;
    container: Container;
    imageToGetDigestFrom: ContainerImage;
    remoteDigest?: RegistryManifest;
    installedDigest?: RegistryManifest;
    result: ContainerResult;
    logContainer?: { debug?: (msg: any) => void };
}

export async function resolveDigestConfig(
    options: ResolveDigestConfigOptions,
): Promise<void> {
    const {
        registryProvider,
        container,
        imageToGetDigestFrom,
        remoteDigest,
        result,
        logContainer,
    } = options;

    const { image } = container;
    const source = container.labels?.[wudVersionSource];
    const installed = options.installedDigest;
    if (remoteDigest?.version === 1 || result.digest === undefined) return;
    if (image.digest?.value === result.digest) {
        if (source === undefined) return;
        if (
            (!installed || remoteDigest?.versionTarget?.createdOnly) &&
            result.tag === image.tag.value
        ) {
            if (remoteDigest?.versionTarget?.config?.digest === image.id) {
                result.version = image.version;
            }
            return;
        }
    }

    await resolveAndCacheImageConfig(
        registryProvider,
        container,
        imageToGetDigestFrom,
        result.digest,
        remoteDigest?.configDigest,
        result,
        (prev) => prev.digest === result.digest,
        logContainer,
        remoteDigest?.versionTarget,
    );

    // Orchestrators lack Docker image inspection. Only use their pinned platform manifest.
    if (
        isVersionSource(source) &&
        isDigest(image.digest.repo) &&
        installed?.digest === image.digest.repo &&
        installed.versionTarget?.config
    ) {
        if (installed.digest === result.digest) {
            image.version = result.version;
        } else if (!isImageVersion(image.version)) {
            const local: ContainerResult = {};
            await resolveAndCacheImageConfig(
                registryProvider,
                container,
                image,
                installed.digest,
                installed.configDigest,
                local,
                () => false,
                logContainer,
                installed.versionTarget,
            );
            image.version = local.version;
        }
    }
}
