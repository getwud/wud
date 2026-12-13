import * as event from '../event';
import { getUpdateClassificationConfiguration } from '../configuration';
import type { Container } from '../model/container';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import { EvidenceScheduler, sharedEvidenceJobGate } from './evidenceScheduler';
import { UpdateClassificationCache } from './updateClassification';
import { scheduleVersionEvidence } from './versionEvidence';
import { resolveNativeClassification } from './updateClassificationTransport';

const cache = new UpdateClassificationCache(
    resolveNativeClassification,
    Date.now,
    sharedEvidenceJobGate,
);

export function classificationEnabled(): boolean {
    try {
        return getUpdateClassificationConfiguration().enabled === true;
    } catch {
        return false;
    }
}

export function scheduleUpdateClassification(
    container: Container | undefined,
): boolean {
    if (!container || !classificationEnabled()) {
        return false;
    }

    const request = cache.request(container);

    if (!request) return false;

    // Reuse the existing display invalidation event.
    // Do not emit an update or trigger an action.
    void request
        .then(() => event.emitVersionEvidenceChanged())
        .catch(() => undefined);

    return true;
}

export function readUpdateClassification(
    container: Container,
): EnrichedClassification | undefined {
    return classificationEnabled() ? cache.read(container) : undefined;
}

const scheduler = new EvidenceScheduler(
    scheduleVersionEvidence,
    scheduleUpdateClassification,
);

export function scheduleEvidence(container: Container | undefined): void {
    scheduler.observe(container);
}
