import { lt } from 'drizzle-orm';
import logger from '../log';
import { ContainerImage } from '../model/container';
import { getDb } from './db';
import * as schema from './db/schema';

const log = logger.child({ component: 'store-candidate-detection' });

/** Detections not seen for this long are dropped. */
const RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

export interface CandidateDetection {
    image: ContainerImage;
    tag: string;
    digest?: string;
    /** Detection time already known from elsewhere, used when the candidate is not recorded yet. */
    knownDetectedAt?: string;
}

/**
 * Record that a candidate was seen now and return when it was first seen.
 * Returns now when the store is unavailable, so the candidate stays in cool-down.
 */
export function recordCandidateDetection({
    image,
    tag,
    digest,
    knownDetectedAt,
}: CandidateDetection): string {
    const now = new Date();
    const lastSeenAt = now.toISOString();
    try {
        const { detectedAt } = getDb()
            .insert(schema.candidateDetections)
            .values({
                registryUrl: image.registry.url,
                imageName: image.name,
                tag,
                digest: digest ?? '',
                detectedAt: knownDetectedAt ?? lastSeenAt,
                lastSeenAt,
            })
            .onConflictDoUpdate({
                target: [
                    schema.candidateDetections.registryUrl,
                    schema.candidateDetections.imageName,
                    schema.candidateDetections.tag,
                    schema.candidateDetections.digest,
                ],
                set: { lastSeenAt },
            })
            .returning({ detectedAt: schema.candidateDetections.detectedAt })
            .get();
        getDb()
            .delete(schema.candidateDetections)
            .where(
                lt(
                    schema.candidateDetections.lastSeenAt,
                    new Date(now.getTime() - RETENTION_MS).toISOString(),
                ),
            )
            .run();
        return detectedAt;
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        log.warn(
            `Unable to record the detection of ${image.name}:${tag} (${message}); keeping it in cool-down`,
        );
        return lastSeenAt;
    }
}
