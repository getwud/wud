import { httpPost } from '../../../http/client';
import { type Container } from '../../../model/container';
import { type RollbackReport } from '../Trigger';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationMode,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface HomeassistantConfiguration extends NotificationConfiguration {
    url?: string;
    event?: string;
}

export interface HomeassistantWebhookPayload {
    event?: string;
    mode: NotificationMode;
    title: string;
    message: string;
    container?: Container;
    count?: number;
    containers?: Container[];
    rollbackReport?: RollbackReport;
}

/**
 * Home Assistant Webhook Trigger implementation
 */
class Homeassistant extends NotificationTrigger {
    public configuration: HomeassistantConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .required(),
            event: this.joi.string().default('wud_container_update'),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): HomeassistantConfiguration {
        return {
            ...this.configuration,
            url: Homeassistant.mask(this.configuration.url),
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        const webhookPayload: HomeassistantWebhookPayload = {
            event: this.configuration.event,
            mode: payload.mode,
            title: payload.title,
            message: payload.body,
        };

        if (payload.mode === 'simple') {
            webhookPayload.container = payload.container;
        } else if (payload.mode === 'batch') {
            webhookPayload.count = payload.containers?.length ?? 0;
            webhookPayload.containers = payload.containers;
        } else if (payload.mode === 'rollback') {
            webhookPayload.rollbackReport = payload.rollbackReport;
        }

        return this.sendWebhook(webhookPayload);
    }

    /**
     * Send HTTP POST to Home Assistant webhook.
     */
    async sendWebhook(payload: HomeassistantWebhookPayload): Promise<unknown> {
        return httpPost(this.configuration.url!, payload, {
            headers: {
                'Content-Type': 'application/json',
            },
        });
    }
}

export default Homeassistant;
