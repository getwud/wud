import {
    Container,
    ContainerImage,
    ContainerResult,
    hasAnyPositiveDelay,
    resolveDelayMsForTag,
} from '../model/container';
import { wudVersionSource } from '../model/versionSource';
import {
    isNonContainerArtifactError,
    Registry,
    RegistryManifest,
    resolveCandidateTag,
    resolveUpdateCandidatesByKind,
} from '../registries/Registry';
import { resolveCandidateConfig } from './imageConfig';
import { DEFAULT_DELAY_MAX_CANDIDATES } from './Watcher';

export interface CandidateResolutionLogger {
    info: (msg: string) => void;
    warn?: (msg: string) => void;
    debug?: (msg: string) => void;
}

export interface ResolveCandidateUpdateOptions {
    registryProvider: Registry;
    container: Container;
    tagsCandidates: string[];
    result: ContainerResult;
    logContainer?: CandidateResolutionLogger;
    selectVersion?: boolean | 'single-platform';
    maxCandidates?: number;
}

export interface CandidateUpdateResolution {
    tag?: string;
    remoteDigest?: RegistryManifest;
    matured?: boolean;
}

interface ProbedCandidate {
    tag: string;
    remoteDigest?: RegistryManifest;
    created?: string;
    version?: string;
    configFetched: boolean;
    matured: boolean;
}

function isCreatedMatured(
    created: string | undefined,
    effectiveDelayMs: number,
): boolean {
    if (!created) {
        return true;
    }
    const createdMs = Date.parse(created);
    if (Number.isNaN(createdMs)) {
        return true;
    }
    return Date.now() >= createdMs + effectiveDelayMs;
}

/**
 * Resolve the update candidate tag, per-kind semver candidates, and candidate image config
 * for a container across all watchers.
 *
 * - Fast-path (`latest`, no positive delay, or `delayFrom === 'detected'`): runs the exact
 *   legacy sequence (`resolveCandidateTag` -> `resolveUpdateCandidatesByKind` -> `resolveCandidateConfig`).
 * - `matured` strategy: probes candidate tags in descending order up to `maxCandidates`,
 *   selecting the newest valid candidate whose cool-down has elapsed. Falls back to the
 *   first valid candidate when no tag has matured or when a registry error occurs after
 *   resolving the first valid candidate.
 */
