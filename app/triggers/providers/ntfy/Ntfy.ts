import { openMeaningfulNotificationState } from '../../meaningfulNotificationState';
import axios, { AxiosRequestConfig } from 'axios';
import { isDeepStrictEqual } from 'node:util';
import Trigger, { TriggerConfiguration, RollbackReport } from '../Trigger';
import { Container } from '../../../model/container';
import type { ContainerReport } from '../Trigger';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import {
    classificationEnabled,
    readUpdateClassification,
} from '../../../watchers/classificationRuntime';
import { classificationTarget } from '../../../watchers/updateClassification';
import { withVersionEvidence } from '../../../watchers/versionEvidence';
import {
    appendNotificationDetails,
    digestNotificationKey,
    enrichmentEvidenceReady,
    MeaningfulNotificationQueue,
    notificationEvidence,
    notificationSummary,
    requiresClassification,
} from '../../meaningfulNotifications';
import type { NotificationClaim } from '../../meaningfulNotifications';

export interface NtfyAuthConfiguration {
    user?: string;
    password?: string;
    token?: string;
}

export interface NtfyConfiguration extends TriggerConfiguration {
    url?: string;
    topic?: string;
    priority?: number;
    tags?: string[];
    icon?: string;
    click?: string;
    markdown?: boolean;
    meaningfulonly?: boolean;
    enrichupdates?: boolean;
    auth?: NtfyAuthConfiguration;
}

export interface NtfyMessageBody {
    topic?: string;
    title?: string;
    message?: string;
    priority?: number;
    tags?: string[];
    icon?: string;
    click?: string;
    markdown?: boolean;
}

/**
 * Ntfy Trigger implementation
 */
class Ntfy extends Trigger {
    public configuration: NtfyConfiguration = {};

    private meaningfulQueue = new MeaningfulNotificationQueue(
        readUpdateClassification,
    );

    private readonly meaningfulSummaries = new WeakMap<Container, string>();

    private readonly classificationDetails = new WeakMap<
        Container,
        NonNullable<ReturnType<typeof readUpdateClassification>>
    >();

    private classificationStopped = false;
    private evidenceSubscribed = false;
    private flushing = false;
    private flushRequested = false;
    private deadlineWake?: ReturnType<typeof setTimeout>;

    private scheduleDeadline(): void {
        clearTimeout(this.deadlineWake);
        this.deadlineWake = undefined;
        if (!this.enrichUpdates() || this.classificationStopped) return;
        const deadline = this.meaningfulQueue.nextWake();
        if (deadline === undefined) return;
        this.deadlineWake = setTimeout(
            () => {
                void this.flushMeaningfulNotifications();
            },
            Math.max(1000, deadline - Date.now()),
        );
        this.deadlineWake.unref();
    }

    private meaningfulOnly(): boolean {
        return this.configuration.meaningfulonly === true;
    }

    private enrichUpdates(): boolean {
        return this.configuration.enrichupdates === true;
    }

    private usesClassificationQueue(): boolean {
        return this.meaningfulOnly() || this.enrichUpdates();
    }

    private queuesContainer(container: Container): boolean {
        return this.enrichUpdates()
            ? digestNotificationKey(container) !== undefined
            : requiresClassification(container);
    }

    private readonly evidenceChanged = () => {
        void this.flushMeaningfulNotifications();
    };

    async init(): Promise<void> {
        this.classificationStopped = false;

        if (
            this.usesClassificationQueue() &&
            this.configuration.auto &&
            this.getSubscribedEvents().includes('available')
        ) {
            this.restoreMeaningfulNotifications();
        }

        await super.init();

        if (
            this.usesClassificationQueue() &&
            this.configuration.auto &&
            this.getSubscribedEvents().includes('available')
        ) {
            if (this.meaningfulOnly() && !classificationEnabled()) {
                this.log.warn(
                    'meaningfulonly requires update classification; digest notifications will be withheld until evidence is enabled',
                );
            }

            if (!this.evidenceSubscribed) {
                event.registerVersionEvidenceChanged(this.evidenceChanged);

                this.evidenceSubscribed = true;
            }
            this.scheduleDeadline();
        }
    }

