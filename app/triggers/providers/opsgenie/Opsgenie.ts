import { httpPost } from '../../../http/client';
import { type Container } from '../../../model/container';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

type OpsgenieRegion = 'us' | 'eu';

const OPSGENIE_ENDPOINTS: Record<OpsgenieRegion, string> = {
    us: 'https://api.opsgenie.com/v2/alerts',
    eu: 'https://api.eu.opsgenie.com/v2/alerts',
};

export interface OpsgenieConfiguration extends NotificationConfiguration {
    apikey?: string;
    region?: OpsgenieRegion;
    priority?: 'P1' | 'P2' | 'P3' | 'P4' | 'P5';
    tags?: string;
}

interface OpsgenieAlertPayload {
    message: string;
    description: string;
    priority?: string;
    source: string;
    tags: string[];
    details?: {
        containerName?: string;
        watcher?: string;
        localTag: string;
        remoteTag: string;
    };
}

/**
 * Opsgenie Trigger implementation
 */
class Opsgenie extends NotificationTrigger {
    public configuration: OpsgenieConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            apikey: this.joi.string().trim().required(),
            region: this.joi.string().valid('us', 'eu').default('us'),
            priority: this.joi
                .string()
                .valid('P1', 'P2', 'P3', 'P4', 'P5')
                .default('P5'),
            tags: this.joi.string().default('wud,docker'),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): OpsgenieConfiguration {
        return {
            ...this.configuration,
            apikey: Opsgenie.mask(this.configuration.apikey),
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        let message = payload.title;
        if (this.configuration.disabletitle) {
            if (payload.mode === 'simple') {
                message = 'Container update';
            } else if (payload.mode === 'batch') {
                message = 'Container updates available';
            } else {
                message = 'Container rollback';
            }
        }
        const container =
            payload.mode === 'rollback'
                ? payload.rollbackReport?.container
                : payload.container;
        return this.sendAlert(message, payload.body, container);
    }

    /**
     * Send alert to Opsgenie Alerts API.
     */
    async sendAlert(
        message: string,
        description: string,
        container?: Container,
    ): Promise<unknown> {
        const region = this.configuration.region;
        const endpoint =
            (region && OPSGENIE_ENDPOINTS[region]) || OPSGENIE_ENDPOINTS.us;

        const tagList = this.configuration.tags
            ? this.configuration.tags
                  .split(',')
                  .map((t) => t.trim())
                  .filter((t) => t.length > 0)
            : ['wud'];

        const payload: OpsgenieAlertPayload = {
            message,
            description,
            priority: this.configuration.priority,
            source: 'WUD',
            tags: tagList,
        };

        if (container) {
            payload.details = {
                containerName: container.name,
                watcher: container.watcher,
                localTag: container.updateKind?.localValue || '',
                remoteTag: container.updateKind?.remoteValue || '',
            };
        }

        return httpPost(endpoint, payload, {
            headers: {
                Authorization: `GenieKey ${this.configuration.apikey}`,
                'Content-Type': 'application/json',
            },
        });
    }
}

export default Opsgenie;
