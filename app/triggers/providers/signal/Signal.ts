import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface SignalConfiguration extends NotificationConfiguration {
    url?: string;
    number?: string;
    recipients?: string;
    apikey?: string;
}

/**
 * Signal Trigger implementation (via signal-cli-rest-api)
 */
class Signal extends NotificationTrigger {
    public configuration: SignalConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .replace(/\/$/, '')
                .required(),
            number: this.joi.string().required(),
            recipients: this.joi.string().required(),
            apikey: this.joi.string(),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): SignalConfiguration {
        return {
            ...this.configuration,
            url: Signal.maskUrl(this.configuration.url),
            number: Signal.mask(this.configuration.number),
            recipients: Signal.mask(this.configuration.recipients),
            apikey: this.configuration.apikey
                ? Signal.mask(this.configuration.apikey)
                : undefined,
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(payload.text);
    }

    /**
     * Send message via signal-cli REST API /v2/send endpoint.
     */
    async sendMessage(text: string): Promise<unknown> {
        const recipientsList = this.configuration
            .recipients!.split(',')
            .map((r) => r.trim())
            .filter((r) => r.length > 0);

        const payload = {
            message: text,
            number: this.configuration.number,
            recipients: recipientsList,
        };

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        };
        if (this.configuration.apikey) {
            headers.Authorization = `Bearer ${this.configuration.apikey}`;
        }

        return httpPost(`${this.configuration.url}/v2/send`, payload, {
            headers,
        });
    }
}

export default Signal;
