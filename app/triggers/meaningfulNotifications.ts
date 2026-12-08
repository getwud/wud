import { createHash } from 'node:crypto';
import type { Container } from '../model/container';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import { classificationTarget } from '../watchers/updateClassification';

const MAX_ENTRIES = 128;
const MAX_CLAIMS = 16;
const RETRY_INTERVAL = 60000;

type EvidenceReader = (
    container: Container,
) => EnrichedClassification | undefined;

type ContainerReader = (id: string) => Container | undefined;

type Eligibility = (container: Container) => boolean;

interface Report {
    container: Container;
    changed: boolean;
}

export interface NotificationStateEntry {
    id: string;
    key: string;
    pending: boolean;
    sent: boolean;
    retryAfter: number;
}

interface Entry extends NotificationStateEntry {
    inFlight: boolean;
}

export interface NotificationClaim {
    container: Container;
    evidence: EnrichedClassification;
    finish: (success: boolean) => void;
}

function candidateKey(key: string): string {
    return createHash('sha256').update(key).digest('hex');
}

/**
 * Only same-channel digest notifications are subject
 * to optional meaningful-update filtering.
 */
export function requiresClassification(container: Container): boolean {
    return (
        container.updateKind?.kind === 'digest' && !container.image?.upstream
    );
}

export function notificationEvidence(
    evidence: EnrichedClassification | undefined,
): boolean {
    return (
        evidence?.meaningful === true &&
        [
            'application_update',
            'dependency_update',
            'application_and_dependency_update',
            'security_update',
        ].includes(evidence.classification)
    );
}

export function notificationSummary(evidence: EnrichedClassification): string {
    const labels: Record<string, string> = {
        application_update: 'Application update',
        dependency_update: 'Dependency update',
        application_and_dependency_update: 'Application and dependency update',
        security_update: 'Security update',
    };

    const parts = [labels[evidence.classification] ?? 'Verified update'];

    const count = evidence.securityEvidence?.count;

    if (count && count > 0) {
        parts.push(`${count} CVE ${count === 1 ? 'fix' : 'fixes'}`);
    }

    if (evidence.changes.length > 0) {
        const changes = evidence.changes.length;

        parts.push(
            `${changes} package ${changes === 1 ? 'change' : 'changes'}`,
        );
    }

    if (evidence.baseEvidence?.changed) {
        parts.push('Inherited base changed');
    }

    if (evidence.securityEvidence?.status === 'incomplete') {
        parts.push('Security assessment incomplete');
    }

    return parts.join(' · ');
}

/**
 * Per-notification-trigger state.
 *
 * Pending and delivered candidate identities can be
 * persisted without storing registry evidence.
 *
 * In-flight claims are intentionally restored as
 * pending following an interrupted delivery.
 */
export class MeaningfulNotificationQueue {
    private readonly entries = new Map<string, Entry>();

    constructor(
        private readonly readEvidence: EvidenceReader,
        private readonly clock = Date.now,
        private readonly persist?: (entries: NotificationStateEntry[]) => void,
    ) {}

    snapshot(): NotificationStateEntry[] {
        return [...this.entries.values()].map((entry) => ({
            id: entry.id,
            key: entry.key,
            pending: entry.pending,
            sent: entry.sent,
            retryAfter: entry.retryAfter,
        }));
    }

    restore(input: unknown): void {
        if (!Array.isArray(input) || input.length > MAX_ENTRIES) {
            throw new Error('Invalid notification state');
        }

        const restored = new Map<string, Entry>();

        for (const item of input) {
            if (
                !item ||
                typeof item !== 'object' ||
                typeof item.id !== 'string' ||
                !item.id ||
                item.id.length > 1024 ||
                typeof item.key !== 'string' ||
                !/^[0-9a-f]{64}$/.test(item.key) ||
                typeof item.pending !== 'boolean' ||
                typeof item.sent !== 'boolean' ||
                (!item.pending && !item.sent) ||
                !Number.isSafeInteger(item.retryAfter) ||
                item.retryAfter < 0 ||
                restored.has(item.id)
            ) {
                throw new Error('Invalid notification state entry');
            }

            restored.set(item.id, {
                id: item.id,
                key: item.key,
                pending: item.pending,
                sent: item.sent,
                inFlight: false,
                retryAfter: Math.min(
                    item.retryAfter,
                    this.clock() + RETRY_INTERVAL,
                ),
            });
        }

        this.entries.clear();

        for (const [id, entry] of restored) {
            this.entries.set(id, entry);
        }
    }

