import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface BarkConfiguration extends NotificationConfiguration {
    url?: string;
    devicekey?: string;
    group?: string;
    icon?: string;
    sound?: string;
    badge?: number;
    urltoopen?: string;
}

interface BarkPayload {
    device_key: string;
    body: string;
    title?: string;
    group?: string;
    icon?: string;
    sound?: string;
    badge?: number;
    url?: string;
}

/**
 * Bark Trigger implementation (iOS Push Notifications)
 */
class Bark extends NotificationTrigger {
    public configuration: BarkConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .replace(/\/$/, '')
                .default('https://api.day.app'),
            devicekey: this.joi.string().trim().required(),
            group: this.joi.string().default('WUD'),
            icon: this.joi.string().uri({ scheme: ['http', 'https'] }),
            sound: this.joi.string(),
            badge: this.joi.number().integer().min(0),
            urltoopen: this.joi.string().uri({ scheme: ['http', 'https'] }),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): BarkConfiguration {
        return {
            ...this.configuration,
            url: Bark.maskUrl(this.configuration.url),
            devicekey: Bark.mask(this.configuration.devicekey),
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(
            payload.title,
            payload.body,
            payload.container?.result?.link,
        );
    }

    /**
     * Send push notification via Bark API.
     */
    async sendMessage(
        title: string,
        bodyText: string,
        link?: string,
    ): Promise<unknown> {
        const payload: BarkPayload = {
            device_key: this.configuration.devicekey!,
            body: bodyText,
        };

        if (title) {
            payload.title = title;
        }
        if (this.configuration.group) {
            payload.group = this.configuration.group;
        }
        if (this.configuration.icon) {
            payload.icon = this.configuration.icon;
        }
        if (this.configuration.sound) {
            payload.sound = this.configuration.sound;
        }
        if (this.configuration.badge !== undefined) {
            payload.badge = this.configuration.badge;
        }

        const openUrl = this.configuration.urltoopen || link;
        if (openUrl) {
            payload.url = openUrl;
        }

        return httpPost(`${this.configuration.url}/push`, payload, {
            headers: {
                'Content-Type': 'application/json',
            },
        });
    }
}

export default Bark;
