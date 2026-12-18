import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { Container } from '../../../model/container';
import { ComponentConfiguration } from '../../../registry/Component';
import Trigger, { RollbackReport, TriggerConfiguration } from '../Trigger';
import { maskProxy } from '../../../http/proxy';
import { escapeTelegramHtml, formatTelegramHtmlBold } from './html';

export interface TelegramConfiguration extends TriggerConfiguration {
    bottoken?: string;
    chatid?: string;
    messagethreadid?: string | number;
    disabletitle?: boolean;
    disablelinkpreview?: boolean;
    messageformat?: string;
    proxy?: string;
}

interface TelegramSendMessagePayload {
    chat_id: string;
    text: string;
    parse_mode: string;
    message_thread_id?: string | number;
    link_preview_options?: { is_disabled: boolean };
}

interface TelegramErrorResponse {
    ok?: boolean;
    error_code?: number;
    description?: string;
}

function createProxyAgent(proxyUrl: string) {
    const { protocol } = new URL(proxyUrl);
    if (protocol.startsWith('socks')) {
        return new SocksProxyAgent(proxyUrl);
    }
    if (protocol === 'http:' || protocol === 'https:') {
        return new HttpsProxyAgent(proxyUrl);
    }
    throw new Error(`Unsupported proxy protocol (${protocol}) for proxy url`);
}

class Telegram extends Trigger {
    public configuration: TelegramConfiguration = {};
    private proxyAgent?: ReturnType<typeof createProxyAgent>;

    getConfigurationSchema() {
        return this.joi.object().keys({
            bottoken: this.joi.string().required(),
            chatid: this.joi.string().required(),
            messagethreadid: this.joi
                .alternatives([
                    this.joi.number().integer().strict(),
                    this.joi.string(),
                ])
                .optional(),
            disabletitle: this.joi.boolean().default(false),
            disablelinkpreview: this.joi.boolean().default(false),
            messageformat: this.joi
                .string()
                .valid('Markdown', 'HTML')
                .insensitive()
                .default('Markdown'),
            proxy: this.joi.string().uri().optional(),
        });
    }

    validateConfiguration(
        configuration: ComponentConfiguration,
    ): ComponentConfiguration {
        const normalizedConfig = { ...configuration };

        const threadId =
            normalizedConfig.messagethreadid ??
            normalizedConfig.message_thread_id ??
            normalizedConfig.message?.thread?.id;

        if (threadId !== undefined) {
            normalizedConfig.messagethreadid = threadId;
            delete normalizedConfig.message_thread_id;
            if (normalizedConfig.message?.thread) {
                delete normalizedConfig.message.thread.id;
                if (Object.keys(normalizedConfig.message.thread).length === 0) {
                    delete normalizedConfig.message.thread;
                }
                if (Object.keys(normalizedConfig.message).length === 0) {
                    delete normalizedConfig.message;
                }
            }
        }

        return super.validateConfiguration(normalizedConfig);
    }

    maskConfiguration() {
        return {
            ...this.configuration,
            bottoken: Telegram.mask(this.configuration.bottoken),
            chatid: Telegram.mask(this.configuration.chatid),
            proxy: maskProxy(this.configuration.proxy),
        };
    }

    async initTrigger() {
        this.proxyAgent = this.configuration.proxy
            ? createProxyAgent(this.configuration.proxy)
            : undefined;
    }

    private getMessageThreadId(
        container?: Container,
    ): string | number | undefined {
        if (container && container.labels) {
            const specificLabel =
                container.labels[
                    `wud.trigger.telegram.${this.name}.message_thread_id`
                ] ??
                container.labels[
                    `wud.trigger.telegram.${this.name}.messagethreadid`
                ];
            if (specificLabel !== undefined) {
                return specificLabel;
            }

            const genericLabel =
                container.labels['wud.trigger.telegram.message_thread_id'] ??
                container.labels['wud.trigger.telegram.messagethreadid'];
            if (genericLabel !== undefined) {
                return genericLabel;
            }
        }
        return this.configuration.messagethreadid;
    }

