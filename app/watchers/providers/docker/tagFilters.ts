import type { Logger } from 'pino';
import { getBaselineTag, type Container } from '../../../model/container';
import { getTagCandidates } from '../../tagCandidates';
import { wudTagInclude, wudTagExclude } from './label';
import { getLookupContainer } from './upstream';

export { getTagCandidates } from '../../tagCandidates';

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
