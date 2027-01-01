import { httpRequest } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';
import { Container } from '../../../model/container';

export interface GotifyConfiguration extends NotificationConfiguration {
    url?: string;
    token?: string;
    priority?: number;
    extras?: Record<string, unknown> | string;
}

export interface GotifyMessagePayload {
    title: string;
    message: string;
    priority?: number;
    extras?: Record<string, unknown>;
}

function isPlainObject(item: unknown): item is Record<string, unknown> {
    return (
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        Object.prototype.toString.call(item) === '[object Object]'
    );
}

export function deepMerge(
    target: Record<string, unknown>,
    source: Record<string, unknown>,
): Record<string, unknown> {
    const result: Record<string, unknown> = { ...target };
    for (const key of Object.keys(source)) {
        const targetValue = result[key];
        const sourceValue = source[key];
        if (isPlainObject(targetValue) && isPlainObject(sourceValue)) {
            result[key] = deepMerge(targetValue, sourceValue);
        } else {
            result[key] = sourceValue;
        }
    }
    return result;
}

/**
 * Gotify Trigger implementation
 */
class Gotify extends NotificationTrigger {
    public configuration: GotifyConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi.string().uri({
                scheme: ['http', 'https'],
            }),
            token: this.joi.string(),
            priority: this.joi.number().integer().min(0),
            extras: this.joi.alternatives([
                this.joi.object(),
                this.joi
                    .string()
                    .empty('')
                    .custom((value, helpers) => {
                        try {
                            const parsed = JSON.parse(value);
                            if (
                                typeof parsed !== 'object' ||
                                parsed === null ||
                                Array.isArray(parsed)
                            ) {
                                return helpers.error('any.invalid');
                            }
                            return parsed;
                        } catch {
                            return helpers.error('any.invalid');
                        }
                    }),
            ]),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): GotifyConfiguration {
        return {
            ...this.configuration,
            url: Gotify.maskUrl(this.configuration.url),
            token: Gotify.mask(this.configuration.token),
        };
    }

    /**
     * Send a message payload to Gotify API.
     */
    async sendMessage(payload: GotifyMessagePayload): Promise<void> {
        const baseUrl = (this.configuration.url as string).replace(/\/+$/, '');
        await httpRequest({
            method: 'POST',
            url: `${baseUrl}/message`,
            headers: {
                'X-Gotify-Key': this.configuration.token as string,
            },
            body: payload,
        });
    }

    /**
     * Parse extras from unknown value (object or JSON string).
     */
    parseExtras(
        extras: unknown,
        sourceDescription?: string,
    ): Record<string, unknown> | undefined {
        if (!extras) {
            return undefined;
        }
        if (typeof extras === 'string') {
            const trimmed = extras.trim();
            if (!trimmed) {
                return undefined;
            }
            try {
                const parsed = JSON.parse(trimmed);
                if (isPlainObject(parsed)) {
                    return parsed;
                }
                this.log.warn(
                    `Gotify extras${sourceDescription ? ` (${sourceDescription})` : ''} must be a valid JSON object`,
                );
                return undefined;
            } catch (e: unknown) {
                const error = e as Error;
                this.log.warn(
                    `Failed to parse Gotify extras JSON${sourceDescription ? ` (${sourceDescription})` : ''} (${error.message})`,
                );
                return undefined;
            }
        }
        if (isPlainObject(extras)) {
            return extras;
        }
        this.log.warn(
            `Gotify extras${sourceDescription ? ` (${sourceDescription})` : ''} must be an object`,
        );
        return undefined;
    }

    /**
     * Resolve and merge extras for a container from configuration and container labels.
     */
    getExtras(container?: Container): Record<string, unknown> | undefined {
        let extras: Record<string, unknown> | undefined;

        // 1. Global trigger configuration extras
        const globalExtras = this.parseExtras(
            this.configuration.extras,
            'trigger configuration',
        );
        if (globalExtras) {
            extras = { ...globalExtras };
        }

        // 2. Container labels (generic and specific)
        if (container?.labels) {
            const genericLabel = container.labels['wud.trigger.gotify.extras'];
            const genericExtras = this.parseExtras(
                genericLabel,
                'container label wud.trigger.gotify.extras',
            );
            if (genericExtras) {
                extras = extras
                    ? deepMerge(extras, genericExtras)
                    : { ...genericExtras };
            }

            const specificLabel =
                container.labels[`wud.trigger.gotify.${this.name}.extras`];
            const specificExtras = this.parseExtras(
                specificLabel,
                `container label wud.trigger.gotify.${this.name}.extras`,
            );
            if (specificExtras) {
                extras = extras
                    ? deepMerge(extras, specificExtras)
                    : { ...specificExtras };
            }
        }

        return extras;
    }

    /**
     * Resolve and merge extras for a batch of containers.
     */
    getBatchExtras(
        containers?: Container[],
    ): Record<string, unknown> | undefined {
        let extras = this.parseExtras(
            this.configuration.extras,
            'trigger configuration',
        );
        if (containers && Array.isArray(containers)) {
            for (const container of containers) {
                if (container?.labels) {
                    const genericLabel =
                        container.labels['wud.trigger.gotify.extras'];
                    const genericExtras = this.parseExtras(
                        genericLabel,
                        'container label wud.trigger.gotify.extras',
                    );
                    if (genericExtras) {
                        extras = extras
                            ? deepMerge(extras, genericExtras)
                            : { ...genericExtras };
                    }

                    const specificLabel =
                        container.labels[
                            `wud.trigger.gotify.${this.name}.extras`
                        ];
                    const specificExtras = this.parseExtras(
                        specificLabel,
                        `container label wud.trigger.gotify.${this.name}.extras`,
                    );
                    if (specificExtras) {
                        extras = extras
                            ? deepMerge(extras, specificExtras)
                            : { ...specificExtras };
                    }
                }
            }
        }
        return extras;
    }

    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<void> {
        const extras =
            payload.mode === 'batch'
                ? this.getBatchExtras(payload.containers)
                : this.getExtras(
                      payload.mode === 'rollback'
                          ? payload.rollbackReport?.container
                          : payload.container,
                  );
        const messagePayload: GotifyMessagePayload = {
            title: payload.title,
            message: payload.body,
            priority: this.configuration.priority,
        };
        if (extras) {
            messagePayload.extras = extras;
        }
        await this.sendMessage(messagePayload);
    }
}

export default Gotify;