    trigger(container: Container) {
        const threadId = this.getMessageThreadId(container);
        const body = this.renderSimpleBody(container);
        const escapedBody = this.escapeText(body);

        if (this.configuration.disabletitle) {
            return threadId !== undefined
                ? this.sendMessage(escapedBody, threadId)
                : this.sendMessage(escapedBody);
        }

        const title = this.renderSimpleTitle(container);

        const message = `${this.bold(title)}\n\n${escapedBody}`;
        return threadId !== undefined
            ? this.sendMessage(message, threadId)
            : this.sendMessage(message);
    }

    triggerBatch(containers: Container[]) {
        const threadId = this.getMessageThreadId(containers[0]);
        const body = this.renderBatchBody(containers);
        const escapedBody = this.escapeText(body);

        if (this.configuration.disabletitle) {
            return threadId !== undefined
                ? this.sendMessage(escapedBody, threadId)
                : this.sendMessage(escapedBody);
        }

        const title = this.renderBatchTitle(containers);
        const message = `${this.bold(title)}\n\n${escapedBody}`;
        return threadId !== undefined
            ? this.sendMessage(message, threadId)
            : this.sendMessage(message);
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    triggerRollback(rollbackReport: RollbackReport) {
        const threadId = this.getMessageThreadId(rollbackReport.container);
        const body = this.renderRollbackBody(rollbackReport);
        const escapedBody = this.escapeText(body);

        if (this.configuration.disabletitle) {
            return threadId !== undefined
                ? this.sendMessage(escapedBody, threadId)
                : this.sendMessage(escapedBody);
        }

        const title = this.renderRollbackTitle(rollbackReport);
        const message = `${this.bold(title)}\n\n${escapedBody}`;
        return threadId !== undefined
            ? this.sendMessage(message, threadId)
            : this.sendMessage(message);
    }

    private async sendMessage(text: string, threadId?: string | number) {
        const message: TelegramSendMessagePayload = {
            chat_id: this.configuration.chatid!,
            text,
            parse_mode: this.getParseMode(),
        };
        const effectiveThreadId =
            threadId ?? this.configuration.messagethreadid;
        if (
            effectiveThreadId !== undefined &&
            effectiveThreadId !== null &&
            effectiveThreadId !== ''
        ) {
            message.message_thread_id = effectiveThreadId;
        }
        if (this.configuration.disablelinkpreview === true) {
            message.link_preview_options = { is_disabled: true };
        }
        const requestConfig = this.proxyAgent
            ? {
                  httpAgent: this.proxyAgent,
                  httpsAgent: this.proxyAgent,
                  proxy: false as const,
              }
            : undefined;

        try {
            const response = await axios.post(
                `https://api.telegram.org/bot${this.configuration.bottoken}/sendMessage`,
                message,
                requestConfig,
            );

            if (response.status < 200 || response.status >= 300) {
                this.log.error(
                    `Failed to send message to Telegram: ${JSON.stringify(response.data)}`,
                );
            }
        } catch (error: unknown) {
            if (
                axios.isAxiosError<TelegramErrorResponse>(error) &&
                error.response?.data?.description
            ) {
                const description = error.response.data.description;
                this.log.error(
                    `Failed to send message to Telegram: ${description}`,
                );
                throw new Error(
                    `Failed to send message to Telegram: ${description}`,
                    { cause: error },
                );
            }
            throw error;
        }
    }

    private isMarkdown(): boolean {
        return (
            (this.configuration.messageformat || '').toLowerCase() ===
            'markdown'
        );
    }

    private bold(text: string) {
        return this.isMarkdown()
            ? `*${this.escapeMarkdown(text)}*`
            : formatTelegramHtmlBold(text);
    }

    private getParseMode() {
        return this.isMarkdown() ? 'MarkdownV2' : 'HTML';
    }

    private escapeText(text: string) {
        return this.isMarkdown()
            ? this.escapeMarkdown(text)
            : this.escapeHtml(text);
    }

    private escapeMarkdown(text: string) {
        return text.replace(/([\\_*`|!.[\](){}>+#=~-])/gm, '\\$1');
    }

    private escapeHtml(text: string) {
        return escapeTelegramHtml(text);
    }
}

export default Telegram;
