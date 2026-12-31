import { eq, desc, sql } from 'drizzle-orm';
import { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import logger from '../log';
import * as schema from './db/schema';
import { getDb } from './db';
import {
    Container,
    ContainerDelayFrom,
    ContainerDelayStrategy,
    ContainerImage,
    ContainerResult,
    ContainerUpdateKind,
    validate as validateContainer,
} from '../model/container';
import { wudVersionSource } from '../model/versionSource';
import {
    emitContainerAdded,
    emitContainerUpdated,
    emitContainerRemoved,
} from '../event';

const log = logger.child({ component: 'store-container' });

type ContainerRow = typeof schema.containers.$inferSelect;
type ContainerImageRow = typeof schema.containerImages.$inferSelect;
type ContainerHistoryRow = typeof schema.containerResultsHistory.$inferSelect;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function getContainerImageRow(
    db: NodeSQLiteDatabase,
    containerId: string,
): ContainerImageRow | undefined {
    return db
        .select()
        .from(schema.containerImages)
        .where(eq(schema.containerImages.containerId, containerId))
        .get();
}

function getLatestHistoryRow(
    db: NodeSQLiteDatabase,
    containerId: string,
): ContainerHistoryRow | undefined {
    return db
        .select()
        .from(schema.containerResultsHistory)
        .where(eq(schema.containerResultsHistory.containerId, containerId))
        .orderBy(desc(schema.containerResultsHistory.id))
        .limit(1)
        .get();
}

function pickBaseContainerFields(
    source: ContainerRow | Container,
): Partial<Container> {
    return {
        id: source.id,
        name: source.name,
        displayName: source.displayName,
        displayIcon: source.displayIcon,
        status: source.status,
        watcher: source.watcher,
        stack: source.stack ?? undefined,
        includeTags: source.includeTags ?? undefined,
        excludeTags: source.excludeTags ?? undefined,
        transformTags: source.transformTags ?? undefined,
        linkTemplate: source.linkTemplate ?? undefined,
        link: source.link ?? undefined,
        triggerInclude: source.triggerInclude ?? undefined,
        triggerExclude: source.triggerExclude ?? undefined,
        labels: (source.labels as Record<string, string> | null) ?? undefined,
        snoozedVersion: source.snoozedVersion ?? undefined,
        snoozedUntil: source.snoozedUntil ?? undefined,
        delay: source.delay ?? undefined,
        delayPatch: source.delayPatch ?? undefined,
        delayMinor: source.delayMinor ?? undefined,
        delayMajor: source.delayMajor ?? undefined,
        delayFrom: (source.delayFrom as ContainerDelayFrom | null) ?? undefined,
        delayStrategy:
            (source.delayStrategy as ContainerDelayStrategy | null) ??
            undefined,
    };
}

function fromImageRow(
    imageRow: ContainerImageRow | ReturnType<typeof toImageColumns>,
): ContainerImage {
    return {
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

function normalizeResultShape(
    source: ContainerHistoryRow | ContainerResult,
): ContainerResult | undefined {
    if (!source.tag && !source.digest) {
        return undefined;
    }
    return {
        tag: source.tag ?? undefined,
        digest: source.digest ?? undefined,
        created: source.created ?? undefined,
        detectedAt: source.detectedAt ?? undefined,
        version: source.version ?? undefined,
        revision: source.revision ?? undefined,
        link: source.link ?? undefined,
        candidates: source.candidates ?? undefined,
        preloaded:
            source.preloaded !== null && source.preloaded !== undefined
                ? Boolean(source.preloaded)
                : undefined,
    };
}

function normalizeUpdateKind(source: {
    kind: string;
    localValue?: string | null;
    remoteValue?: string | null;
    semverDiff?: string | null;
}): ContainerUpdateKind {
    return {
        kind: source.kind as ContainerUpdateKind['kind'],
        localValue: source.localValue ?? undefined,
        remoteValue: source.remoteValue ?? undefined,
        semverDiff:
            (source.semverDiff as ContainerUpdateKind['semverDiff']) ??
            undefined,
    };
}

/**
 * Map a validated Container to the `containers` table insert payload.
 */
export function toContainerInsertValues(
    container: Container,
): typeof schema.containers.$inferInsert {
    return {
        id: container.id,
        name: container.name,
        displayName: container.displayName,
        displayIcon: container.displayIcon,
        status: container.status,
        watcher: container.watcher,
        stack: container.stack,
        includeTags: container.includeTags,
        excludeTags: container.excludeTags,
        transformTags: container.transformTags,
        linkTemplate: container.linkTemplate,
        link: container.link,
        triggerInclude: container.triggerInclude,
        triggerExclude: container.triggerExclude,
        labels: container.labels,
        snoozedVersion: container.snoozedVersion,
        snoozedUntil: container.snoozedUntil,
        delay: container.delay,
        delayPatch: container.delayPatch,
        delayMinor: container.delayMinor,
        delayMajor: container.delayMajor,
        delayFrom: container.delayFrom,
        delayStrategy: container.delayStrategy,
    };
}

function toContainerUpdateSet(
    container: Container,
    clearedLabelValue: null | undefined,
    clearedVersion: null | undefined,
) {
    return {
        name: container.name,
        displayName: container.displayName,
        displayIcon: container.displayIcon,
        status: container.status,
        watcher: container.watcher,
        stack: container.stack ?? clearedLabelValue,
        includeTags: container.includeTags ?? null,
        excludeTags: container.excludeTags ?? null,
        transformTags: container.transformTags ?? clearedLabelValue,
        linkTemplate: container.linkTemplate ?? clearedLabelValue,
        link: container.link ?? clearedLabelValue,
        triggerInclude: container.triggerInclude ?? clearedLabelValue,
        triggerExclude: container.triggerExclude ?? clearedLabelValue,
        labels: container.labels ?? clearedVersion,
        snoozedVersion:
            container.snoozedVersion !== undefined
                ? container.snoozedVersion
                : sql`snoozed_version`,
        snoozedUntil:
            container.snoozedUntil !== undefined
                ? container.snoozedUntil
                : sql`snoozed_until`,
        delay: container.delay ?? clearedLabelValue,
        delayPatch: container.delayPatch ?? null,
        delayMinor: container.delayMinor ?? null,
        delayMajor: container.delayMajor ?? null,
        delayFrom: container.delayFrom ?? clearedLabelValue,
        delayStrategy: container.delayStrategy ?? null,
        updatedAt: sql`CURRENT_TIMESTAMP`,
    };
}

function toImageColumns(image: ContainerImage) {
    return {
        imageId: image.id,
        registryName: image.registry.name,
        registryUrl: image.registry.url,
        name: image.name,
        tagValue: image.tag.value,
        tagSemver: image.tag.semver,
        digestWatch: image.digest.watch,
        digestValue: image.digest.value,
        digestRepo: image.digest.repo,
        architecture: image.architecture,
        os: image.os,
        variant: image.variant,
        created: image.created,
        version: image.version,
        revision: image.revision,
        upstream: image.upstream,
    };
}

/**
 * Map a ContainerImage to the `container_images` table insert payload.
 */
export function toImageInsertValues(
    containerId: string,
    image: ContainerImage,
): typeof schema.containerImages.$inferInsert {
    return {
        containerId,
        ...toImageColumns(image),
    };
}

function toImageUpdateSet(
    image: ContainerImage,
    clearedVersion: null | undefined,
) {
    return {
        ...toImageColumns(image),
        digestValue: image.digest.value ?? null,
        digestRepo: image.digest.repo ?? clearedVersion,
        variant: image.variant ?? clearedVersion,
        version: image.version ?? clearedVersion,
        revision: image.revision ?? null,
        // null (not undefined) so a removed declaration is cleared
        upstream: image.upstream ?? null,
    };
}

/**
 * Map a validated Container's result/error state to the `container_results_history` table insert payload.
 */
export function toHistoryInsertValues(
    container: Container,
    options?: { preloaded?: boolean | null },
): typeof schema.containerResultsHistory.$inferInsert {
    const preloaded =
        options && 'preloaded' in options
            ? options.preloaded
            : (container.result?.preloaded ?? null);

    return {
        containerId: container.id,
        tag: container.result?.tag,
        digest: container.result?.digest,
        created: container.result?.created,
        detectedAt: container.result?.detectedAt,
        version: container.result?.version,
        revision: container.result?.revision,
        link: container.result?.link,
        candidates: container.result?.candidates,
        preloaded,
        updateAvailable: container.updateAvailable,
        updateKind: container.updateKind?.kind,
        localValue: container.updateKind?.localValue,
        remoteValue: container.updateKind?.remoteValue,
        semverDiff: container.updateKind?.semverDiff,
        errorMessage: container.error?.message,
    };
}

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
    containerRow: ContainerRow,
    imageRow?: ContainerImageRow,
    historyRow?: ContainerHistoryRow,
): Container {
    const raw: Partial<Container> = {
        ...pickBaseContainerFields(containerRow),
        updatedAt: normalizeSqliteTimestamp(containerRow.updatedAt),
    };

    if (imageRow) {
        raw.image = fromImageRow(imageRow);
    }

    if (historyRow) {
        const result = normalizeResultShape(historyRow);
        if (result) {
            raw.result = result;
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
            raw.updateKind = normalizeUpdateKind({
                kind: historyRow.updateKind,
                localValue: historyRow.localValue,
                remoteValue: historyRow.remoteValue,
                semverDiff: historyRow.semverDiff,
            });
        }
    }

    try {
        return validateContainer(raw);
    } catch (e: unknown) {
        log.warn(
            `Error validating container ${containerRow.id} from database: ${getErrorMessage(e)}. Attempting recovery without invalid URL fields.`,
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
    const raw: Partial<Container> = pickBaseContainerFields(container);

    if (container.image) {
        raw.image = fromImageRow(toImageColumns(container.image));
    }

    if (container.result) {
        const result = normalizeResultShape(container.result);
        if (result) {
            raw.result = result;
        }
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
        raw.updateKind = normalizeUpdateKind(container.updateKind);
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
export function insertContainer(container: unknown): Container {
    const containerToSave = validateContainer(container);
    const db = getDb();

    // 1. Insert container
    db.insert(schema.containers)
        .values(toContainerInsertValues(containerToSave))
        .run();

    // 2. Insert image
    if (containerToSave.image) {
        db.insert(schema.containerImages)
            .values(
                toImageInsertValues(containerToSave.id, containerToSave.image),
            )
            .run();
    }

    // 3. Insert initial history
    if (containerToSave.result || containerToSave.error) {
        stampDetection(containerToSave);
        db.insert(schema.containerResultsHistory)
            .values(toHistoryInsertValues(containerToSave))
            .run();
    }

    emitContainerAdded(containerToSave);
    return containerToSave;
}

/**
 * Update existing container.
 */
export function updateContainer(
    container: unknown,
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
            ...toContainerInsertValues(containerToReturn),
            updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .onConflictDoUpdate({
            target: schema.containers.id,
            set: toContainerUpdateSet(
                containerToReturn,
                clearedLabelValue,
                clearedVersion,
            ),
        })
        .run();

    // 2. Update image
    if (containerToReturn.image) {
        db.insert(schema.containerImages)
            .values(
                toImageInsertValues(
                    containerToReturn.id,
                    containerToReturn.image,
                ),
            )
            .onConflictDoUpdate({
                target: schema.containerImages.containerId,
                set: toImageUpdateSet(containerToReturn.image, clearedVersion),
            })
            .run();
    }

    // 3. Update history: append if changed or if first result, otherwise touch timestamp
    if (containerToReturn.result || containerToReturn.error) {
        const latestHistory = getLatestHistoryRow(db, containerToReturn.id);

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
            stampDetection(
                containerToReturn,
                sameResultAsLatest ? latestHistory.detectedAt : undefined,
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
                .values(
                    toHistoryInsertValues(containerToReturn, {
                        preloaded: preloadedToInsert,
                    }),
                )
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

    const imageRow = getContainerImageRow(db, id);
    const historyRow = getLatestHistoryRow(db, id);

    try {
        return buildContainerFromRows(containerRow, imageRow, historyRow);
    } catch (e: unknown) {
        log.warn(`Corrupted container ${id} in store: ${getErrorMessage(e)}`);
        return undefined;
    }
}

/**
 * Get all (filtered) containers.
 */
export function getContainers(
    query: Record<string, unknown> = {},
): Container[] {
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
            const imageRow = getContainerImageRow(db, containerRow.id);
            const historyRow = getLatestHistoryRow(db, containerRow.id);

            containerList.push(
                buildContainerFromRows(containerRow, imageRow, historyRow),
            );
        } catch (e: unknown) {
            log.warn(
                `Skipping corrupted container record ${containerRow.id} from store: ${getErrorMessage(e)}`,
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
        (a, b) =>
            a.watcher.localeCompare(b.watcher) ||
            a.name.localeCompare(b.name) ||
            (a.image?.tag?.value ?? '').localeCompare(
                b.image?.tag?.value ?? '',
            ),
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

    const latestHistory = getLatestHistoryRow(db, containerId);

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
