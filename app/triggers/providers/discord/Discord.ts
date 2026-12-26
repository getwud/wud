// @ts-nocheck
import { httpRequest } from '../../../http/client';

import Trigger from '../Trigger';

/**
 * Discord answers 400 when a field has more than 1024 characters, or when
 * the embeds of a message have more than 6000 characters in total.
 */
const MAX_FIELD_LENGTH = 1024;
const MAX_FIELDS_PER_MESSAGE = 5;

/**
 * Split a text into field values, between two lines where possible.
 */
function splitText(text) {
    if (text.length <= MAX_FIELD_LENGTH) {
        return [text];
    }
    const chunks = [];
    let rest = text;
    while (rest.length > MAX_FIELD_LENGTH) {
        const lineEnd = rest.lastIndexOf('\n', MAX_FIELD_LENGTH);
        const end = lineEnd > 0 ? lineEnd : MAX_FIELD_LENGTH;
        chunks.push(rest.slice(0, end));
        rest = rest.slice(end).trimStart();
    }
    return rest ? [...chunks, rest] : chunks;
}

/**
 * Discord Trigger implementation
 */
class Discord extends Trigger {
    /**
     * Get the Trigger configuration schema.
     * @returns {*}
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({
                    scheme: ['https'],
                })
                .required(),
            botusername: this.joi.string().default('WUD'),
            avatarurl: this.joi
                .string()
                .uri({ scheme: ['https'] })
                .allow('')
                .default(''),
            cardcolor: this.joi.number().default(65280),
            cardlabel: this.joi.string().default(''),
        });
    }

    /**
     * Sanitize sensitive data
     * @returns {*}
     */
    maskConfiguration() {
        return {
            ...this.configuration,
            url: Discord.mask(this.configuration.url),
        };
    }

    /**
     * Send an HTTP Request to Discord.
     * @param container the container
     * @returns {Promise<void>}
     */
    async trigger(container) {
        return this.sendMessage(
            this.renderSimpleTitle(container),
            this.renderSimpleBody(container),
        );
    }

    /**
     * Send an HTTP Request to Discord.
     * @param containers the list of the containers
     * @returns {Promise<void>}
     */
    async triggerBatch(containers) {
        return this.sendMessage(
            this.renderBatchTitle(containers),
            this.renderBatchBody(containers),
        );
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Send a rollback notification to Discord.
     * @param rollbackReport the rollback report
     * @returns {Promise<void>}
     */
    async triggerRollback(rollbackReport) {
        return this.sendMessage(
            this.renderRollbackTitle(rollbackReport),
            this.renderRollbackBody(rollbackReport),
        );
    }

    /**
     * Post a message to discord webhook.
     * @param title the message title
     * @param bodyText the text to post
     * @returns {Promise<>}
     */
    async sendMessage(title, bodyText) {
        const values = splitText(bodyText);
        let response;
        for (let i = 0; i < values.length; i += MAX_FIELDS_PER_MESSAGE) {
            const body = {
                username: this.configuration.botusername,
                avatar_url: this.configuration.avatarurl,
                embeds: [
                    {
                        title,
                        color: this.configuration.cardcolor,
                        fields: values
                            .slice(i, i + MAX_FIELDS_PER_MESSAGE)
                            .map((value, index) => ({
                                name:
                                    index === 0
                                        ? this.configuration.cardlabel
                                        : '',
                                value,
                            })),
                    },
                ],
            };

            response = await httpRequest({
                method: 'POST',
                url: this.configuration.url,
                body,
            });
        }
        return response.data;
    }
}

export default Discord;
