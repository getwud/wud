import { createHash } from 'node:crypto';
import type { Container } from '../model/container';
import { isDigest } from '../registries/versionEvidence';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import { classificationTarget } from '../watchers/updateClassification';
import type { ClassificationTarget } from '../watchers/updateClassification';

const MAX_ENTRIES = 128;
const MAX_CLAIMS = 16;
const RETRY_INTERVAL = 60000;
const MAX_ACCEPTED_CANDIDATES = 8;
const ENRICHMENT_WAIT = 300000;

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
    scope?: string;
    reported?: string[][];
    acceptedCandidates?: string[];
    firstSeen?: number;
}

interface Entry extends NotificationStateEntry {
    inFlight: boolean;
}

export interface NotificationClaim {
    container: Container;
    evidence: EnrichedClassification | undefined;
    allowFallback?: boolean;
    finish: (success: boolean) => void;
}

function candidateKey(key: string): string {
    return createHash('sha256').update(key).digest('hex');
}

export function digestNotificationKey(
    container: Container,
): string | undefined {
    const { image, result, updateKind } = container;

    if (
        !requiresClassification(container) ||
        !image ||
        !isDigest(image.id) ||
        !isDigest(result?.digest) ||
        updateKind?.remoteValue !== result.digest ||
        result.tag !== image.tag.value
    ) {
        return undefined;
    }

    return candidateKey(
        JSON.stringify([
            'digest-notification-v1',
            image.registry.name,
            image.registry.url,
            image.name,
            image.id,
            image.os,
            image.architecture,
            image.variant ?? '',
            image.tag.value,
            updateKind.localValue,
            result.digest,
        ]),
    );
}

function rememberCandidate(entry: Entry, key: string): void {
    entry.acceptedCandidates = [
        key,
        ...(entry.acceptedCandidates ?? []).filter(
            (accepted) => accepted !== key,
        ),
    ].slice(0, MAX_ACCEPTED_CANDIDATES);
}

// Bounded, hashed evidence history: no raw image or package metadata on disk.
const MAX_REPORTED_FACTS = 32;
const MAX_REPORTED_SETS = 4;

function validHash(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function validHistory(value: unknown): value is string[][] {
    return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= MAX_REPORTED_SETS &&
        value.every(
            (set) =>
                Array.isArray(set) && set.length > 0 && set.every(validHash),
        ) &&
        value.reduce((total, set) => total + set.length, 0) <=
            MAX_REPORTED_FACTS
    );
}

function installedScope(target: ClassificationTarget): string {
    const { image } = target;
    return candidateKey(
        JSON.stringify([
            'notification-scope-v1',
            image.registry.name,
            image.registry.url,
            image.name,
            image.id,
            image.os,
            image.architecture,
            image.variant ?? '',
            image.tag.value,
            target.installedReference,
        ]),
    );
}

// Only compare evidence we can represent without confusing image identity
// with application/base equivalence. Unknown application state is not proof
// of unchanged application code; this compares the verified changes alone.
function verifiedFacts(evidence: EnrichedClassification): string[] | undefined {
    if (
        evidence.applicationChanged === true ||
        evidence.classification === 'application_update' ||
        evidence.classification === 'application_and_dependency_update' ||
        evidence.baseEvidence?.changed
    ) {
        return undefined;
    }
    const facts = new Set<string>();
    for (const change of evidence.changes) {
        if (
            !change.type ||
            !change.package ||
            (change.before !== null && typeof change.before !== 'string') ||
            (change.after !== null && typeof change.after !== 'string') ||
            change.before === change.after
        )
            return undefined;
        facts.add(
            candidateKey(
                JSON.stringify([
                    'package',
                    change.type,
                    change.package,
                    change.before,
                    change.after,
                ]),
            ),
        );
    }
    const security = evidence.securityEvidence;
    if (
        evidence.classification === 'security_update' ||
        (security && security.count > 0)
    ) {
        if (
            !security ||
            !['confirmed', 'incomplete'].includes(security.status) ||
            !Array.isArray(security.fixes) ||
            security.count <= 0
        )
            return undefined;
        const cves = new Set<string>();
        for (const fix of security.fixes) {
            if (
                !/^CVE-[0-9]{4}-[0-9]{4,}$/.test(fix.cve) ||
                !fix.package ||
                !fix.ecosystem ||
                !fix.before ||
                !fix.after
            )
                return undefined;
            cves.add(fix.cve);
            facts.add(
                candidateKey(
                    JSON.stringify([
                        'cve',
                        fix.cve,
                        fix.package,
                        fix.ecosystem,
                        fix.before,
                        fix.after,
                    ]),
                ),
            );
        }
        if (cves.size !== security.count) return undefined;
    }
    if (facts.size === 0) return undefined;
    const sorted = [...facts].sort();
    // Large updates still support exact equivalence without persisting an
    // unbounded number of individual hashes. Subset checks are conservative.
    return sorted.length <= MAX_REPORTED_FACTS
        ? sorted
        : [candidateKey(JSON.stringify(['complete-facts-v1', sorted]))];
}

