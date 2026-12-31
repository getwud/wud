import { httpGet } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface UptimekumaConfiguration extends NotificationConfiguration {
    url?: string;
    status?: 'up' | 'down';
    msg?: string;
}

/**
 * Uptime Kuma Trigger implementation (Push Monitors)
 */
class Uptimekuma extends NotificationTrigger {
    public configuration: UptimekumaConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .required(),
            status: this.joi.string().valid('up', 'down').default('up'),
            msg: this.joi.string(),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): UptimekumaConfiguration {
        return {
            ...this.configuration,
            url: Uptimekuma.mask(this.configuration.url),
        };
    }

    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `${title}: ${body}` : body;
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        const msg = this.configuration.msg || payload.text;
        return this.sendPush(msg);
    }

    /**
     * Send HTTP GET request to Uptime Kuma Push Monitor.
     */
    async sendPush(msg: string): Promise<unknown> {
        return httpGet(this.configuration.url!, {
            params: {
                status: this.configuration.status,
                msg: msg.substring(0, 200), // Kuma displays short status messages nicely
            },
        });
    }
}

export default Uptimekuma;