    private describePublisherComparison(
        evidence: NonNullable<ReturnType<typeof readUpdateClassification>>,
    ): string | undefined {
        const comparison = evidence.publisherComparison;

        if (!comparison) return undefined;

        const component = comparison.component;
        const lines = [
            `Publisher source comparison (${comparison.commitCount} commits):`,
        ];

        if (component) {
            lines.push(
                component.before === component.after
                    ? `${component.name} unchanged at ${component.after}`
                    : `${component.name}: ${component.before} → ${component.after}`,
            );
        }

        lines.push(
            ...comparison.highlights.map((item) => `- ${item}`),
            `Source: ${comparison.url}`,
        );

        return lines.join('\n');
    }

    private describePublisherBuild(container: Container): string | undefined {
        const versions = withVersionEvidence(container).versionEvidence;
        if (
            versions?.installed?.kind !== 'build' ||
            versions.available?.kind !== 'build'
        ) {
            return undefined;
        }

        const before = versions.installed.metadata;
        const after = versions.available.metadata;
        if (
            before.source !== after.source ||
            !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(after.source) ||
            !/^[0-9a-f]{40}$/.test(before.revision) ||
            !/^[0-9a-f]{40}$/.test(after.revision) ||
            before.revision === after.revision
        ) {
            return undefined;
        }

        const comparison = `Publisher source comparison: ${after.source}/compare/${before.revision}...${after.revision}`;
        if (
            !before.component ||
            before.component !== after.component ||
            !before.componentVersion ||
            !after.componentVersion
        ) {
            return comparison;
        }
        const versionsSummary =
            before.componentVersion === after.componentVersion
                ? `${after.component} unchanged at ${after.componentVersion}`
                : `${after.component} ${before.componentVersion} → ${after.componentVersion}`;
        return `${versionsSummary}\n${comparison}`;
    }

    private restoreMeaningfulNotifications(): void {
        try {
            const storage = openMeaningfulNotificationState({
                id: this.getId(),
                url: this.configuration.url ?? '',
                topic: this.configuration.topic ?? '',
            });

            const queue = new MeaningfulNotificationQueue(
                readUpdateClassification,
                Date.now,
                (entries) => {
                    try {
                        storage.save(entries);
                    } catch {
                        this.log.warn(
                            'Unable to persist meaningful notification state',
                        );
                    }
                },
                this.enrichUpdates(),
                classificationEnabled,
            );

            try {
                queue.restore(storage.load());
            } catch {
                this.log.warn(
                    'Unable to restore meaningful notification state',
                );
            }

            this.meaningfulQueue = queue;
        } catch {
            this.meaningfulQueue = new MeaningfulNotificationQueue(
                readUpdateClassification,
                Date.now,
                undefined,
                this.enrichUpdates(),
                classificationEnabled,
            );
            this.log.warn(
                'Meaningful notification persistence unavailable; using in-memory state',
            );
        }
    }

    async deregisterComponent(): Promise<void> {
        this.classificationStopped = true;
        clearTimeout(this.deadlineWake);
        this.deadlineWake = undefined;

        if (this.evidenceSubscribed) {
            event.unregisterVersionEvidenceChanged(this.evidenceChanged);

            this.evidenceSubscribed = false;
        }

        this.meaningfulQueue = new MeaningfulNotificationQueue(
            readUpdateClassification,
        );

        await super.deregisterComponent();
    }

    private readonly meaningfulEligible = (container: Container): boolean => {
        return (
            container.updateAvailable === true &&
            container.error === undefined &&
            !container.isSnoozed &&
            this.queuesContainer(container) &&
            this.getSubscribedEvents(container).includes('available') &&
            this.isTriggerContainerMatch(container)
        );
    };

    /**
     * Automatic availability reports only. Direct trigger
     * calls and update lifecycle notifications bypass this.
     */
    async handleContainerReport(report: ContainerReport): Promise<void> {
        if (!this.usesClassificationQueue()) {
            return super.handleContainerReport(report);
        }

        if (this.classificationStopped || !report?.container) {
            return;
        }

        this.meaningfulQueue.observe(
            report,
            this.configuration.once === true,
            this.meaningfulEligible,
        );

        if (!this.queuesContainer(report.container)) {
            await super.handleContainerReport(report);
        }

        await this.flushMeaningfulNotifications();
    }

