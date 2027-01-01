import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface MattermostConfiguration extends NotificationConfiguration {
    url?: string;
    channel?: string;
    username?: string;
    iconurl?: string;
}

interface MattermostPayload {
    text: string;
    channel?: string;
    username?: string;
    icon_url?: string;
}

/**
 * Mattermost Trigger implementation
 */
class Mattermost extends NotificationTrigger {
    public configuration: MattermostConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .required(),
            channel: this.joi.string(),
            username: this.joi.string().default('WUD'),
            iconurl: this.joi.string().uri({ scheme: ['http', 'https'] }),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): MattermostConfiguration {
        return {
            ...this.configuration,
            url: Mattermost.mask(this.configuration.url),
        };
    }

    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `### ${title}\n${body}` : body;
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(payload.text);
    }

    /**
     * Send message to Mattermost incoming webhook.
     */
    async sendMessage(text: string): Promise<unknown> {
        const payload: MattermostPayload = {
            text,
        };
        if (this.configuration.channel) {
            payload.channel = this.configuration.channel;
        }
        if (this.configuration.username) {
            payload.username = this.configuration.username;
        }
        if (this.configuration.iconurl) {
            payload.icon_url = this.configuration.iconurl;
        }

        return httpPost(this.configuration.url!, payload, {
            headers: {
                'Content-Type': 'application/json',
            },
            responseType: 'text',
        });
    }
}

export default Mattermost;
