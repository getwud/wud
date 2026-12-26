import { byString, byValues } from 'sort-es';
import { eq, and, desc, sql } from 'drizzle-orm';
import logger from '../log';
import * as schema from './db/schema';
import { getDb } from './db';
import { Container, validate as validateContainer } from '../model/container';
import { wudVersionSource } from '../model/versionSource';
import {
    emitContainerAdded,
    emitContainerUpdated,
    emitContainerRemoved,
} from '../event';

const log = logger.child({ component: 'store-container' });

/**
 * No-op for backwards compatibility with Loki store setup.
 */
export function createCollections() {
    log.debug('Using SQLite store: tables managed via DDL migrations');
}

/**
 * Normalize SQLite CURRENT_TIMESTAMP string to standard ISO-8601 string.
 */
export function normalizeSqliteTimestamp(
    ts?: string | null,
): string | undefined {
    if (!ts) {
        return undefined;
    }
    const isoString = ts.includes('T')
        ? ts
        : ts.replace(' ', 'T') + (ts.endsWith('Z') ? '' : 'Z');
    const parsed = new Date(isoString).getTime();
    return isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function buildContainerFromRows(
    containerRow: typeof schema.containers.$inferSelect,
    imageRow?: typeof schema.containerImages.$inferSelect,
    historyRow?: typeof schema.containerResultsHistory.$inferSelect,
): Container {
    const raw: any = {
        id: containerRow.id,
        name: containerRow.name,
        displayName: containerRow.displayName,
        displayIcon: containerRow.displayIcon,
        status: containerRow.status,
        watcher: containerRow.watcher,
        stack: containerRow.stack ?? undefined,
        includeTags: containerRow.includeTags ?? undefined,
        excludeTags: containerRow.excludeTags ?? undefined,
        transformTags: containerRow.transformTags ?? undefined,
        linkTemplate: containerRow.linkTemplate ?? undefined,
        link: containerRow.link ?? undefined,
        triggerInclude: containerRow.triggerInclude ?? undefined,
        triggerExclude: containerRow.triggerExclude ?? undefined,
        labels: containerRow.labels ?? undefined,
        snoozedVersion: containerRow.snoozedVersion ?? undefined,
        snoozedUntil: containerRow.snoozedUntil ?? undefined,
        delay: containerRow.delay ?? undefined,
        delayPatch: containerRow.delayPatch ?? undefined,
        delayMinor: containerRow.delayMinor ?? undefined,
        delayMajor: containerRow.delayMajor ?? undefined,
        delayFrom: containerRow.delayFrom ?? undefined,
        delayStrategy: containerRow.delayStrategy ?? undefined,
        updatedAt: normalizeSqliteTimestamp(containerRow.updatedAt),
    };

    if (imageRow) {
        raw.image = {
            id: imageRow.imageId,
            registry: {
                name: imageRow.registryName,
                url: imageRow.registryUrl,
            },
            name: imageRow.name,
            tag: {
                value: imageRow.tagValue,
                semver: Boolean(imageRow.tagSemver),
            },
            digest: {
                watch: Boolean(imageRow.digestWatch),
                value: imageRow.digestValue ?? undefined,
                repo: imageRow.digestRepo ?? undefined,
            },
            architecture: imageRow.architecture,
            os: imageRow.os,
            variant: imageRow.variant ?? undefined,
            created: imageRow.created ?? undefined,
            version: imageRow.version ?? undefined,
            revision: imageRow.revision ?? undefined,
            upstream: imageRow.upstream ?? undefined,
        };
    }

    if (historyRow) {
        if (historyRow.tag || historyRow.digest) {
            raw.result = {
                tag: historyRow.tag ?? undefined,
                digest: historyRow.digest ?? undefined,
                created: historyRow.created ?? undefined,
                detectedAt: historyRow.detectedAt ?? undefined,
                version: historyRow.version ?? undefined,
                revision: historyRow.revision ?? undefined,
                link: historyRow.link ?? undefined,
                candidates: historyRow.candidates ?? undefined,
                preloaded:
                    historyRow.preloaded !== null &&
                    historyRow.preloaded !== undefined
                        ? Boolean(historyRow.preloaded)
                        : undefined,
            };
        }
        if (historyRow.errorMessage) {
            raw.error = {
                message: historyRow.errorMessage,
            };
        }
        if (historyRow.checkedAt) {
            raw.checkedAt = normalizeSqliteTimestamp(historyRow.checkedAt);
        }
        if (
            historyRow.updateAvailable !== undefined &&
            historyRow.updateAvailable !== null
        ) {
            raw.updateAvailable = Boolean(historyRow.updateAvailable);
            raw.persistedUpdateAvailable = Boolean(historyRow.updateAvailable);
        }
        if (historyRow.updateKind) {
            raw.updateKind = {
                kind: historyRow.updateKind,
                localValue: historyRow.localValue ?? undefined,
                remoteValue: historyRow.remoteValue ?? undefined,
                semverDiff: historyRow.semverDiff ?? undefined,
            };
        }
    }

    try {
        return validateContainer(raw);
    } catch (e: any) {
        log.warn(
            `Error validating container ${containerRow.id} from database: ${e.message}. Attempting recovery without invalid URL fields.`,
        );
        delete raw.documentationUrl;
        delete raw.changelogUrl;
        delete raw.upstreamUrl;
        delete raw.link;
        delete raw.linkTemplate;
        if (raw.result) {
            delete raw.result.changelogUrl;
            delete raw.result.link;
        }
        return validateContainer(raw);
    }
}

/**
 * Apply the exact shape cleaning of the store read-back path
 * (buildContainerFromRows) to an already validated container.
 * Pure, side-effect free: returns a NEW validated container whose key set is
 * byte-identical with GET /api/containers output (absent fields serialize
 * as null, never as missing keys).
 * Used by the one-shot headless mode to produce API-compatible output
 * without touching the database.
 */
export function completeContainerShapeForApi(container: Container): Container {
    const raw: Partial<Container> = {
        id: container.id,
        name: container.name,
        displayName: container.displayName,
        displayIcon: container.displayIcon,
        status: container.status,
        watcher: container.watcher,
        stack: container.stack ?? undefined,
        includeTags: container.includeTags ?? undefined,
        excludeTags: container.excludeTags ?? undefined,
        transformTags: container.transformTags ?? undefined,
        linkTemplate: container.linkTemplate ?? undefined,
        link: container.link ?? undefined,
        triggerInclude: container.triggerInclude ?? undefined,
        triggerExclude: container.triggerExclude ?? undefined,
        labels: container.labels ?? undefined,
        snoozedVersion: container.snoozedVersion ?? undefined,
        snoozedUntil: container.snoozedUntil ?? undefined,
        delay: container.delay ?? undefined,
        delayPatch: container.delayPatch ?? undefined,
        delayMinor: container.delayMinor ?? undefined,
        delayMajor: container.delayMajor ?? undefined,
        delayFrom: container.delayFrom ?? undefined,
        delayStrategy: container.delayStrategy ?? undefined,
    };

    if (container.image) {
        raw.image = {
            id: container.image.id,
            registry: {
                name: container.image.registry.name,
                url: container.image.registry.url,
            },
            name: container.image.name,
            tag: {
                value: container.image.tag.value,
                semver: container.image.tag.semver,
            },
            digest: {
                watch: container.image.digest.watch,
                value: container.image.digest.value ?? undefined,
                repo: container.image.digest.repo ?? undefined,
            },
            architecture: container.image.architecture,
            os: container.image.os,
            variant: container.image.variant ?? undefined,
            created: container.image.created ?? undefined,
            version: container.image.version ?? undefined,
            revision: container.image.revision ?? undefined,
            upstream: container.image.upstream ?? undefined,
        };
    }

    if (container.result && (container.result.tag || container.result.digest)) {
        raw.result = {
            tag: container.result.tag ?? undefined,
            digest: container.result.digest ?? undefined,
            created: container.result.created ?? undefined,
            detectedAt: container.result.detectedAt ?? undefined,
            version: container.result.version ?? undefined,
            revision: container.result.revision ?? undefined,
            link: container.result.link ?? undefined,
            candidates: container.result.candidates ?? undefined,
            preloaded: container.result.preloaded ?? undefined,
        };
    }

    if (container.error) {
        raw.error = {
            message: container.error.message,
        };
    }

    raw.updateAvailable = container.updateAvailable;
    if (container.checkedAt) {
        raw.checkedAt = container.checkedAt;
    }
    if (container.updatedAt) {
        raw.updatedAt = container.updatedAt;
    }
    if (container.persistedUpdateAvailable !== undefined) {
        raw.persistedUpdateAvailable = container.persistedUpdateAvailable;
    }
    if (container.updateKind) {
        raw.updateKind = {
            kind: container.updateKind.kind,
            localValue: container.updateKind.localValue ?? undefined,
            remoteValue: container.updateKind.remoteValue ?? undefined,
            semverDiff: container.updateKind.semverDiff ?? undefined,
        };
    }

    return validateContainer(raw);
}

/**
 * Set result.detectedAt to the stored first detection time, or to now for a new result.
 * Mutates the container so the caller (and the triggers it reports to) see the same value.
 */
function stampDetection(
    container: Container,
    storedDetectedAt?: string | null,
) {
    if (!container.result) {
        return;
    }
    container.result.detectedAt = storedDetectedAt
        ? normalizeSqliteTimestamp(storedDetectedAt)
        : new Date().toISOString();
}

/**
 * Insert new Container.
 */
export function insertContainer(container: any): Container {
    const containerToSave = validateContainer(container);
    const db = getDb();

    // 1. Insert container
    db.insert(schema.containers)
        .values({
            id: containerToSave.id,
            name: containerToSave.name,
            displayName: containerToSave.displayName,
            displayIcon: containerToSave.displayIcon,
            status: containerToSave.status,
            watcher: containerToSave.watcher,
            stack: containerToSave.stack,
            includeTags: containerToSave.includeTags,
            excludeTags: containerToSave.excludeTags,
            transformTags: containerToSave.transformTags,
            linkTemplate: containerToSave.linkTemplate,
            link: containerToSave.link,
            triggerInclude: containerToSave.triggerInclude,
            triggerExclude: containerToSave.triggerExclude,
            labels: containerToSave.labels,
            snoozedVersion: containerToSave.snoozedVersion,
            snoozedUntil: containerToSave.snoozedUntil,
            delay: containerToSave.delay,
            delayPatch: containerToSave.delayPatch,
            delayMinor: containerToSave.delayMinor,
            delayMajor: containerToSave.delayMajor,
            delayFrom: containerToSave.delayFrom,
            delayStrategy: containerToSave.delayStrategy,
        })
        .run();

    // 2. Insert image
    if (containerToSave.image) {
        db.insert(schema.containerImages)
            .values({
                containerId: containerToSave.id,
                imageId: containerToSave.image.id,
                registryName: containerToSave.image.registry.name,
                registryUrl: containerToSave.image.registry.url,
                name: containerToSave.image.name,
                tagValue: containerToSave.image.tag.value,
                tagSemver: containerToSave.image.tag.semver,
                digestWatch: containerToSave.image.digest.watch,
                digestValue: containerToSave.image.digest.value,
                digestRepo: containerToSave.image.digest.repo,
                architecture: containerToSave.image.architecture,
                os: containerToSave.image.os,
                variant: containerToSave.image.variant,
                created: containerToSave.image.created,
                version: containerToSave.image.version,
                revision: containerToSave.image.revision,
                upstream: containerToSave.image.upstream,
            })
            .run();
    }

    // 3. Insert initial history
    if (containerToSave.result || containerToSave.error) {
        stampDetection(containerToSave);
        db.insert(schema.containerResultsHistory)
            .values({
                containerId: containerToSave.id,
                tag: containerToSave.result?.tag,
                digest: containerToSave.result?.digest,
                created: containerToSave.result?.created,
                detectedAt: containerToSave.result?.detectedAt,
                version: containerToSave.result?.version,
                revision: containerToSave.result?.revision,
                link: containerToSave.result?.link,
                candidates: containerToSave.result?.candidates,
                preloaded: containerToSave.result?.preloaded ?? null,
                updateAvailable: containerToSave.updateAvailable,
                updateKind: containerToSave.updateKind?.kind,
                localValue: containerToSave.updateKind?.localValue,
                remoteValue: containerToSave.updateKind?.remoteValue,
                semverDiff: containerToSave.updateKind?.semverDiff,
                errorMessage: containerToSave.error?.message,
            })
            .run();
    }

    emitContainerAdded(containerToSave);
    return containerToSave;
}

/**
 * Update existing container.
 */
export function updateContainer(
    container: any,
    options?: { refreshLabels: boolean },
): Container {
    const containerToReturn = validateContainer(container);
    const db = getDb();
    // Listeners keyed by name (MQTT topics) need the old one to clean up after a rename.
    const previousContainer = getContainer(containerToReturn.id);
    const clearedLabelValue = options?.refreshLabels ? null : undefined;
    const clearedVersion =
        containerToReturn.labels?.[wudVersionSource] !== undefined ||
        previousContainer?.labels?.[wudVersionSource] !== undefined
            ? null
            : undefined;

    // 1. Update or upsert container record
    db.insert(schema.containers)
        .values({
            id: containerToReturn.id,
            name: containerToReturn.name,
            displayName: containerToReturn.displayName,
            displayIcon: containerToReturn.displayIcon,
            status: containerToReturn.status,
            watcher: containerToReturn.watcher,
            stack: containerToReturn.stack,
            includeTags: containerToReturn.includeTags,
            excludeTags: containerToReturn.excludeTags,
            transformTags: containerToReturn.transformTags,
            linkTemplate: containerToReturn.linkTemplate,
            link: containerToReturn.link,
            triggerInclude: containerToReturn.triggerInclude,
            triggerExclude: containerToReturn.triggerExclude,
            labels: containerToReturn.labels,
            snoozedVersion: containerToReturn.snoozedVersion,
            snoozedUntil: containerToReturn.snoozedUntil,
            delay: containerToReturn.delay,
            delayPatch: containerToReturn.delayPatch,
            delayMinor: containerToReturn.delayMinor,
            delayMajor: containerToReturn.delayMajor,
            delayFrom: containerToReturn.delayFrom,
            delayStrategy: containerToReturn.delayStrategy,
            updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .onConflictDoUpdate({
            target: schema.containers.id,
            set: {
                name: containerToReturn.name,
                displayName: containerToReturn.displayName,
                displayIcon: containerToReturn.displayIcon,
                status: containerToReturn.status,
                watcher: containerToReturn.watcher,
                stack: containerToReturn.stack ?? clearedLabelValue,
                includeTags: containerToReturn.includeTags ?? null,
                excludeTags: containerToReturn.excludeTags ?? null,
                transformTags:
                    containerToReturn.transformTags ?? clearedLabelValue,
                linkTemplate:
                    containerToReturn.linkTemplate ?? clearedLabelValue,
                link: containerToReturn.link ?? clearedLabelValue,
                triggerInclude:
                    containerToReturn.triggerInclude ?? clearedLabelValue,
                triggerExclude:
                    containerToReturn.triggerExclude ?? clearedLabelValue,
                labels: containerToReturn.labels ?? clearedVersion,
                snoozedVersion:
                    containerToReturn.snoozedVersion !== undefined
                        ? containerToReturn.snoozedVersion
                        : sql`snoozed_version`,
                snoozedUntil:
                    containerToReturn.snoozedUntil !== undefined
                        ? containerToReturn.snoozedUntil
                        : sql`snoozed_until`,
                delay: containerToReturn.delay ?? clearedLabelValue,
                delayPatch: containerToReturn.delayPatch ?? null,
                delayMinor: containerToReturn.delayMinor ?? null,
                delayMajor: containerToReturn.delayMajor ?? null,
                delayFrom: containerToReturn.delayFrom ?? clearedLabelValue,
                delayStrategy: containerToReturn.delayStrategy ?? null,
                updatedAt: sql`CURRENT_TIMESTAMP`,
            },
        })
        .run();

    // 2. Update image
    if (containerToReturn.image) {
        db.insert(schema.containerImages)
            .values({
                containerId: containerToReturn.id,
                imageId: containerToReturn.image.id,
                registryName: containerToReturn.image.registry.name,
                registryUrl: containerToReturn.image.registry.url,
                name: containerToReturn.image.name,
                tagValue: containerToReturn.image.tag.value,
                tagSemver: containerToReturn.image.tag.semver,
                digestWatch: containerToReturn.image.digest.watch,
                digestValue: containerToReturn.image.digest.value,
                digestRepo: containerToReturn.image.digest.repo,
                architecture: containerToReturn.image.architecture,
                os: containerToReturn.image.os,
                variant: containerToReturn.image.variant,
                created: containerToReturn.image.created,
                version: containerToReturn.image.version,
                revision: containerToReturn.image.revision,
                upstream: containerToReturn.image.upstream,
            })
            .onConflictDoUpdate({
                target: schema.containerImages.containerId,
                set: {
                    imageId: containerToReturn.image.id,
                    registryName: containerToReturn.image.registry.name,
                    registryUrl: containerToReturn.image.registry.url,
                    name: containerToReturn.image.name,
                    tagValue: containerToReturn.image.tag.value,
                    tagSemver: containerToReturn.image.tag.semver,
                    digestWatch: containerToReturn.image.digest.watch,
                    digestValue: containerToReturn.image.digest.value ?? null,
                    digestRepo:
                        containerToReturn.image.digest.repo ?? clearedVersion,
                    architecture: containerToReturn.image.architecture,
                    os: containerToReturn.image.os,
                    variant: containerToReturn.image.variant ?? clearedVersion,
                    created: containerToReturn.image.created,
                    version: containerToReturn.image.version ?? clearedVersion,
                    revision: containerToReturn.image.revision ?? null,
                    // null (not undefined) so a removed declaration is cleared
                    upstream: containerToReturn.image.upstream ?? null,
                },
            })
            .run();
    }

    // 3. Update history: append if changed or if first result, otherwise touch timestamp
    if (containerToReturn.result || containerToReturn.error) {
        const latestHistory = db
            .select()
            .from(schema.containerResultsHistory)
            .where(
                eq(
                    schema.containerResultsHistory.containerId,
                    containerToReturn.id,
                ),
            )
            .orderBy(desc(schema.containerResultsHistory.id))
            .limit(1)
            .get();

        const isSameAsLatest =
            latestHistory &&
            latestHistory.tag === (containerToReturn.result?.tag ?? null) &&
            latestHistory.digest ===
                (containerToReturn.result?.digest ?? null) &&
            latestHistory.errorMessage ===
                (containerToReturn.error?.message ?? null);

        if (isSameAsLatest) {
            const sameCreated =
                (latestHistory.created ?? null) ===
                (containerToReturn.result?.created ?? null);
            const sameImageTarget =
                previousContainer !== undefined &&
                previousContainer.image?.name ===
                    containerToReturn.image?.name &&
                previousContainer.image?.registry?.name ===
                    containerToReturn.image?.registry?.name &&
                (previousContainer.image?.upstream?.ref ?? null) ===
                    (containerToReturn.image?.upstream?.ref ?? null);

            let preloadedToPersist: boolean | null = null;
            if (containerToReturn.result) {
                if (
                    containerToReturn.result.preloaded === undefined &&
                    sameCreated &&
                    containerToReturn.updateAvailable === true &&
                    sameImageTarget &&
                    latestHistory.preloaded !== null &&
                    latestHistory.preloaded !== undefined
                ) {
                    const preserved = Boolean(latestHistory.preloaded);
                    containerToReturn.result.preloaded = preserved;
                    preloadedToPersist = preserved;
                } else if (
                    containerToReturn.result.preloaded !== undefined &&
                    containerToReturn.updateAvailable === true
                ) {
                    preloadedToPersist = Boolean(
                        containerToReturn.result.preloaded,
                    );
                } else {
                    delete containerToReturn.result.preloaded;
                    preloadedToPersist = null;
                }
            }

            // Same result: keep the first detection time (stamp it now if the row has none)
            stampDetection(containerToReturn, latestHistory.detectedAt);
            // Simply update checked_at on the existing record, and keep result metadata and updateAvailable in sync
            db.update(schema.containerResultsHistory)
                .set({
                    checkedAt: sql`CURRENT_TIMESTAMP`,
                    detectedAt: containerToReturn.result?.detectedAt,
                    created: containerToReturn.result?.created,
                    version:
                        containerToReturn.result?.version ?? clearedVersion,
                    revision:
                        containerToReturn.result?.revision ??
                        latestHistory.revision ??
                        null,
                    candidates: containerToReturn.result?.candidates ?? null,
                    preloaded: preloadedToPersist,
                    updateAvailable: containerToReturn.updateAvailable,
                    updateKind: containerToReturn.updateKind?.kind,
                    localValue: containerToReturn.updateKind?.localValue,
                    remoteValue: containerToReturn.updateKind?.remoteValue,
                    semverDiff:
                        containerToReturn.updateKind?.semverDiff ??
                        clearedVersion,
                })
                .where(eq(schema.containerResultsHistory.id, latestHistory.id))
                .run();
        } else {
            // When only the error changed (same tag and digest), the result was already
            // detected: carry its detection time so a failed check does not restart the cool-down.
            const sameResultAsLatest =
                latestHistory &&
                containerToReturn.result &&
                latestHistory.tag === (containerToReturn.result.tag ?? null) &&
                latestHistory.digest ===
                    (containerToReturn.result.digest ?? null);
            // The matured strategy tracks every candidate itself: selecting an older
            // candidate again must not restart its cool-down.
            const trackedDetectedAt =
                containerToReturn.delayStrategy === 'matured' &&
                containerToReturn.delayFrom === 'detected'
                    ? containerToReturn.result?.detectedAt
                    : undefined;
            stampDetection(
                containerToReturn,
                sameResultAsLatest
                    ? latestHistory.detectedAt
                    : trackedDetectedAt,
            );
            if (
                containerToReturn.result &&
                containerToReturn.updateAvailable !== true
            ) {
                delete containerToReturn.result.preloaded;
            }
            const preloadedToInsert =
                containerToReturn.updateAvailable === true
                    ? (containerToReturn.result?.preloaded ?? null)
                    : null;

            db.insert(schema.containerResultsHistory)
                .values({
                    containerId: containerToReturn.id,
                    tag: containerToReturn.result?.tag,
                    digest: containerToReturn.result?.digest,
                    created: containerToReturn.result?.created,
                    detectedAt: containerToReturn.result?.detectedAt,
                    version: containerToReturn.result?.version,
                    revision: containerToReturn.result?.revision,
                    link: containerToReturn.result?.link,
                    candidates: containerToReturn.result?.candidates,
                    preloaded: preloadedToInsert,
                    updateAvailable: containerToReturn.updateAvailable,
                    updateKind: containerToReturn.updateKind?.kind,
                    localValue: containerToReturn.updateKind?.localValue,
                    remoteValue: containerToReturn.updateKind?.remoteValue,
                    semverDiff: containerToReturn.updateKind?.semverDiff,
                    errorMessage: containerToReturn.error?.message,
                })
                .run();
        }
    }

    emitContainerUpdated(containerToReturn, previousContainer);
    return containerToReturn;
}

/**
 * Get container by id.
 */
export function getContainer(id: string): Container | undefined {
    let db;
    try {
        db = getDb();
    } catch {
        return undefined;
    }

    const containerRow = db
        .select()
        .from(schema.containers)
        .where(eq(schema.containers.id, id))
        .get();

    if (!containerRow) {
        return undefined;
    }

    const imageRow = db
        .select()
        .from(schema.containerImages)
        .where(eq(schema.containerImages.containerId, id))
        .get();

    const historyRow = db
        .select()
        .from(schema.containerResultsHistory)
        .where(eq(schema.containerResultsHistory.containerId, id))
        .orderBy(desc(schema.containerResultsHistory.id))
        .limit(1)
        .get();

    try {
        return buildContainerFromRows(containerRow, imageRow, historyRow);
    } catch (e: any) {
        log.warn(`Corrupted container ${id} in store: ${e.message}`);
        return undefined;
    }
}

/**
 * Get all (filtered) containers.
 */
export function getContainers(query: Record<string, any> = {}): Container[] {
    let db;
    try {
        db = getDb();
    } catch {
        return [];
    }

    const containerRows = db.select().from(schema.containers).all();

    let containerList: Container[] = [];
    for (const containerRow of containerRows) {
        try {
            const imageRow = db
                .select()
                .from(schema.containerImages)
                .where(eq(schema.containerImages.containerId, containerRow.id))
                .get();

            const historyRow = db
                .select()
                .from(schema.containerResultsHistory)
                .where(
                    eq(
                        schema.containerResultsHistory.containerId,
                        containerRow.id,
                    ),
                )
                .orderBy(desc(schema.containerResultsHistory.id))
                .limit(1)
                .get();

            containerList.push(
                buildContainerFromRows(containerRow, imageRow, historyRow),
            );
        } catch (e: any) {
            log.warn(
                `Skipping corrupted container record ${containerRow.id} from store: ${e.message}`,
            );
        }
    }

    // In-memory filter for any query attributes
    if (query && Object.keys(query).length > 0) {
        containerList = containerList.filter((container) => {
            return Object.entries(query).every(([key, value]) => {
                const actual =
                    key === 'tag'
                        ? container.image?.tag?.value
                        : container[key as keyof Container];
                return actual === value;
            });
        });
    }

    return containerList.sort(
        byValues([
            [(container: Container) => container.watcher, byString()],
            [(container: Container) => container.name, byString()],
            [
                (container: Container) => container.image?.tag?.value ?? '',
                byString(),
            ],
        ]),
    );
}

/**
 * Delete container by id.
 */
export function deleteContainer(id: string) {
    let db;
    try {
        db = getDb();
    } catch {
        return;
    }

    const container = getContainer(id);
    if (container) {
        db.delete(schema.containers).where(eq(schema.containers.id, id)).run();
        emitContainerRemoved(container);
    }
}

export interface ContainerHistoryEntry {
    id: number;
    containerId: string;
    tag?: string;
    digest?: string;
    created?: string;
    detectedAt?: string;
    version?: string;
    revision?: string;
    link?: string;
    candidates?: {
        major?: string;
        minor?: string;
        patch?: string;
    };
    preloaded?: boolean;
    updateAvailable: boolean;
    updateKind?: string;
    localValue?: string;
    remoteValue?: string;
    semverDiff?: string;
    errorMessage?: string;
    checkedAt?: string;
}

/**
 * Format a raw container_results_history row into a normalized API/MCP entry.
 */
export function formatContainerHistoryRow(
    row: typeof schema.containerResultsHistory.$inferSelect,
): ContainerHistoryEntry {
    return {
        id: row.id,
        containerId: row.containerId,
        tag: row.tag ?? undefined,
        digest: row.digest ?? undefined,
        created: row.created ?? undefined,
        detectedAt: normalizeSqliteTimestamp(row.detectedAt),
        version: row.version ?? undefined,
        revision: row.revision ?? undefined,
        link: row.link ?? undefined,
        candidates: row.candidates ?? undefined,
        preloaded:
            row.preloaded !== null && row.preloaded !== undefined
                ? Boolean(row.preloaded)
                : undefined,
        updateAvailable: Boolean(row.updateAvailable),
        updateKind: row.updateKind ?? undefined,
        localValue: row.localValue ?? undefined,
        remoteValue: row.remoteValue ?? undefined,
        semverDiff: row.semverDiff ?? undefined,
        errorMessage: row.errorMessage ?? undefined,
        checkedAt: normalizeSqliteTimestamp(row.checkedAt),
    };
}

/**
 * Get container results history.
 */
export function getContainerHistory(containerId: string, limit?: number) {
    let db;
    try {
        db = getDb();
    } catch {
        return [];
    }

    const baseQuery = db
        .select()
        .from(schema.containerResultsHistory)
        .where(eq(schema.containerResultsHistory.containerId, containerId))
        .orderBy(desc(schema.containerResultsHistory.id));

    if (typeof limit === 'number' && Number.isInteger(limit) && limit > 0) {
        return baseQuery.limit(limit).all();
    }

    return baseQuery.all();
}

/**
 * Snooze a container update.
 */
export function snoozeContainer(
    id: string,
    version: string,
    until?: number,
): Container {
    const db = getDb();
    db.update(schema.containers)
        .set({
            snoozedVersion: version,
            snoozedUntil: until ?? null,
            updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(schema.containers.id, id))
        .run();

    const updatedContainer = getContainer(id);
    if (!updatedContainer) {
        throw new Error(`Container ${id} not found`);
    }
    emitContainerUpdated(updatedContainer);
    return updatedContainer;
}

/**
 * Unsnooze a container update.
 */
export function unsnoozeContainer(id: string): Container {
    const db = getDb();
    db.update(schema.containers)
        .set({
            snoozedVersion: null,
            snoozedUntil: null,
            updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(schema.containers.id, id))
        .run();

    const updatedContainer = getContainer(id);
    if (!updatedContainer) {
        throw new Error(`Container ${id} not found`);
    }
    emitContainerUpdated(updatedContainer);
    return updatedContainer;
}

/**
 * Persist the preloaded flag on the latest container result history row when it
 * still matches the expected target (tag/digest) and has no error.
 * Safe no-op when containerId is missing or the database is not initialized.
 */
export function markContainerPreloaded(
    containerId: string | undefined,
    expectedResult: { tag?: string; digest?: string },
    preloaded = true,
): Container | undefined {
    if (!containerId) {
        return undefined;
    }

    let db;
    try {
        db = getDb();
    } catch {
        return undefined;
    }

    const latestHistory = db
        .select()
        .from(schema.containerResultsHistory)
        .where(eq(schema.containerResultsHistory.containerId, containerId))
        .orderBy(desc(schema.containerResultsHistory.id))
        .limit(1)
        .get();

    if (!latestHistory) {
        return undefined;
    }

    if (
        latestHistory.errorMessage !== null &&
        latestHistory.errorMessage !== undefined
    ) {
        return undefined;
    }

    if (
        (latestHistory.tag ?? null) !== (expectedResult.tag ?? null) ||
        (latestHistory.digest ?? null) !== (expectedResult.digest ?? null)
    ) {
        return undefined;
    }

    const previousPreloaded = Boolean(latestHistory.preloaded);
    const nextPreloaded = Boolean(preloaded);
    if (previousPreloaded === nextPreloaded) {
        return getContainer(containerId);
    }

    const previousContainer = getContainer(containerId);
    db.update(schema.containerResultsHistory)
        .set({ preloaded: nextPreloaded })
        .where(eq(schema.containerResultsHistory.id, latestHistory.id))
        .run();

    const updatedContainer = getContainer(containerId);
    if (updatedContainer) {
        emitContainerUpdated(updatedContainer, previousContainer);
    }
    return updatedContainer;
}
