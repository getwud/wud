import { ObjectSchema } from 'joi';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';

export interface SlackConfiguration extends NotificationConfiguration {
    token: string;
    channel: string;
}

export interface SlackPostMessageResponse {
    ok: boolean;
    channel?: string;
    ts?: string;
    error?: string;
    [key: string]: unknown;
}

/*
 * Slack Trigger implementation
 */
class Slack extends NotificationTrigger {
    declare public configuration: SlackConfiguration;

    /*
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema(): ObjectSchema {
        return this.joi.object().keys({
            token: this.joi.string().required(),
            channel: this.joi.string().required(),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): Record<string, unknown> {
        return {
            ...this.configuration,
            channel: this.configuration.channel,
            token: Slack.mask(this.configuration.token),
        };
    }

    /*
     * Init trigger.
     */
    async initTrigger(): Promise<void> {
        // No persistent client initialization required when using native fetch.
    }

    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `*${title}*\n\n${body}` : body;
    }

    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<void> {
        await this.sendMessage(payload.text);
    }

    /**
     * Post a message to a Slack channel.
     */
    async sendMessage(text: string): Promise<SlackPostMessageResponse> {
        const response = await fetch(SLACK_POST_MESSAGE_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${this.configuration.token}`,
                'Content-Type': 'application/json; charset=utf-8',
            },
            body: JSON.stringify({
                channel: this.configuration.channel,
                text,
            }),
        });

        if (!response.ok) {
            throw new Error(
                `Slack API request failed with HTTP ${response.status} ${response.statusText}`.trim(),
            );
        }

        const data = (await response.json()) as SlackPostMessageResponse;
        if (data.ok !== true) {
            throw new Error(
                `Slack API error: ${data.error || 'unknown_error'}`,
            );
        }

        return data;
    }
}

export default Slack;
