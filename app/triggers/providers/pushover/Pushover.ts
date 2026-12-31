import { httpRequest } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';
import { type Container } from '../../../model/container';

const PUSHOVER_API_URL = 'https://api.pushover.net/1/messages.json';

export interface PushoverConfiguration extends NotificationConfiguration {
    user?: string;
    token?: string;
    device?: string;
    html?: number;
    sound?: string;
    priority?: number;
    retry?: number;
    ttl?: number;
    expire?: number;
}

export interface PushoverMessagePayload {
    user: string;
    token: string;
    title: string;
    message: string;
    sound?: string;
    device?: string;
    priority?: number;
    html?: number;
    expire?: number;
    retry?: number;
    ttl?: number;
}

/**
 * Pushover Trigger implementation
 */
class Pushover extends NotificationTrigger {
    public configuration: PushoverConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            user: this.joi.string().required(),
            token: this.joi.string().required(),
            device: this.joi.string(),
            html: this.joi.number().valid(0, 1).default(0),
            sound: this.joi
                .string()
                .allow(
                    'alien',
                    'bike',
                    'bugle',
                    'cashregister',
                    'classical',
                    'climb',
                    'cosmic',
                    'echo',
                    'falling',
                    'gamelan',
                    'incoming',
                    'intermission',
                    'magic',
                    'mechanical',
                    'none',
                    'persistent',
                    'pianobar',
                    'pushover',
                    'siren',
                    'spacealarm',
                    'tugboat',
                    'updown',
                    'vibrate',
                )
                .default('pushover'),
            priority: this.joi.number().integer().min(-2).max(2).default(0),
            retry: this.joi.number().integer().min(30).when('priority', {
                is: 2,
                then: this.joi.required(),
                otherwise: this.joi.optional(),
            }),
            ttl: this.joi.number().integer().min(0),
            expire: this.joi
                .number()
                .integer()
                .min(1)
                .max(10800)
                .when('priority', {
                    is: 2,
                    then: this.joi.required(),
                    otherwise: this.joi.optional(),
                }),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): PushoverConfiguration {
        return {
            ...this.configuration,
            user: Pushover.mask(this.configuration.user),
            token: Pushover.mask(this.configuration.token),
        };
    }

    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<void> {
        await this.sendMessage({
            title: payload.title,
            message: payload.body,
        });
    }

    async sendMessage(message: {
        title: string;
        message: string;
    }): Promise<unknown> {
        const messageToSend: PushoverMessagePayload = {
            user: this.configuration.user as string,
            token: this.configuration.token as string,
            title: message.title,
            message: message.message,
            sound: this.configuration.sound,
            priority: this.configuration.priority,
            html: this.configuration.html,
        };

        if (this.configuration.device !== undefined) {
            messageToSend.device = this.configuration.device;
        }

        // Emergency priority needs retry/expire props
        if (this.configuration.priority === 2) {
            messageToSend.expire = this.configuration.expire;
            messageToSend.retry = this.configuration.retry;
        }
        if (
            this.configuration.ttl !== undefined &&
            this.configuration.ttl > 0
        ) {
            messageToSend.ttl = this.configuration.ttl;
        }

        const response = await httpRequest({
            method: 'POST',
            url: PUSHOVER_API_URL,
            body: messageToSend,
        });
        return response.data;
    }

    /**
     * Render trigger body batch (override) to remove empty lines between containers.
     */
    renderBatchBody(containers: Container[]): string {
        return containers
            .map((container) => `- ${this.renderSimpleBody(container)}`)
            .join('\n');
    }
}

export default Pushover;
