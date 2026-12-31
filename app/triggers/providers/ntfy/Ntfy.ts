import { HttpRequestOptions, httpRequest } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface NtfyAuthConfiguration {
    user?: string;
    password?: string;
    token?: string;
}

export interface NtfyConfiguration extends NotificationConfiguration {
    url?: string;
    topic?: string;
    priority?: number;
    tags?: string[];
    icon?: string;
    click?: string;
    markdown?: boolean;
    auth?: NtfyAuthConfiguration;
}

export interface NtfyMessageBody {
    topic?: string;
    title?: string;
    message?: string;
    priority?: number;
    tags?: string[];
    icon?: string;
    click?: string;
    markdown?: boolean;
}

/**
 * Ntfy Trigger implementation
 */
class Ntfy extends NotificationTrigger {
    public configuration: NtfyConfiguration = {};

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
                .default('https://ntfy.sh'),
            topic: this.joi.string(),
            priority: this.joi.number().integer().min(0).max(5),
            tags: this.joi
                .alternatives([
                    this.joi.array().items(this.joi.string()),
                    this.joi
                        .string()
                        .empty('')
                        .custom((value: string) =>
                            value.split(',').map((t) => t.trim()),
                        ),
                ])
                .default([]),
            icon: this.joi
                .string()
                .uri({
                    scheme: ['http', 'https'],
                })
                .allow('')
                .default(''),
            click: this.joi.string().allow(''),
            markdown: this.joi.boolean().default(false),
            auth: this.joi.object({
                user: this.joi.string(),
                password: this.joi.string(),
                token: this.joi.string(),
            }),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): NtfyConfiguration {
        return {
            ...this.configuration,
            url: Ntfy.maskUrl(this.configuration.url),
            auth: this.configuration.auth
                ? {
                      user: Ntfy.mask(this.configuration.auth.user),
                      password: Ntfy.mask(this.configuration.auth.password),
                      token: Ntfy.mask(this.configuration.auth.token),
                  }
                : undefined,
        };
    }

    private resolveClickUrl(payload: NotificationPayload): string | undefined {
        const template = this.configuration.click;
        if (!template) {
            return undefined;
        }
        if (payload.mode === 'simple' && payload.container) {
            return this.renderTemplate(template, payload.container);
        }
        if (payload.mode === 'batch' && payload.containers) {
            return this.renderBatch(template, payload.containers);
        }
        if (payload.mode === 'rollback') {
            return payload.rollbackReport?.container
                ? this.renderTemplate(
                      template,
                      payload.rollbackReport.container,
                  )
                : template;
        }
        return undefined;
    }

    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<void> {
        const body: NtfyMessageBody = {
            topic: this.configuration.topic,
            title: payload.title,
            message: payload.body,
            priority: this.configuration.priority,
        };
        if (this.configuration.tags && this.configuration.tags.length > 0) {
            body.tags = this.configuration.tags;
        }
        if (this.configuration.icon) {
            body.icon = this.configuration.icon;
        }
        const click = this.resolveClickUrl(payload);
        if (click) {
            body.click = click;
        }
        if (this.configuration.markdown) {
            body.markdown = true;
        }
        await this.sendHttpRequest(body);
    }

    /**
     * Send http request to Ntfy.
     */
    async sendHttpRequest(body: NtfyMessageBody): Promise<unknown> {
        const options: HttpRequestOptions = {
            method: 'POST',
            url: this.configuration.url!,
            headers: {
                'Content-Type': 'application/json',
            },
            body,
        };
        if (
            this.configuration.auth &&
            this.configuration.auth.user &&
            this.configuration.auth.password
        ) {
            options.auth = {
                username: this.configuration.auth.user,
                password: this.configuration.auth.password,
            };
        }
        if (this.configuration.auth && this.configuration.auth.token) {
            options.headers = {
                ...options.headers,
                Authorization: `Bearer ${this.configuration.auth.token}`,
            };
        }
        const response = await httpRequest(options);
        return response.data;
    }
}

export default Ntfy;
