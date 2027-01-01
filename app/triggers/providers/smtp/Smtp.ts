import type Joi from 'joi';
import nodemailer, { type Transporter } from 'nodemailer';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface SmtpAddress {
    address: string;
    name?: string;
}

export interface SmtpTlsConfiguration {
    enabled?: boolean;
    verify?: boolean;
}

export interface SmtpConfiguration extends NotificationConfiguration {
    host?: string;
    allowcustomtld?: boolean;
    port?: number;
    user?: string;
    pass?: string;
    from?: SmtpAddress | string;
    to?: string;
    tls?: SmtpTlsConfiguration;
}

/**
 * SMTP Trigger implementation
 */
class Smtp extends NotificationTrigger {
    static fromDeprecationWarningMessage =
        'WUD_TRIGGER_SMTP_[trigger_name]_FROM is deprecated, use WUD_TRIGGER_SMTP_[trigger_name]_FROM_ADDRESS instead';

    public configuration: SmtpConfiguration = {};
    public transporter?: Transporter;

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        const emailAddressSchema = this.joi
            .string()
            .required()
            .when('/allowcustomtld', {
                is: true,
                then: this.joi.string().email({ tlds: { allow: false } }),
                otherwise: this.joi.string().email(),
            });

        const extendedJoi = this.joi.extend({
            type: 'withBackwardCompatibility',
            base: this.joi
                .object({
                    address: emailAddressSchema,
                    name: this.joi.string().optional(),
                })
                .required(),
            messages: {
                'from.deprecated': Smtp.fromDeprecationWarningMessage,
            },
            coerce: {
                from: 'string',
                method(value: string, helpers: Joi.CustomHelpers) {
                    helpers.warn('from.deprecated');
                    return { value: { address: value } };
                },
            },
        });
        const nodemailerAddressSchema = (
            extendedJoi as unknown as {
                withBackwardCompatibility: () => Joi.ObjectSchema;
            }
        ).withBackwardCompatibility();

        return this.joi.object().keys({
            host: [
                this.joi.string().hostname().required(),
                this.joi.string().ip().required(),
            ],
            allowcustomtld: this.joi.boolean().default(false),
            port: this.joi.number().port().required(),
            user: this.joi.string(),
            pass: this.joi.string(),
            from: nodemailerAddressSchema,
            to: emailAddressSchema,
            tls: this.joi
                .object({
                    enabled: this.joi.boolean().default(false),
                    verify: this.joi.boolean().default(true),
                })
                .default({
                    enabled: false,
                    verify: true,
                }),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): SmtpConfiguration {
        return {
            ...this.configuration,
            host: this.configuration.host,
            port: this.configuration.port,
            user: this.configuration.user,
            pass: Smtp.mask(this.configuration.pass),
            from: this.configuration.from,
            to: this.configuration.to,
            tls: this.configuration.tls,
        };
    }

    /**
     * Init trigger.
     */
    async initTrigger(): Promise<void> {
        let auth: { user?: string; pass?: string } | undefined;
        if (this.configuration.user || this.configuration.pass) {
            auth = {
                user: this.configuration.user,
                pass: this.configuration.pass,
            };
        }
        this.transporter = nodemailer.createTransport({
            host: this.configuration.host,
            port: this.configuration.port,
            auth,
            secure: Boolean(this.configuration.tls?.enabled),
            tls: {
                rejectUnauthorized: this.configuration.tls
                    ? this.configuration.tls.verify
                    : true,
            },
        });
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.transporter!.sendMail({
            from: this.configuration.from,
            to: this.configuration.to,
            subject: payload.title,
            text: payload.body,
        });
    }
}

export default Smtp;
