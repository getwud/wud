import type { Logger } from 'pino';
import type { Container } from '../model/container';
import {
    parse as parseSemver,
    isGreater as isGreaterSemver,
    transform as transformTag,
    extractTagComponents,
    isPrerelease,
    interpolateTagFilter,
} from '../tag';

export type TagCandidateLogger = Pick<Logger, 'warn'> &
    Partial<Pick<Logger, 'debug'>>;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Filter and sort candidate tags (based on tag name).
 */
export function getTagCandidates(
    container: Container,
    tags: string[],
    logContainer: TagCandidateLogger,
    warnOnEmpty = true,
): string[] {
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
        } catch (e: unknown) {
            if (logContainer && typeof logContainer.warn === 'function') {
                logContainer.warn(
                    `Invalid includeTags regex (${container.includeTags}): ${getErrorMessage(e)}`,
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
        } catch (e: unknown) {
            if (logContainer && typeof logContainer.warn === 'function') {
                logContainer.warn(
                    `Invalid excludeTags regex (${container.excludeTags}): ${getErrorMessage(e)}`,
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
            } catch (e: unknown) {
                if (logContainer && typeof logContainer.debug === 'function') {
                    logContainer.debug(
                        `Error comparing semver tag ${tag}: ${getErrorMessage(e)}`,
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
