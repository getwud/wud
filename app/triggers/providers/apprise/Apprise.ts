import { httpRequest } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface AppriseConfiguration extends NotificationConfiguration {
    url?: string;
    urls?: string;
    config?: string;
    tag?: string;
}

interface AppriseMessageBody {
    title: string;
    body: string;
    format: 'text';
    type: 'info' | 'warning';
    tag?: string;
    urls?: string;
}

/**
 * Apprise Trigger implementation
 */
class Apprise extends NotificationTrigger {
    public configuration: AppriseConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi
            .object()
            .keys({
                url: this.joi.string().uri({
                    scheme: ['http', 'https'],
                }),
                urls: this.joi.string(),
                config: this.joi.string(),
                tag: this.joi.string(),
            })
            .xor('urls', 'config');
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): AppriseConfiguration {
        return {
            ...this.configuration,
            url: Apprise.maskUrl(this.configuration.url, { maskPath: true }),
            urls: Apprise.mask(this.configuration.urls),
        };
    }

    /**
     * Send an HTTP Request to Apprise.
     */
    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<unknown> {
        let uri = `${this.configuration.url}/notify`;
        const data: AppriseMessageBody = {
            title: payload.title,
            body: payload.body,
            format: 'text',
            type: payload.mode === 'rollback' ? 'warning' : 'info',
        };

        // Persistent storage usage (target apprise yml config file and tags)
        if (this.configuration.config) {
            uri += `/${this.configuration.config}`;
            if (this.configuration.tag) {
                data.tag = this.configuration.tag;
            }

            // Standard usage
        } else {
            data.urls = this.configuration.urls;
        }
        const response = await httpRequest({
            method: 'POST',
            url: uri,
            body: data,
        });
        return response.data;
    }
}

export default Apprise;
