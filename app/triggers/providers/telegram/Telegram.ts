import { Container } from '../../../model/container';
import { ComponentConfiguration } from '../../../registry/Component';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';
import { httpPost, isHttpError, maskProxy } from '../../../http/client';
import { escapeTelegramHtml, formatTelegramHtmlBold } from './html';

export interface TelegramConfiguration extends NotificationConfiguration {
    bottoken?: string;
    chatid?: string;
    messagethreadid?: string | number;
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

class Telegram extends NotificationTrigger {
    public configuration: TelegramConfiguration = {};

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

    protected formatTitleAndBody(title: string, body: string): string {
        const escapedBody = this.escapeText(body);
        return title ? `${this.bold(title)}\n\n${escapedBody}` : escapedBody;
    }

    protected sendNotification(payload: NotificationPayload): Promise<void> {
        const container =
            payload.mode === 'batch'
                ? payload.containers?.[0]
                : payload.mode === 'rollback'
                  ? payload.rollbackReport?.container
                  : payload.container;
        const threadId = this.getMessageThreadId(container);
        return threadId !== undefined
            ? this.sendMessage(payload.text, threadId)
            : this.sendMessage(payload.text);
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
        const requestConfig = this.configuration.proxy
            ? { proxy: this.configuration.proxy }
            : undefined;

        try {
            const response = await httpPost(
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
                isHttpError(error) &&
                typeof error.data === 'object' &&
                error.data !== null &&
                'description' in error.data &&
                typeof (error.data as TelegramErrorResponse).description ===
                    'string'
            ) {
                const description = (error.data as TelegramErrorResponse)
                    .description!;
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
