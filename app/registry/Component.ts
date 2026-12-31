import joi from 'joi';
import log from '../log';
import { Logger } from 'pino';

export interface ComponentConfiguration {
    [key: string]: any;
}

export interface MaskUrlOptions {
    /**
     * When true, redact non-root path segments (e.g. webhook URLs whose paths contain secrets).
     */
    maskPath?: boolean;
    /**
     * When true, redact a standalone username (without password) in userinfo
     * (e.g. NATS token URLs such as `nats://secret-token@host:4222`).
     */
    maskUsername?: boolean;
}

/**
 * Base Component Class.
 */
class Component {
    public joi: typeof joi;
    public log: Logger;
    public kind: string = '';
    public type: string = '';
    public name: string = '';
    public configuration: ComponentConfiguration = {};

    /**
     * Constructor.
     */
    constructor() {
        this.joi = joi;
        this.log = log;
    }

    /**
     * Register the component.
     * @param kind the kind of the component
     * @param type the type of the component
     * @param name the name of the component
     * @param configuration the configuration of the component
     */
    async register(
        kind: string,
        type: string,
        name: string,
        configuration: ComponentConfiguration,
    ): Promise<this> {
        // Child log for the component
        this.log = log.child({ component: `${kind}.${type}.${name}` });
        this.kind = kind;
        this.type = type;
        this.name = name;

        this.configuration = this.validateConfiguration(configuration);
        this.log.info(
            `Register with configuration ${JSON.stringify(this.maskConfiguration(configuration))}`,
        );
        await this.init();
        return this;
    }

    /**
     * Deregister the component.
     */
    async deregister(): Promise<this> {
        this.log.info('Deregister component');
        await this.deregisterComponent();
        return this;
    }

    /**
     * Deregister the component (do nothing by default).
     */
    async deregisterComponent(): Promise<void> {
        // Do nothing by default
    }

    /**
     * Validate the configuration of the component.
     *
     * @param configuration the configuration
     * @returns or throw a validation error
     */
    validateConfiguration(
        configuration: ComponentConfiguration,
    ): ComponentConfiguration {
        const schema = this.getConfigurationSchema();
        const schemaValidated = schema.validate(configuration);
        if (schemaValidated.error) {
            throw schemaValidated.error;
        }
        return schemaValidated.value ? schemaValidated.value : {};
    }

    /**
     * Get the component configuration schema.
     * Can be overridden by the component implementation class
     */
    getConfigurationSchema(): joi.AnySchema {
        return this.joi.object();
    }

    /**
     * Init the component.
     * Can be overridden by the component implementation class
     */
    async init(): Promise<void> {}

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(
        configuration?: ComponentConfiguration,
    ): ComponentConfiguration {
        return configuration || this.configuration;
    }

    /**
     * Get Component ID.
     */
    getId(): string {
        return `${this.type}.${this.name}`;
    }

    /**
     * Mask a String
     * @param value the value to mask
     * @param nb the number of chars to keep start/end
     * @param char the replacement char
     * @returns the masked string
     */
    static mask(
        value: string | undefined,
        nb = 1,
        char = '*',
    ): string | undefined {
        if (!value) {
            return undefined;
        }
        if (value.length < 2 * nb) {
            return char.repeat(value.length);
        }
        return `${value.substring(0, nb)}${char.repeat(
            Math.max(0, value.length - nb * 2),
        )}${value.substring(value.length - nb, value.length)}`;
    }

    /**
     * Mask password in a URL string if present.
     * @param url the URL to mask
     * @returns the URL with password masked, or original if not present or invalid
     */
    static maskUrlPassword(url?: string): string | undefined {
        if (!url || typeof url !== 'string') {
            return url;
        }
        try {
            const parsed = new URL(url);
            if (!parsed.password) {
                return url;
            }
            return url.replace(
                /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#@:]*:)[^/?#]*(@[^/?#@]+(?:[:/?#]|$))/,
                '$1******$2',
            );
        } catch {
            return url;
        }
    }

    /**
     * Mask sensitive components of a URL string:
     * - embedded credentials (`user:password@` -> `user:******@`, and optionally standalone `token@`)
     * - query string (`?token=secret` -> `?***`)
     * - optionally non-root path segments (`maskPath: true`, e.g. `/hooks/secret` -> `/***`)
     * Also handles schemeless `host:port` / `user:pass@host:port` addresses.
     */
    static maskUrl(url?: string, options?: MaskUrlOptions): string | undefined {
        if (!url || typeof url !== 'string') {
            return url;
        }

        const schemeMatch = url.match(
            /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/?#]*)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/,
        );

        if (schemeMatch) {
            try {
                new URL(url);
            } catch {
                return url;
            }

            const [, scheme, rawAuthority, rawPath, rawQuery, rawHash] =
                schemeMatch;
            let authority = rawAuthority;
            const atIdx = authority.lastIndexOf('@');
            if (atIdx !== -1) {
                const rawUserInfo = authority.slice(0, atIdx);
                const hostPort = authority.slice(atIdx + 1);
                const colonIdx = rawUserInfo.indexOf(':');
                let maskedUserInfo = rawUserInfo;
                if (colonIdx !== -1 && colonIdx < rawUserInfo.length - 1) {
                    maskedUserInfo = `${rawUserInfo.slice(0, colonIdx + 1)}******`;
                } else if (
                    options?.maskUsername &&
                    rawUserInfo.length > 0 &&
                    colonIdx === -1
                ) {
                    maskedUserInfo = '******';
                }
                authority = `${maskedUserInfo}@${hostPort}`;
            }

            let pathname = rawPath || '';
            if (options?.maskPath && pathname && pathname !== '/') {
                pathname = '/***';
            }

            let query = rawQuery || '';
            if (query.length > 1) {
                query = '?***';
            }

            return `${scheme}${authority}${pathname}${query}${rawHash || ''}`;
        }

        // Handle schemeless host:port strings that may contain credentials or query params
        if (url.includes('@') || url.includes('?')) {
            try {
                const synthetic = `http://${url}`;
                new URL(synthetic);
                const maskedSynthetic = Component.maskUrl(synthetic, options);
                if (maskedSynthetic && maskedSynthetic.startsWith('http://')) {
                    return maskedSynthetic.slice('http://'.length);
                }
            } catch {
                return url;
            }
        }

        return url;
    }

    /**
     * Mask each URL/address in a comma-separated list or array of strings.
     */
    static maskUrlList(
        value?: string,
        options?: MaskUrlOptions,
    ): string | undefined;
    static maskUrlList(
        value?: string[],
        options?: MaskUrlOptions,
    ): string[] | undefined;
    static maskUrlList(
        value?: string | string[],
        options?: MaskUrlOptions,
    ): string | string[] | undefined {
        if (!value) {
            return value;
        }
        if (Array.isArray(value)) {
            return value.map(
                (item) => Component.maskUrl(item, options) ?? item,
            );
        }
        if (typeof value !== 'string') {
            return value;
        }
        return value
            .split(',')
            .map((part) => {
                const trimmed = part.trim();
                if (!trimmed) {
                    return part;
                }
                const masked = Component.maskUrl(trimmed, options) ?? trimmed;
                return part.replace(trimmed, masked);
            })
            .join(',');
    }
}

export default Component;
