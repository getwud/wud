import { httpRequest, type HttpRequestOptions } from '../../../http/client';
import type { Container } from '../../../model/container';
import Trigger, {
    type RollbackReport,
    type TriggerConfiguration,
} from '../Trigger';

export interface IftttConfiguration extends TriggerConfiguration {
    key?: string;
    event?: string;
}

export interface IftttWebhookBody {
    value1: string;
    value2?: string;
    value3?: string;
}

/**
 * Ifttt Trigger implementation
 */
class Ifttt extends Trigger {
    public configuration: IftttConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            key: this.joi.string().required(),
            event: this.joi.string().default('wud-image'),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): IftttConfiguration {
        return {
            ...this.configuration,
            event: this.configuration.event,
            key: Ifttt.mask(this.configuration.key),
        };
    }

    /**
     * Send an HTTP Request to Ifttt Webhook with new image version details.
     */
    async trigger(container: Container): Promise<unknown> {
        return this.sendHttpRequest({
            value1: container.name,
            value2: container.result?.tag ?? '',
            value3: JSON.stringify(container),
        });
    }

    /**
     * Send an HTTP Request to Ifttt Webhook with new image versions details.
     */
    async triggerBatch(containers: Container[]): Promise<unknown> {
        return this.sendHttpRequest({
            value1: JSON.stringify(containers),
        });
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Send a rollback notification to the Ifttt Webhook.
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<unknown> {
        return this.sendHttpRequest({
            value1: this.renderRollbackTitle(rollbackReport),
            value2: this.renderRollbackBody(rollbackReport),
            value3: JSON.stringify(rollbackReport),
        });
    }

    /**
     * Send http request to ifttt.
     */
    async sendHttpRequest(body: IftttWebhookBody): Promise<unknown> {
        const options: HttpRequestOptions = {
            method: 'POST',
            url: `https://maker.ifttt.com/trigger/${this.configuration.event}/with/key/${this.configuration.key}`,
            headers: {
                'Content-Type': 'application/json',
            },
            body,
            responseType: 'text',
        };
        const response = await httpRequest(options);
        return response.data;
    }
}

export default Ifttt;