function isCovered(facts: string[], prior: string[]): boolean {
    return facts.every((fact) => prior.includes(fact));
}

function rememberFacts(entry: Entry, facts: string[]): void {
    // Keep separate accepted sets; never infer that a combination of separate
    // deliveries was itself delivered. Prefer the latest/superset evidence.
    const history = [
        facts,
        ...(entry.reported ?? []).filter((old) => !isCovered(old, facts)),
    ];
    let remaining = MAX_REPORTED_FACTS;
    entry.reported = [];
    for (const set of history) {
        if (entry.reported.length >= MAX_REPORTED_SETS) break;
        if (set.length > remaining) continue;
        entry.reported.push([...set]);
        remaining -= set.length;
    }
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

export function enrichmentEvidenceReady(
    evidence: EnrichedClassification | undefined,
): boolean {
    return (
        notificationEvidence(evidence) ||
        (evidence?.classification === 'identical_platform_image' &&
            evidence.meaningful === false)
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
 * Append complete detail lines without replacing the existing message context.
 * Invalid or oversized details are omitted rather than truncated.
 */
export function appendNotificationDetails(
    body: string,
    evidence: EnrichedClassification | undefined,
    maxBytes = 3000,
): string {
    if (!evidence || !notificationEvidence(evidence)) return body;

    const validField = (value: unknown): value is string =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 160 &&
        value.trim() === value &&
        [...value].every((character) => {
            const code = character.codePointAt(0)!;
            return code >= 32 && (code < 127 || code > 159);
        });

    const append = (lines: string[], total: number, label: string) => {
        let details = '';
        let shown = 0;

        for (const line of lines) {
            const next = `${details}\n${line}`;
            const remaining = total - shown - 1;
            const omitted = remaining
                ? `\n${remaining} more ${label} not shown`
                : '';

            if (Buffer.byteLength(body + next + omitted) > maxBytes) break;

            details = next;
            shown++;
        }

        const omitted =
            shown < total ? `\n${total - shown} more ${label} not shown` : '';

        if (Buffer.byteLength(body + details + omitted) <= maxBytes) {
            body += details + omitted;
        }
    };

    const security = evidence.securityEvidence;

    if (security?.count && Array.isArray(security.fixes)) {
        const packages = new Map<string, Set<string>>();
        const cves = new Set<string>();

        for (const fix of security.fixes) {
            if (
                !validField(fix.package) ||
                !/^CVE-[0-9]{4}-[0-9]{4,}$/.test(fix.cve)
            ) {
                continue;
            }

            const ids = packages.get(fix.package) ?? new Set<string>();
            ids.add(fix.cve);
            packages.set(fix.package, ids);
            cves.add(fix.cve);
        }

        if (cves.size === security.count) {
            const lines = [...packages.entries()]
                .sort(([left], [right]) => left.localeCompare(right))
                .map(
                    ([name, ids]) =>
                        `- ${name}: ${ids.size} CVE${ids.size === 1 ? '' : 's'}`,
                );

            append(lines, lines.length, 'security packages');
        }
    }

    const lines: string[] = [];

    for (const change of evidence.changes) {
        if (
            !validField(change.package) ||
            (change.before !== null && !validField(change.before)) ||
            (change.after !== null && !validField(change.after)) ||
            change.before === change.after
        ) {
            continue;
        }

        const transition =
            change.before === null
                ? `added ${change.after}`
                : change.after === null
                  ? `removed ${change.before}`
                  : `${change.before} → ${change.after}`;

        lines.push(`- ${change.package}: ${transition}`);
    }

    append(lines, evidence.changes.length, 'package changes');

    return body;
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
        private readonly enrichUpdates = false,
        private readonly evidenceExpected = () => true,
    ) {}

    snapshot(): NotificationStateEntry[] {
        return [...this.entries.values()].map((entry) => ({
            id: entry.id,
            key: entry.key,
            pending: entry.pending,
            sent: entry.sent,
            retryAfter: entry.retryAfter,
            ...(entry.firstSeen !== undefined
                ? { firstSeen: entry.firstSeen }
                : {}),
            ...(entry.scope ? { scope: entry.scope } : {}),
            ...(entry.reported
                ? { reported: structuredClone(entry.reported) }
                : {}),
            ...(entry.acceptedCandidates
                ? { acceptedCandidates: [...entry.acceptedCandidates] }
                : {}),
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
                (item.scope !== undefined && !validHash(item.scope)) ||
                (item.reported !== undefined &&
                    (!validHash(item.scope) || !validHistory(item.reported))) ||
                (item.acceptedCandidates !== undefined &&
                    (!Array.isArray(item.acceptedCandidates) ||
                        item.acceptedCandidates.length === 0 ||
                        item.acceptedCandidates.length >
                            MAX_ACCEPTED_CANDIDATES ||
                        !item.acceptedCandidates.every(validHash))) ||
                (!item.pending &&
                    !item.sent &&
                    item.reported === undefined &&
                    item.acceptedCandidates === undefined) ||
                !Number.isSafeInteger(item.retryAfter) ||
                item.retryAfter < 0 ||
                (item.firstSeen !== undefined &&
                    (!Number.isSafeInteger(item.firstSeen) ||
                        item.firstSeen < 0)) ||
                restored.has(item.id)
            ) {
                throw new Error('Invalid notification state entry');
            }

            restored.set(item.id, {
                id: item.id,
                key: item.key,
                pending: item.pending,
                sent: item.sent,
                ...(item.scope ? { scope: item.scope } : {}),
                ...(item.reported
                    ? { reported: structuredClone(item.reported) }
                    : {}),
                ...(item.acceptedCandidates
                    ? { acceptedCandidates: [...item.acceptedCandidates] }
                    : {}),
                ...(this.enrichUpdates
                    ? {
                          firstSeen: Math.min(
                              item.firstSeen ?? this.clock(),
                              this.clock(),
                          ),
                      }
                    : {}),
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
        const key = this.enrichUpdates
            ? digestNotificationKey(container)
            : target && candidateKey(target.key);

        if (
            !requiresClassification(container) ||
            !key ||
            !eligible(container)
        ) {
            const previous = this.entries.get(container.id);
            if (once && (previous?.reported || previous?.acceptedCandidates)) {
                previous.pending = false;
            } else {
                this.entries.delete(container.id);
            }
            return;
        }

        const scope =
            !this.enrichUpdates && once && target
                ? installedScope(target)
                : undefined;
        let entry = this.entries.get(container.id);
        if (
            this.enrichUpdates &&
            entry &&
            target &&
            entry.key === candidateKey(target.key)
        ) {
            entry.key = key;
            if (once && entry.sent) rememberCandidate(entry, key);
        }
        const reported =
            scope && entry?.scope === scope ? entry.reported : undefined;
        const acceptedCandidates =
            this.enrichUpdates && once ? entry?.acceptedCandidates : undefined;

        if (entry && entry.key !== key) {
            this.entries.delete(container.id);
            entry = undefined;
        }

        if (entry) {
            if (entry.inFlight) return;

            if (scope !== entry.scope) {
                delete entry.reported;
                if (scope) entry.scope = scope;
                else delete entry.scope;
            }

            if (!once) {
                entry.pending = true;
            } else if ((this.enrichUpdates || report.changed) && !entry.sent) {
                entry.pending = true;
            }

            return;
        }

        if (!this.enrichUpdates && once && !report.changed && !reported) return;

        const sent = acceptedCandidates?.includes(key) ?? false;

        this.entries.set(container.id, {
            id: container.id,
            key,
            ...(scope ? { scope } : {}),
            ...(reported ? { reported } : {}),
            ...(acceptedCandidates ? { acceptedCandidates } : {}),
            pending: !sent && (this.enrichUpdates || !once || report.changed),
            sent,
            ...(this.enrichUpdates ? { firstSeen: this.clock() } : {}),
            inFlight: false,
            retryAfter: 0,
        });

        this.trim();
    }

    nextWake(): number | undefined {
        if (!this.enrichUpdates) return undefined;
        const deadlines = [...this.entries.values()]
            .filter((entry) => entry.pending && !entry.inFlight)
            .map((entry) =>
                Math.max(
                    entry.retryAfter,
                    (entry.firstSeen ?? this.clock()) + ENRICHMENT_WAIT,
                ),
            );
        return deadlines.length ? Math.min(...deadlines) : undefined;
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
            const key =
                current &&
                (this.enrichUpdates
                    ? digestNotificationKey(current)
                    : target && candidateKey(target.key));

            if (!current || !key || !eligible(current) || key !== entry.key) {
                if (
                    (current && entry.reported) ||
                    entry.acceptedCandidates ||
                    (this.enrichUpdates && entry.sent)
                ) {
                    if (entry.pending) {
                        entry.pending = false;
                        removed = true;
                    }
                } else {
                    this.entries.delete(entry.id);
                    removed = true;
                }
                continue;
            }

            if (!entry.pending || entry.inFlight || now < entry.retryAfter) {
                continue;
            }

            const evidence = this.readEvidence(current);
            const allowFallback =
                !target ||
                !this.evidenceExpected() ||
                now >= (entry.firstSeen ?? now) + ENRICHMENT_WAIT;
            if (
                this.enrichUpdates &&
                !allowFallback &&
                !enrichmentEvidenceReady(evidence)
            )
                continue;

            if (
                !this.enrichUpdates &&
                (!evidence || !notificationEvidence(evidence))
            ) {
                continue;
            }

            const facts =
                !this.enrichUpdates &&
                target &&
                evidence &&
                entry.scope === installedScope(target)
                    ? verifiedFacts(evidence)
                    : undefined;
            if (
                facts &&
                entry.reported?.some((prior) => isCovered(facts, prior))
            ) {
                // Not a delivery receipt. Keep pending so newly verified
                // evidence can become eligible without another digest change.
                continue;
            }
            const scope = entry.scope;
            entry.inFlight = true;

            let finished = false;

            claims.push({
                container: structuredClone(current),
                evidence: structuredClone(evidence),
                ...(this.enrichUpdates ? { allowFallback } : {}),

                finish: (success) => {
                    if (finished) return;

                    finished = true;

                    const replacement = this.entries.get(entry.id);
                    if (replacement !== entry) {
                        // Acknowledgement can arrive after a replacement report.
                        // Record facts, not delivery of that replacement.
                        if (
                            success &&
                            facts &&
                            scope &&
                            replacement?.scope === scope &&
                            !replacement.inFlight
                        ) {
                            rememberFacts(replacement, facts);
                            this.save();
                        }
                        if (success && this.enrichUpdates && replacement) {
                            rememberCandidate(replacement, entry.key);
                            if (
                                replacement.key === entry.key &&
                                !replacement.inFlight
                            ) {
                                replacement.sent = true;
                                replacement.pending = false;
                            }
                            this.save();
                        }
                        return;
                    }

                    entry.inFlight = false;

                    if (success) {
                        entry.sent = true;
                        entry.pending = false;
                        entry.retryAfter = 0;
                        if (facts && scope === entry.scope)
                            rememberFacts(entry, facts);
                        if (this.enrichUpdates)
                            rememberCandidate(entry, entry.key);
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
