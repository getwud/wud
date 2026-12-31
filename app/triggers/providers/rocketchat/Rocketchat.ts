import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface RocketchatConfiguration extends NotificationConfiguration {
    url?: string;
    user?: {
        id?: string;
    };
    auth?: {
        token?: string;
    };
    channel?: string;
    alias?: string;
    avatar?: string;
    emoji?: string;
    parse?: {
        urls?: boolean;
    };
}

interface RocketchatMessageBody {
    channel: string;
    text: string;
    alias?: string;
    avatar?: string;
    emoji?: string;
    parseUrls?: boolean;
}

/**
 * Rocket Chat Trigger implementation
 */
class Rocketchat extends NotificationTrigger {
    public configuration: RocketchatConfiguration = {};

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
            user: this.joi.object({
                id: this.joi.string().required(),
            }),
            auth: this.joi.object({
                token: this.joi.string().trim().required(),
            }),
            channel: this.joi.string().required(),
            alias: this.joi.string(),
            avatar: this.joi.string(),
            emoji: this.joi.string(),
            parse: this.joi.object({
                urls: this.joi.boolean(),
            }),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): RocketchatConfiguration {
        return {
            ...this.configuration,
            url: Rocketchat.maskUrl(this.configuration.url),
            auth: {
                token: Rocketchat.mask(this.configuration.auth?.token),
            },
            user: {
                id: Rocketchat.mask(this.configuration.user?.id),
            },
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.postMessage(payload.text);
    }

    /**
     * Send message through the Rocket Chat API.
     */
    async postMessage(text: string): Promise<unknown> {
        const data = this.buildMessageBody(text);
        const options = this.buildRequestOptions();

        return httpPost(
            `${this.configuration.url}/api/v1/chat.postMessage`,
            data,
            options,
        );
    }

    /**
     * Build the message body with all configuration options.
     */
    buildMessageBody(text: string): RocketchatMessageBody {
        const body: RocketchatMessageBody = {
            channel: this.configuration.channel!,
            text,
        };
        if (this.configuration.alias) {
            body.alias = this.configuration.alias;
        }
        if (this.configuration.avatar) {
            body.avatar = this.configuration.avatar;
        }
        if (this.configuration.emoji) {
            body.emoji = this.configuration.emoji;
        }
        if (this.configuration.parse?.urls) {
            body.parseUrls = this.configuration.parse.urls;
        }

        return body;
    }

    /**
     * Build HTTP request options for Rocket Chat API.
     */
    buildRequestOptions(): { headers: Record<string, string> } {
        return {
            headers: {
                'X-User-Id': this.configuration.user!.id!,
                'X-Auth-Token': this.configuration.auth!.token!,
                'content-type': 'application/json',
                accept: 'application/json',
            },
        };
    }
}

export default Rocketchat;
