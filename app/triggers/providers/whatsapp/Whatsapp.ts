import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

const DEFAULT_GRAPH_URL = 'https://graph.facebook.com/v19.0';

export interface WhatsappConfiguration extends NotificationConfiguration {
    phonenumberid?: string;
    token?: string;
    recipient?: string;
    url?: string;
}

/**
 * WhatsApp Trigger implementation (via Meta WhatsApp Cloud API)
 */
class Whatsapp extends NotificationTrigger {
    public configuration: WhatsappConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            phonenumberid: this.joi.string().trim().required(),
            token: this.joi.string().trim().required(),
            recipient: this.joi.string().trim().required(),
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .replace(/\/$/, '')
                .default(DEFAULT_GRAPH_URL),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): WhatsappConfiguration {
        return {
            ...this.configuration,
            url: Whatsapp.maskUrl(this.configuration.url),
            phonenumberid: Whatsapp.mask(this.configuration.phonenumberid),
            token: Whatsapp.mask(this.configuration.token),
            recipient: Whatsapp.mask(this.configuration.recipient),
        };
    }

    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `*${title}*\n\n${body}` : body;
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(payload.text);
    }

    /**
     * Send message via WhatsApp Cloud API.
     */
    async sendMessage(text: string): Promise<unknown> {
        const endpoint = `${this.configuration.url}/${this.configuration.phonenumberid}/messages`;
        const payload = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: this.configuration.recipient,
            type: 'text',
            text: {
                preview_url: true,
                body: text,
            },
        };

        return httpPost(endpoint, payload, {
            headers: {
                Authorization: `Bearer ${this.configuration.token}`,
                'Content-Type': 'application/json',
            },
        });
    }
}

export default Whatsapp;
