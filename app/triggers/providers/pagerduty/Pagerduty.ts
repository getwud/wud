import { httpPost } from '../../../http/client';
import { type Container } from '../../../model/container';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

const PAGERDUTY_EVENTS_API = 'https://events.pagerduty.com/v2/enqueue';

type PagerdutySeverity = 'info' | 'warning' | 'error' | 'critical';

export interface PagerdutyConfiguration extends NotificationConfiguration {
    routingkey?: string;
    severity?: PagerdutySeverity;
    source?: string;
}

interface PagerdutyEventPayload {
    routing_key?: string;
    event_action: 'trigger';
    payload: {
        summary: string;
        source?: string;
        severity?: string;
        custom_details: {
            message: string;
            containerName?: string;
            watcher?: string;
            local?: string;
            remote?: string;
            link?: string;
        };
    };
}

/**
 * PagerDuty Trigger implementation (Events API v2)
 */
class Pagerduty extends NotificationTrigger {
    public configuration: PagerdutyConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            routingkey: this.joi.string().trim().required(),
            severity: this.joi
                .string()
                .valid('info', 'warning', 'error', 'critical')
                .default('info'),
            source: this.joi.string().default('WUD'),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): PagerdutyConfiguration {
        return {
            ...this.configuration,
            routingkey: Pagerduty.mask(this.configuration.routingkey),
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        let summary = payload.title;
        if (this.configuration.disabletitle) {
            if (payload.mode === 'simple') {
                summary = `Update available for ${payload.container?.name}`;
            } else if (payload.mode === 'batch') {
                summary = `${payload.containers?.length} container updates available`;
            } else {
                summary = `Rollback for ${payload.rollbackReport?.container?.name || 'container'}`;
            }
        }
        const container =
            payload.mode === 'rollback'
                ? payload.rollbackReport?.container
                : payload.container;
        const severity = payload.mode === 'rollback' ? 'warning' : undefined;
        return this.sendEvent(summary, payload.body, container, severity);
    }

    /**
     * Send event to PagerDuty Events API v2.
     */
    async sendEvent(
        summary: string,
        details: string,
        container?: Container,
        severity?: PagerdutySeverity,
    ): Promise<unknown> {
        const payload: PagerdutyEventPayload = {
            routing_key: this.configuration.routingkey,
            event_action: 'trigger',
            payload: {
                summary,
                source: this.configuration.source,
                severity: severity || this.configuration.severity,
                custom_details: {
                    message: details,
                },
            },
        };

        if (container) {
            payload.payload.custom_details.containerName = container.name;
            payload.payload.custom_details.watcher = container.watcher;
            if (container.updateKind) {
                payload.payload.custom_details.local =
                    container.updateKind.localValue;
                payload.payload.custom_details.remote =
                    container.updateKind.remoteValue;
            }
            if (container.result?.link) {
                payload.payload.custom_details.link = container.result.link;
            }
        }

        return httpPost(PAGERDUTY_EVENTS_API, payload, {
            headers: {
                'Content-Type': 'application/json',
            },
        });
    }
}

export default Pagerduty;
