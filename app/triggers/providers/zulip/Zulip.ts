import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface ZulipConfiguration extends NotificationConfiguration {
    url?: string;
    botemail?: string;
    apikey?: string;
    type?: 'stream' | 'direct';
    to?: string;
    topic?: string;
}

/**
 * Zulip Trigger implementation
 */
class Zulip extends NotificationTrigger {
    public configuration: ZulipConfiguration = {};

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
            botemail: this.joi.string().required(),
            apikey: this.joi.string().trim().required(),
            type: this.joi.string().valid('stream', 'direct').default('stream'),
            to: this.joi.string().required(),
            topic: this.joi.string().default('WUD Updates'),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): ZulipConfiguration {
        return {
            ...this.configuration,
            url: Zulip.maskUrl(this.configuration.url),
            apikey: Zulip.mask(this.configuration.apikey),
        };
    }

    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `**${title}**\n\n${body}` : body;
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(payload.text);
    }

    /**
     * Send message to Zulip Messages API.
     */
    async sendMessage(text: string): Promise<unknown> {
        const params = new URLSearchParams();
        params.append('type', this.configuration.type!);
        params.append('to', this.configuration.to!);
        if (this.configuration.type === 'stream') {
            params.append('topic', this.configuration.topic!);
        }
        params.append('content', text);

        const authBuffer = Buffer.from(
            `${this.configuration.botemail}:${this.configuration.apikey}`,
        ).toString('base64');

        return httpPost(
            `${this.configuration.url}/api/v1/messages`,
            params.toString(),
            {
                headers: {
                    Authorization: `Basic ${authBuffer}`,
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
            },
        );
    }
}

export default Zulip;
