import Trigger, { RollbackReport } from '../Trigger';
import { ComponentConfiguration } from '../../../registry/Component';
import { Container } from '../../../model/container';
import {
    HttpQueryParams,
    HttpRequestOptions,
    httpRequest,
    maskProxy,
} from '../../../http/client';

/**
 * HTTP Trigger implementation
 */
class Http extends Trigger {
    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({
                    scheme: ['http', 'https'],
                })
                .required(),
            method: this.joi
                .string()
                .allow('GET')
                .allow('POST')
                .default('POST'),
            auth: this.joi.object({
                type: this.joi
                    .string()
                    .allow('BASIC')
                    .allow('BEARER')
                    .default('BASIC'),
                user: this.joi.string(),
                password: this.joi.string(),
                bearer: this.joi.string(),
            }),
            proxy: this.joi.string(),
        });
    }

    maskConfiguration(): ComponentConfiguration {
        const masked: ComponentConfiguration = {
            ...this.configuration,
            url: Http.maskUrl(this.configuration.url, { maskPath: true }),
            auth: {
                ...this.configuration.auth,
                password: Http.mask(this.configuration.auth?.password),
                bearer: Http.mask(this.configuration.auth?.bearer),
            },
        };
        if (masked.proxy) {
            masked.proxy = maskProxy(masked.proxy);
        }
        return masked;
    }

    /**
     * Send an HTTP Request with new image version details.
     */
    async trigger(container: Container): Promise<void> {
        await this.sendHttpRequest(container);
    }

    /**
     * Send an HTTP Request with new image versions details.
     */
    async triggerBatch(containers: Container[]): Promise<void> {
        await this.sendHttpRequest(containers);
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Send the rollback report as an HTTP request.
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<void> {
        await this.sendHttpRequest(rollbackReport);
    }

    async sendHttpRequest(body: Container | Container[] | RollbackReport) {
        const options: HttpRequestOptions = {
            method: this.configuration.method,
            url: this.configuration.url,
        };
        if (this.configuration.method === 'POST') {
            options.body = body;
        } else if (this.configuration.method === 'GET') {
            options.params = body as unknown as HttpQueryParams;
        }
        if (this.configuration.auth) {
            if (this.configuration.auth.type === 'BASIC') {
                options.auth = {
                    username: this.configuration.auth.user,
                    password: this.configuration.auth.password,
                };
            } else if (this.configuration.auth.type === 'BEARER') {
                options.headers = {
                    Authorization: `Bearer ${this.configuration.auth.bearer}`,
                };
            }
        }
        if (this.configuration.proxy) {
            options.proxy = this.configuration.proxy;
        }
        const response = await httpRequest(options);
        return response.data;
    }
}

export default Http;
