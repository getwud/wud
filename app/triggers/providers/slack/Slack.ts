import { ObjectSchema } from 'joi';
import { Container } from '../../../model/container';
import Trigger, { RollbackReport, TriggerConfiguration } from '../Trigger';

const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';

export interface SlackConfiguration extends TriggerConfiguration {
    token: string;
    channel: string;
    disabletitle?: boolean;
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
class Slack extends Trigger {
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

    /*
     * Post a message with new image version details.
     */
    async trigger(container: Container): Promise<void> {
        const body = this.renderSimpleBody(container);

        if (this.configuration.disabletitle) {
            await this.sendMessage(body);
            return;
        }

        const title = this.renderSimpleTitle(container);
        await this.sendMessage(`*${title}*\n\n${body}`);
    }

    async triggerBatch(containers: Container[]): Promise<void> {
        const body = this.renderBatchBody(containers);
        if (this.configuration.disabletitle) {
            await this.sendMessage(body);
            return;
        }

        const title = this.renderBatchTitle(containers);
        await this.sendMessage(`*${title}*\n\n${body}`);
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Post a rollback notification to the Slack channel.
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<void> {
        const body = this.renderRollbackBody(rollbackReport);
        if (this.configuration.disabletitle) {
            await this.sendMessage(body);
            return;
        }

        const title = this.renderRollbackTitle(rollbackReport);
        await this.sendMessage(`*${title}*\n\n${body}`);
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