export async function resolveCandidateUpdate(
    options: ResolveCandidateUpdateOptions,
): Promise<CandidateUpdateResolution> {
    const {
        registryProvider,
        container,
        tagsCandidates,
        result,
        logContainer,
        selectVersion = false,
        maxCandidates,
    } = options;

    if (tagsCandidates.length === 0) {
        return {};
    }

    const useMatured =
        container.delayStrategy === 'matured' &&
        container.delayFrom !== 'detected' &&
        hasAnyPositiveDelay(container);

    if (!useMatured) {
        const { tag: candidateTag, remoteDigest: candidateRemoteDigest } =
            await resolveCandidateTag(
                registryProvider,
                container.image,
                tagsCandidates,
                logContainer,
                selectVersion,
            );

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

        return {
            tag: candidateTag,
            remoteDigest: candidateRemoteDigest,
        };
    }

    const budgetLimit = Math.max(
        1,
        maxCandidates ?? DEFAULT_DELAY_MAX_CANDIDATES,
    );
    let remainingBudget = budgetLimit;
    const probedCache = new Map<string, ProbedCandidate | 'artifact'>();

    const probeTag = async (
        candidateTag: string,
        onManifestResolved?: (entry: ProbedCandidate) => void,
    ): Promise<ProbedCandidate | 'artifact' | 'budget-exhausted'> => {
        const cached = probedCache.get(candidateTag);
        if (cached !== undefined) {
            return cached;
        }
        if (remainingBudget <= 0) {
            return 'budget-exhausted';
        }
        remainingBudget -= 1;

        if (typeof registryProvider.getImageManifestDigest !== 'function') {
            const entry: ProbedCandidate = {
                tag: candidateTag,
                configFetched: false,
                matured: true,
            };
            probedCache.set(candidateTag, entry);
            return entry;
        }

        const candidateImage: ContainerImage = {
            ...container.image,
            tag: {
                ...container.image.tag,
                value: candidateTag,
            },
        };

        let remoteDigest: RegistryManifest;
        try {
            remoteDigest = await registryProvider.getImageManifestDigest(
                candidateImage,
                undefined,
                selectVersion,
                selectVersion ? undefined : { allowHeadCache: true },
            );
        } catch (e: unknown) {
            if (isNonContainerArtifactError(e)) {
                logContainer?.info(
                    `Candidate tag ${candidateTag} is a non-container OCI artifact, skipping`,
                );
                probedCache.set(candidateTag, 'artifact');
                return 'artifact';
            }
            throw e;
        }

        onManifestResolved?.({
            tag: candidateTag,
            remoteDigest,
            created: remoteDigest?.created,
            configFetched: false,
            matured: false,
        });

        const effectiveDelayMs = resolveDelayMsForTag(container, candidateTag);
        if (effectiveDelayMs === undefined || effectiveDelayMs <= 0) {
            const entry: ProbedCandidate = {
                tag: candidateTag,
                remoteDigest,
                created: remoteDigest?.created,
                configFetched: false,
                matured: true,
            };
            probedCache.set(candidateTag, entry);
            return entry;
        }

        let created = remoteDigest?.created;
        let version: string | undefined;
        let configFetched = false;

        if (
            created === undefined &&
            remoteDigest?.version !== 1 &&
            remoteDigest?.digest &&
            typeof registryProvider.getImageConfig === 'function'
        ) {
            const imageConfig = await registryProvider.getImageConfig(
                candidateImage,
                remoteDigest.digest,
                remoteDigest.configDigest,
                undefined,
                { allowCache: true },
            );
            created = imageConfig.created;
            version = imageConfig.version;
            configFetched = true;
        }

        const entry: ProbedCandidate = {
            tag: candidateTag,
            remoteDigest,
            created,
            version,
            configFetched,
            matured: isCreatedMatured(created, effectiveDelayMs),
        };
        probedCache.set(candidateTag, entry);
        return entry;
    };

    let firstValid: ProbedCandidate | undefined;
    let selected: ProbedCandidate | undefined;

    for (const candidateTag of tagsCandidates) {
        if (remainingBudget <= 0) {
            logContainer?.debug?.(
                `Reached cool-down candidate probe limit (${budgetLimit}) for ${container.image.name}`,
            );
            break;
        }
        try {
            const probed = await probeTag(candidateTag, (manifestEntry) => {
                if (!firstValid) {
                    firstValid = manifestEntry;
                }
            });
            if (probed === 'artifact' || probed === 'budget-exhausted') {
                continue;
            }
            if (!firstValid || firstValid.tag === probed.tag) {
                firstValid = probed;
            }
            if (probed.matured) {
                selected = probed;
                break;
            }
        } catch (e: unknown) {
            if (firstValid) {
                const message = e instanceof Error ? e.message : String(e);
                logContainer?.warn?.(
                    `Failed to probe candidate tag ${candidateTag} for matured cool-down (${message}); falling back to ${firstValid.tag}`,
                );
                break;
            }
            throw e;
        }
    }

    const chosen = selected ?? firstValid;
    if (!chosen) {
        return {};
    }

    const isMaturedSelection = Boolean(selected);

    if (container.image.tag.semver) {
        const resolveKindTags = isMaturedSelection
            ? async (kindTags: string[]): Promise<string | undefined> => {
                  for (const tag of kindTags) {
                      if (remainingBudget <= 0 && !probedCache.has(tag)) {
                          break;
                      }
                      try {
                          const probed = await probeTag(tag);
                          if (
                              probed === 'artifact' ||
                              probed === 'budget-exhausted'
                          ) {
                              continue;
                          }
                          if (probed.matured) {
                              return probed.tag;
                          }
                      } catch (e: unknown) {
                          const message =
                              e instanceof Error ? e.message : String(e);
                          logContainer?.debug?.(
                              `Failed to probe ${tag} for per-kind matured candidate (${message})`,
                          );
                          break;
                      }
                  }
                  return undefined;
              }
            : undefined;

        const candidatesByKind = await resolveUpdateCandidatesByKind(
            registryProvider,
            container,
            tagsCandidates,
            chosen.tag,
            logContainer,
            resolveKindTags,
        );
        if (Object.keys(candidatesByKind).length > 0) {
            result.candidates = candidatesByKind;
        }
    }

    result.tag = chosen.tag;
    if (chosen.remoteDigest?.digest) {
        result.digest = chosen.remoteDigest.digest;
        result.created = chosen.created ?? chosen.remoteDigest.created;
        if (chosen.remoteDigest.indexDigest) {
            result.indexDigest = chosen.remoteDigest.indexDigest;
        }
    }

    const hasVersionSource = container.labels?.[wudVersionSource] !== undefined;
    if (!hasVersionSource && chosen.version) {
        result.version = chosen.version;
    }

    if (hasVersionSource || !chosen.configFetched) {
        await resolveCandidateConfig({
            registryProvider,
            container,
            candidateTag: chosen.tag,
            candidateRemoteDigest: chosen.remoteDigest,
            result,
            logContainer,
        });
    }

    return {
        tag: chosen.tag,
        remoteDigest: chosen.remoteDigest,
        matured: isMaturedSelection,
    };
}
