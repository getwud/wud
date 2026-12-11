import type { Logger } from 'pino';
import { getBaselineTag, type Container } from '../../../model/container';
import {
    parse as parseSemver,
    isGreater as isGreaterSemver,
    transform as transformTag,
    extractTagComponents,
    isPrerelease,
    interpolateTagFilter,
} from '../../../tag';
import { wudTagInclude, wudTagExclude } from './label';
import { getLookupContainer } from './upstream';

interface ContainerTagFilters {
    taginclude?: string;
    tagexclude?: string;
}

export type ContainerTagRules = Record<string, ContainerTagFilters>;

export function getContainerTagFilters(
    rules: ContainerTagRules | undefined,
    name: string | undefined,
): ContainerTagFilters | undefined {
    return rules && name && Object.hasOwn(rules, name)
        ? rules[name]
        : undefined;
}

export function resolveContainerTagFilters(
    configuredFilters: ContainerTagFilters | undefined,
    labels: Record<string, string>,
    includeTags?: string,
    excludeTags?: string,
) {
    if (!configuredFilters) {
        return {
            includeTags: includeTags === '' ? undefined : includeTags,
            excludeTags: excludeTags === '' ? undefined : excludeTags,
        };
    }

    return {
        includeTags:
            (labels[wudTagInclude] ??
                configuredFilters.taginclude ??
                includeTags) ||
            undefined,
        excludeTags:
            (labels[wudTagExclude] ??
                configuredFilters.tagexclude ??
                excludeTags) ||
            undefined,
    };
}

export function removeExcludedTagResults(
    container: Container,
    log: Logger,
): boolean {
    const result = container.result;
    if (!result || !container.image) {
        return false;
    }

    const baseline = getBaselineTag(container);
    const candidates = Object.entries(result.candidates ?? {});
    const proposedTags = [
        result.tag,
        ...candidates.map(([, tag]) => tag),
    ].filter((tag): tag is string => Boolean(tag && tag !== baseline));
    if (proposedTags.length === 0 && candidates.length === 0) {
        return false;
    }

    const eligibleTags = new Set(
        getTagCandidates(
            getLookupContainer(container),
            proposedTags,
            log,
            false,
        ),
    );
    if (
        result.tag &&
        result.tag !== baseline &&
        !eligibleTags.has(result.tag)
    ) {
        // The SQLite store takes the current result from its latest history row.
        // Saving the baseline supersedes a rejected proposal without deleting history.
        container.result = { tag: baseline };
        return true;
    }

    const eligibleCandidates = candidates.filter(([, tag]) =>
        eligibleTags.has(tag),
    );
    if (eligibleCandidates.length !== candidates.length) {
        container.result = {
            ...result,
            candidates: eligibleCandidates.length
                ? Object.fromEntries(eligibleCandidates)
                : undefined,
        };
        return true;
    }
    return false;
}

/**
 * Filter candidate tags (based on tag name).
 */
export function getTagCandidates(
    container: Container,
    tags: string[],
    logContainer: Pick<Logger, 'warn'> & Partial<Pick<Logger, 'debug'>>,
    warnOnEmpty = true,
) {
    let filteredTags = (tags || []).filter(
        (tag) => typeof tag === 'string' && tag.trim() !== '',
    );

    // Match include tag regex
    if (container.includeTags) {
        try {
            const includePattern = interpolateTagFilter(
                container.includeTags,
                container,
            );
            const includeTagsRegex = new RegExp(includePattern);
            filteredTags = filteredTags.filter((tag) =>
                includeTagsRegex.test(tag),
            );
        } catch (e: any) {
            if (logContainer && typeof logContainer.warn === 'function') {
                logContainer.warn(
                    `Invalid includeTags regex (${container.includeTags}): ${e.message}`,
                );
            }
        }
    } else {
        // If no includeTags, filter out tags starting with "sha"
        filteredTags = filteredTags.filter((tag) => !tag.startsWith('sha'));
    }

    // Match exclude tag regex
    if (container.excludeTags) {
        try {
            const excludePattern = interpolateTagFilter(
                container.excludeTags,
                container,
            );
            const excludeTagsRegex = new RegExp(excludePattern);
            filteredTags = filteredTags.filter(
                (tag) => !excludeTagsRegex.test(tag),
            );
        } catch (e: any) {
            if (logContainer && typeof logContainer.warn === 'function') {
                logContainer.warn(
                    `Invalid excludeTags regex (${container.excludeTags}): ${e.message}`,
                );
            }
        }
    }

    // Always filter out tags ending with ".sig"
    filteredTags = filteredTags.filter((tag) => !tag.endsWith('.sig'));

    // Semver image -> find higher semver tag
    if (container.image.tag.semver) {
        if (warnOnEmpty && filteredTags.length === 0) {
            logContainer.warn(
                'No tags found after filtering; check your regex filters',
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
                filteredTags = filteredTags.filter((tag) => /^\d/.test(tag));
            }

            // Exclude pre-releases if current tag is a stable release
            if (!currentComponents.isPrerelease) {
                filteredTags = filteredTags.filter((tag) => !isPrerelease(tag));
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
            if (warnOnEmpty && filteredTags.length === 0) {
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

        // Keep semver only
        filteredTags = filteredTags.filter((tag) => {
            try {
                return (
                    parseSemver(
                        transformTag(container.transformTags, tag, container),
                    ) !== null
                );
            } catch {
                return false;
            }
        });

        // Keep only tags with the same number of numeric segments (when no custom includeTags regex is specified)
        if (!container.includeTags && currentComponents.version) {
            const referenceGroups = currentComponents.version.split('.').length;

            filteredTags = filteredTags.filter((tag) => {
                const tagComp = extractTagComponents(tag);
                if (!tagComp.version) return false;
                const tagGroups = tagComp.version.split('.').length;
                return tagGroups === referenceGroups;
            });
        }

        // Keep only greater semver (strict). A tag that transforms to the
        // same version as the current one (for example a rebuild suffix stripped
        // by the transform formula) is not an upgrade and must be excluded.
        filteredTags = filteredTags.filter((tag) => {
            try {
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
            } catch (e: any) {
                if (logContainer && typeof logContainer.debug === 'function') {
                    logContainer.debug(
                        `Error comparing semver tag ${tag}: ${e.message}`,
                    );
                }
                return false;
            }
        });

        // Apply semver sort desc
        filteredTags.sort((t1, t2) => {
            try {
                const greater = isGreaterSemver(
                    transformTag(container.transformTags, t2, container),
                    transformTag(container.transformTags, t1, container),
                );
                return greater ? 1 : -1;
            } catch {
                return 0;
            }
        });
    } else {
        // Non semver tag -> do not propose any other registry tag
        filteredTags = [];
    }
    return filteredTags;
}