    async handleContainerReports(reports: ContainerReport[]): Promise<void> {
        if (!this.usesClassificationQueue()) {
            return super.handleContainerReports(reports);
        }

        if (this.classificationStopped) return;

        const ordinary: ContainerReport[] = [];

        for (const report of reports) {
            if (!report?.container) continue;

            this.meaningfulQueue.observe(
                report,
                this.configuration.once === true,
                this.meaningfulEligible,
            );

            if (!this.queuesContainer(report.container)) {
                ordinary.push(report);
            }
        }

        if (ordinary.length > 0) {
            await super.handleContainerReports(ordinary);
        }

        await this.flushMeaningfulNotifications();
    }

    /**
     * Recheck the exact current candidate before sending.
     * Never deliver evidence for a removed, updated,
     * snoozed or otherwise ineligible container.
     */
    private prepareClaim(claim: NotificationClaim): Container | undefined {
        if (this.classificationStopped) return undefined;

        const current = storeContainer.getContainer(claim.container.id);

        if (!current || !this.meaningfulEligible(current)) {
            return undefined;
        }

        const evidence = readUpdateClassification(current);

        if (this.enrichUpdates()) {
            if (
                digestNotificationKey(current) !==
                digestNotificationKey(claim.container)
            ) {
                return undefined;
            }
            if (!claim.allowFallback && !enrichmentEvidenceReady(evidence))
                return undefined;
            const fallbackReason =
                evidence?.classification === 'unverified' &&
                evidence.reason.includes('publisher inventory')
                    ? evidence.reason
                    : undefined;
            const summary =
                evidence && notificationEvidence(evidence)
                    ? notificationSummary(evidence)
                    : evidence?.classification === 'identical_platform_image' &&
                        evidence.meaningful === false
                      ? 'Verified identical platform image'
                      : 'Image digest changed. Functional and security details are not yet verified.';
            const copy = structuredClone(current);
            const release =
                evidence && notificationEvidence(evidence)
                    ? evidence.release
                    : undefined;
            const releaseDetails = release
                ? [
                      `Application: ${release.installedVersion} → ${release.availableVersion}`,
                      ...release.highlights
                          .slice(0, 4)
                          .map((item) => `- ${item}`),
                      `Release notes: ${release.url}`,
                  ].join('\n')
                : undefined;
            const publisherBuild =
                (evidence && this.describePublisherComparison(evidence)) ??
                this.describePublisherBuild(current);
            this.meaningfulSummaries.set(
                copy,
                [summary, releaseDetails, publisherBuild, fallbackReason]
                    .filter(Boolean)
                    .join('\n'),
            );
            if (evidence && notificationEvidence(evidence)) {
                this.classificationDetails.set(copy, evidence);
            }

            return copy;
        }

        if (
            classificationTarget(current)?.key !==
                classificationTarget(claim.container)?.key ||
            !evidence ||
            !notificationEvidence(evidence) ||
            !isDeepStrictEqual(
                JSON.parse(JSON.stringify(evidence)),
                JSON.parse(JSON.stringify(claim.evidence)),
            )
        ) {
            return undefined;
        }

        const copy = structuredClone(current);
        this.meaningfulSummaries.set(
            copy,
            [
                notificationSummary(evidence),
                this.describePublisherComparison(evidence),
            ]
                .filter(Boolean)
                .join('\n'),
        );
        this.classificationDetails.set(copy, evidence);

        return copy;
    }

