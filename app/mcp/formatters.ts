import { Container, deriveForgeInfo } from '../model/container';
import {
    ContainerHistoryEntry,
    formatContainerHistoryRow,
} from '../store/container';
import * as schema from '../store/db/schema';

const GIT_COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;

export interface CompactContainer {
    id: string;
    name: string;
    displayName: string;
    status: string;
    watcher: string;
    stack?: string;
    isOfficial?: boolean;
    updateAvailable: boolean;
    isSnoozed?: boolean;
    snoozedVersion?: string;
    snoozedUntil?: number;
    isCoolingDown?: boolean;
    coolingDownUntil?: number;
    delay?: string;
    delayPatch?: string;
    delayMinor?: string;
    delayMajor?: string;
    delayFrom?: string;
    delayStrategy?: string;
    documentationUrl?: string;
    changelogUrl?: string;
    upstreamUrl?: string;
    compareUrl?: string;
    link?: string;
    includeTags?: string;
    excludeTags?: string;
    transformTags?: string;
    triggerInclude?: string;
    triggerExclude?: string;
    image: Container['image'];
    result?: Container['result'];
    updateKind: Container['updateKind'];
    error?: Container['error'];
    checkedAt?: string;
    updatedAt?: string;
    labels?: Record<string, string>;
}

export interface UpdateSummary {
    totalContainers: number;
    updatesAvailable: number;
    upToDate: number;
    snoozed: number;
    coolingDown: number;
    errors: number;
    bySemverDiff: {
        major: number;
        minor: number;
        patch: number;
        prerelease: number;
        rebuild: number;
        unknown: number;
    };
    byWatcher: Record<
        string,
        { total: number; updatesAvailable: number; errors: number }
    >;
    byStack: Record<
        string,
        { total: number; updatesAvailable: number; errors: number }
    >;
}

/**
 * Derive a deterministic Git compare URL when upstreamUrl is a supported forge repo
 * and both local and remote revisions are valid, differing Git commit SHAs.
 */
export function buildCompareUrl(container: Container): string | undefined {
    if (!container.upstreamUrl) {
        return undefined;
    }
    const localRev = container.image?.revision?.trim();
    const remoteRev = container.result?.revision?.trim();
    if (!localRev || !remoteRev) {
        return undefined;
    }
    if (localRev.toLowerCase() === remoteRev.toLowerCase()) {
        return undefined;
    }
    if (
        !GIT_COMMIT_SHA_REGEX.test(localRev) ||
        !GIT_COMMIT_SHA_REGEX.test(remoteRev)
    ) {
        return undefined;
    }
    const forgeInfo = deriveForgeInfo(container.upstreamUrl);
    if (!forgeInfo) {
        return undefined;
    }
    return forgeInfo.compareUrlTemplate(localRev, remoteRev);
}

/**
 * Format a Container into a token-efficient MCP representation.
 * Omits raw `labels` unless `includeLabels: true`.
 */
export function formatCompactContainer(
    container: Container,
    options?: { includeLabels?: boolean },
): CompactContainer {
    const compareUrl = buildCompareUrl(container);
    const compact: CompactContainer = {
        id: container.id,
        name: container.name,
        displayName: container.displayName,
        status: container.status,
        watcher: container.watcher,
        stack: container.stack,
        isOfficial: container.isOfficial,
        updateAvailable: Boolean(container.updateAvailable),
        isSnoozed: Boolean(container.isSnoozed),
        snoozedVersion: container.snoozedVersion,
        snoozedUntil: container.snoozedUntil,
        isCoolingDown: Boolean(container.isCoolingDown),
        coolingDownUntil: container.coolingDownUntil,
        delay: container.delay,
        delayPatch: container.delayPatch,
        delayMinor: container.delayMinor,
        delayMajor: container.delayMajor,
        delayFrom: container.delayFrom,
        delayStrategy: container.delayStrategy,
        documentationUrl: container.documentationUrl,
        changelogUrl: container.changelogUrl,
        upstreamUrl: container.upstreamUrl,
        compareUrl,
        link: container.link,
        includeTags: container.includeTags,
        excludeTags: container.excludeTags,
        transformTags: container.transformTags,
        triggerInclude: container.triggerInclude,
        triggerExclude: container.triggerExclude,
        image: container.image,
        result: container.result,
        updateKind: container.updateKind,
        error: container.error,
        checkedAt: container.checkedAt,
        updatedAt: container.updatedAt,
    };

    if (options?.includeLabels && container.labels) {
        compact.labels = container.labels;
    }

    return compact;
}

/**
 * Build an aggregated fleet update summary for a set of containers.
 */
export function buildUpdateSummary(containers: Container[]): UpdateSummary {
    const summary: UpdateSummary = {
        totalContainers: containers.length,
        updatesAvailable: 0,
        upToDate: 0,
        snoozed: 0,
        coolingDown: 0,
        errors: 0,
        bySemverDiff: {
            major: 0,
            minor: 0,
            patch: 0,
            prerelease: 0,
            rebuild: 0,
            unknown: 0,
        },
        byWatcher: {},
        byStack: {},
    };

    for (const container of containers) {
        const hasUpdate = Boolean(container.updateAvailable);
        const hasError = Boolean(container.error?.message);
        const isSnoozed = Boolean(container.isSnoozed);
        const isCoolingDown = Boolean(container.isCoolingDown);

        if (hasUpdate) {
            summary.updatesAvailable += 1;
            const diff = container.updateKind?.semverDiff;
            if (
                diff === 'major' ||
                diff === 'minor' ||
                diff === 'patch' ||
                diff === 'prerelease' ||
                diff === 'rebuild'
            ) {
                summary.bySemverDiff[diff] += 1;
            } else {
                summary.bySemverDiff.unknown += 1;
            }
        } else if (!hasError) {
            summary.upToDate += 1;
        }

        if (isSnoozed) {
            summary.snoozed += 1;
        }
        if (isCoolingDown) {
            summary.coolingDown += 1;
        }
        if (hasError) {
            summary.errors += 1;
        }

        const watcherKey = container.watcher || 'unknown';
        if (!summary.byWatcher[watcherKey]) {
            summary.byWatcher[watcherKey] = {
                total: 0,
                updatesAvailable: 0,
                errors: 0,
            };
        }
        summary.byWatcher[watcherKey].total += 1;
        if (hasUpdate) {
            summary.byWatcher[watcherKey].updatesAvailable += 1;
        }
        if (hasError) {
            summary.byWatcher[watcherKey].errors += 1;
        }

        if (container.stack) {
            if (!summary.byStack[container.stack]) {
                summary.byStack[container.stack] = {
                    total: 0,
                    updatesAvailable: 0,
                    errors: 0,
                };
            }
            summary.byStack[container.stack].total += 1;
            if (hasUpdate) {
                summary.byStack[container.stack].updatesAvailable += 1;
            }
            if (hasError) {
                summary.byStack[container.stack].errors += 1;
            }
        }
    }

    return summary;
}

/**
 * Normalize container history rows for MCP output.
 */
export function normalizeHistoryRows(
    rows: (typeof schema.containerResultsHistory.$inferSelect)[],
): ContainerHistoryEntry[] {
    return rows.map((row) => formatContainerHistoryRow(row));
}
