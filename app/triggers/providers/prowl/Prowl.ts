import { httpPost } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationMode,
    type NotificationPayload,
} from '../NotificationTrigger';

const PROWL_API_URL = 'https://api.prowlapp.com/publicapi/add';

const PROWL_FALLBACK_TITLES: Record<NotificationMode, string> = {
    simple: 'Update',
    batch: 'Batch Updates',
    rollback: 'Rollback',
};

export interface ProwlConfiguration extends NotificationConfiguration {
    apikey?: string;
    priority?: number;
    application?: string;
    url?: string;
    openurl?: string;
    providerkey?: string;
}

/**
 * Prowl Trigger implementation (iOS Push Notifications)
 */
class Prowl extends NotificationTrigger {
    public configuration: ProwlConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            apikey: this.joi.string().trim().required(),
            priority: this.joi.number().integer().min(-2).max(2).default(0),
            application: this.joi.string().default('WUD'),
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .default(PROWL_API_URL),
            openurl: this.joi.string().uri({ scheme: ['http', 'https'] }),
            providerkey: this.joi.string().trim(),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): ProwlConfiguration {
        return {
            ...this.configuration,
            url: Prowl.maskUrl(this.configuration.url),
            apikey: Prowl.mask(this.configuration.apikey),
            providerkey: this.configuration.providerkey
                ? Prowl.mask(this.configuration.providerkey)
                : undefined,
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        const title = this.configuration.disabletitle
            ? PROWL_FALLBACK_TITLES[payload.mode]
            : payload.title;
        return this.sendMessage(
            title,
            payload.body,
            payload.container?.result?.link,
        );
    }

    /**
     * Send push notification via Prowl Public API.
     */
    async sendMessage(
        title: string,
        bodyText: string,
        link?: string,
    ): Promise<unknown> {
        const params = new URLSearchParams();
        params.append('apikey', this.configuration.apikey!);
        params.append('priority', this.configuration.priority!.toString());
        params.append('application', this.configuration.application!);
        params.append('event', title);
        params.append('description', bodyText);

        const openUrl = this.configuration.openurl || link;
        if (openUrl) {
            params.append('url', openUrl);
        }
        if (this.configuration.providerkey) {
            params.append('providerkey', this.configuration.providerkey);
        }

        return httpPost(this.configuration.url!, params.toString(), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            responseType: 'text',
        });
    }
}

export default Prowl;