    private async deliverClaims(claims: NotificationClaim[]): Promise<void> {
        if (this.configuration.mode?.toLowerCase() === 'batch') {
            const prepared: Container[] = [];
            const accepted: NotificationClaim[] = [];

            try {
                for (const claim of claims) {
                    const container = this.prepareClaim(claim);

                    if (!container) {
                        claim.finish(false);
                        continue;
                    }

                    prepared.push(container);
                    accepted.push(claim);
                }

                if (prepared.length > 0) {
                    await this.triggerBatch(prepared);

                    accepted.forEach((claim) => claim.finish(true));
                }
            } catch {
                claims.forEach((claim) => claim.finish(false));

                this.log.warn(
                    'Deferred ntfy batch delivery failed; retained for retry',
                );
            }

            return;
        }

        for (const claim of claims) {
            try {
                const container = this.prepareClaim(claim);

                if (!container) {
                    claim.finish(false);
                    continue;
                }

                await this.trigger(container);

                claim.finish(true);

                this.increasePrometheusTriggerCounter('success');
            } catch {
                claim.finish(false);

                this.log.warn(
                    'Deferred ntfy delivery failed; retained for retry',
                );

                this.increasePrometheusTriggerCounter('error');
            }
        }
    }

    /**
     * Share existing watcher/evidence events instead of
     * creating an independent polling timer.
     */
    async flushMeaningfulNotifications(): Promise<void> {
        if (
            !this.usesClassificationQueue() ||
            this.classificationStopped ||
            (this.meaningfulOnly() && !classificationEnabled())
        ) {
            return;
        }

        if (this.flushing) {
            this.flushRequested = true;
            return;
        }

        this.flushing = true;

        try {
            do {
                this.flushRequested = false;

                const claims = this.meaningfulQueue.claim(
                    storeContainer.getContainer,
                    this.meaningfulEligible,
                );

                if (claims.length > 0) {
                    await this.deliverClaims(claims);
                }
            } while (this.flushRequested && !this.classificationStopped);
        } catch {
            this.log.warn('Unable to process deferred ntfy notifications');
        } finally {
            this.flushing = false;
            this.scheduleDeadline();
        }
    }

    /**
     * Add classification context only to claimed automatic
     * notifications. Existing templates remain the prefix.
     */
    private classifiedBody(container: Container): string {
        const body = super.renderSimpleBody(container);
        const summary = this.meaningfulSummaries.get(container);

        return summary ? `${body}\n${summary}` : body;
    }

    renderSimpleBody(container: Container): string {
        return appendNotificationDetails(
            this.classifiedBody(container),
            this.classificationDetails.get(container),
        );
    }

    renderBatchBody(containers: Container[]): string {
        const bodies = containers.map((container) =>
            this.classifiedBody(container),
        );
        const render = () => bodies.map((body) => `- ${body}\n`).join('\n');
        let remaining = Math.max(0, 3000 - Buffer.byteLength(render()));

        for (const [index, container] of containers.entries()) {
            const before = Buffer.byteLength(bodies[index]);

            bodies[index] = appendNotificationDetails(
                bodies[index],
                this.classificationDetails.get(container),
                before + remaining,
            );
            remaining -= Buffer.byteLength(bodies[index]) - before;
        }

        return render();
    }

    /**
     * Get the Trigger configuration schema.
     * @returns {*}
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({
                    scheme: ['http', 'https'],
                })
                .default('https://ntfy.sh'),
            topic: this.joi.string(),
            priority: this.joi.number().integer().min(0).max(5),
            tags: this.joi
                .alternatives([
                    this.joi.array().items(this.joi.string()),
                    this.joi
                        .string()
                        .empty('')
                        .custom((value: string) =>
                            value.split(',').map((t) => t.trim()),
                        ),
                ])
                .default([]),
            icon: this.joi
                .string()
                .uri({
                    scheme: ['http', 'https'],
                })
                .allow('')
                .default(''),
            click: this.joi.string().allow(''),
            markdown: this.joi.boolean().default(false),
            meaningfulonly: this.joi.boolean().optional(),
            enrichupdates: this.joi
                .boolean()
                .optional()
                .when('meaningfulonly', {
                    is: true,
                    then: this.joi.invalid(true),
                }),
            auth: this.joi.object({
                user: this.joi.string(),
                password: this.joi.string(),
                token: this.joi.string(),
            }),
        });
    }

    /**
     * Sanitize sensitive data
     * @returns {*}
     */
    maskConfiguration(): NtfyConfiguration {
        return {
            ...this.configuration,
            auth: this.configuration.auth
                ? {
                      user: Ntfy.mask(this.configuration.auth.user),
                      password: Ntfy.mask(this.configuration.auth.password),
                      token: Ntfy.mask(this.configuration.auth.token),
                  }
                : undefined,
        };
    }

