import { httpRequest, type HttpResponse } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

/**
 * Discord answers 400 when a field has more than 1024 characters, or when
 * the embeds of a message have more than 6000 characters in total.
 */
const MAX_FIELD_LENGTH = 1024;
const MAX_FIELDS_PER_MESSAGE = 5;

export interface DiscordConfiguration extends NotificationConfiguration {
    url?: string;
    botusername?: string;
    avatarurl?: string;
    cardcolor?: number;
    cardlabel?: string;
}

/**
 * Split a text into field values, between two lines where possible.
 */
function splitText(text: string): string[] {
    if (text.length <= MAX_FIELD_LENGTH) {
        return [text];
    }
    const chunks: string[] = [];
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
class Discord extends NotificationTrigger {
    public configuration: DiscordConfiguration = {};

    /**
     * Get the Trigger configuration schema.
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
     */
    maskConfiguration(): DiscordConfiguration {
        return {
            ...this.configuration,
            url: Discord.mask(this.configuration.url),
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(payload.title, payload.body);
    }

    /**
     * Post a message to discord webhook.
     */
    async sendMessage(title: string, bodyText: string): Promise<unknown> {
        const values = splitText(bodyText);
        let response: HttpResponse | undefined;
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
                url: this.configuration.url!,
                body,
            });
        }
        return response?.data;
    }
}

export default Discord;