    private save(): void {
        this.persist?.(this.snapshot());
    }

    observe(report: Report, once: boolean, eligible: Eligibility): void {
        const previous = this.persist
            ? JSON.stringify(this.snapshot())
            : undefined;

        this.observeReport(report, once, eligible);

        if (
            previous !== undefined &&
            previous !== JSON.stringify(this.snapshot())
        ) {
            this.save();
        }
    }

    private observeReport(
        report: Report,
        once: boolean,
        eligible: Eligibility,
    ): void {
        const container = report?.container;

        if (!container?.id || container.id.length > 1024) {
            return;
        }

        const target = classificationTarget(container);

        if (
            !requiresClassification(container) ||
            !target ||
            !eligible(container)
        ) {
            this.entries.delete(container.id);
            return;
        }

        const key = candidateKey(target.key);

        let entry = this.entries.get(container.id);

        if (entry && entry.key !== key) {
            this.entries.delete(container.id);
            entry = undefined;
        }

        if (entry) {
            if (entry.inFlight) return;

            if (!once) {
                entry.pending = true;
            } else if (report.changed && !entry.sent) {
                entry.pending = true;
            }

            return;
        }

        if (once && !report.changed) return;

        this.entries.set(container.id, {
            id: container.id,
            key,
            pending: true,
            sent: false,
            inFlight: false,
            retryAfter: 0,
        });

        this.trim();
    }

    private trim(): void {
        while (this.entries.size > MAX_ENTRIES) {
            const entries = [...this.entries.values()];

            const victim =
                entries.find(
                    (entry) => entry.sent && !entry.pending && !entry.inFlight,
                ) ?? entries.find((entry) => !entry.inFlight);

            if (!victim) break;

            this.entries.delete(victim.id);
        }
    }

    /**
     * Revalidate the stored container and immutable
     * candidate before reserving notification delivery.
     */
    claim(
        getContainer: ContainerReader,
        eligible: Eligibility,
    ): NotificationClaim[] {
        const claims: NotificationClaim[] = [];
        const now = this.clock();

        let removed = false;

        for (const entry of this.entries.values()) {
            if (claims.length >= MAX_CLAIMS) break;

            const current = getContainer(entry.id);

            const target = current ? classificationTarget(current) : undefined;

            if (
                !current ||
                !target ||
                !eligible(current) ||
                candidateKey(target.key) !== entry.key
            ) {
                this.entries.delete(entry.id);
                removed = true;
                continue;
            }

            if (!entry.pending || entry.inFlight || now < entry.retryAfter) {
                continue;
            }

            const evidence = this.readEvidence(current);

            if (!evidence || !notificationEvidence(evidence)) {
                continue;
            }

            entry.inFlight = true;

            let finished = false;

            claims.push({
                container: structuredClone(current),
                evidence: structuredClone(evidence),

                finish: (success) => {
                    if (finished) return;

                    finished = true;

                    if (this.entries.get(entry.id) !== entry) {
                        return;
                    }

                    entry.inFlight = false;

                    if (success) {
                        entry.sent = true;
                        entry.pending = false;
                        entry.retryAfter = 0;
                    } else {
                        entry.pending = true;
                        entry.retryAfter = this.clock() + RETRY_INTERVAL;
                    }

                    this.save();
                },
            });
        }

        if (removed) {
            this.save();
        }

        return claims;
    }
}