    /**
     * Send an HTTP Request to Ntfy.
     * @param container the container
     * @returns {Promise<unknown>}
     */
    async trigger(container: Container): Promise<void> {
        const body: NtfyMessageBody = {
            topic: this.configuration.topic,
            title: this.renderSimpleTitle(container),
            message: this.renderSimpleBody(container),
            priority: this.configuration.priority,
        };
        if (this.configuration.tags && this.configuration.tags.length > 0) {
            body.tags = this.configuration.tags;
        }
        if (this.configuration.icon) {
            body.icon = this.configuration.icon;
        }
        if (this.configuration.click) {
            const click = this.renderTemplate(
                this.configuration.click,
                container,
            );
            if (click) {
                body.click = click;
            }
        }
        if (this.configuration.markdown) {
            body.markdown = true;
        }
        if (this.meaningfulSummaries.has(container)) {
            await this.sendHttpRequest(body, 15000);
        } else {
            await this.sendHttpRequest(body);
        }
    }

    /**
     * Send an HTTP Request to Ntfy.
     * @param containers
     * @returns {Promise<void>}
     */
    async triggerBatch(containers: Container[]): Promise<void> {
        const body: NtfyMessageBody = {
            topic: this.configuration.topic,
            title: this.renderBatchTitle(containers),
            message: this.renderBatchBody(containers),
            priority: this.configuration.priority,
        };
        if (this.configuration.tags && this.configuration.tags.length > 0) {
            body.tags = this.configuration.tags;
        }
        if (this.configuration.icon) {
            body.icon = this.configuration.icon;
        }
        if (this.configuration.click) {
            const click = this.renderBatch(
                this.configuration.click,
                containers,
            );
            if (click) {
                body.click = click;
            }
        }
        if (this.configuration.markdown) {
            body.markdown = true;
        }
        if (
            containers.some((container) =>
                this.meaningfulSummaries.has(container),
            )
        ) {
            await this.sendHttpRequest(body, 15000);
        } else {
            await this.sendHttpRequest(body);
        }
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Send a rollback notification to Ntfy.
     * @param rollbackReport the rollback report
     * @returns {Promise<void>}
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<void> {
        const body: NtfyMessageBody = {
            topic: this.configuration.topic,
            title: this.renderRollbackTitle(rollbackReport),
            message: this.renderRollbackBody(rollbackReport),
            priority: this.configuration.priority,
        };
        if (this.configuration.tags && this.configuration.tags.length > 0) {
            body.tags = this.configuration.tags;
        }
        if (this.configuration.icon) {
            body.icon = this.configuration.icon;
        }
        if (this.configuration.click) {
            const click = rollbackReport.container
                ? this.renderTemplate(
                      this.configuration.click,
                      rollbackReport.container,
                  )
                : this.configuration.click;
            if (click) {
                body.click = click;
            }
        }
        if (this.configuration.markdown) {
            body.markdown = true;
        }
        await this.sendHttpRequest(body);
    }

    /**
     * Send http request to Ntfy.
     * @param body
     * @returns {Promise<unknown>}
     */
    async sendHttpRequest(
        body: NtfyMessageBody,
        timeout?: number,
    ): Promise<unknown> {
        const options: AxiosRequestConfig = {
            method: 'POST',
            url: this.configuration.url,
            headers: {
                'Content-Type': 'application/json',
            },
            data: body,
            ...(timeout !== undefined ? { timeout } : {}),
        };
        if (
            this.configuration.auth &&
            this.configuration.auth.user &&
            this.configuration.auth.password
        ) {
            options.auth = {
                username: this.configuration.auth.user,
                password: this.configuration.auth.password,
            };
        }
        if (this.configuration.auth && this.configuration.auth.token) {
            options.headers = {
                ...options.headers,
                Authorization: `Bearer ${this.configuration.auth.token}`,
            };
        }
        const response = await axios(options);
        return response.data;
    }
}

export default Ntfy;
