import {
    connect,
    nkeyAuthenticator,
    type NatsConnection,
    type NodeConnectionOptions,
} from '@nats-io/transport-node';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

const encoder = new TextEncoder();

export interface NatsConfiguration extends NotificationConfiguration {
    servers?: string;
    subject?: string;
    user?: string;
    password?: string;
    token?: string;
    nkey?: string;
}

/**
 * NATS Trigger implementation
 */
class Nats extends NotificationTrigger {
    public configuration: NatsConfiguration = {};
    public nc?: NatsConnection;

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            servers: this.joi.string().required(),
            subject: this.joi.string().default('wud.container'),
            user: this.joi.string(),
            password: this.joi.string(),
            token: this.joi.string(),
            nkey: this.joi.string(),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): NatsConfiguration {
        return {
            ...this.configuration,
            servers: Nats.maskUrlList(this.configuration.servers, {
                maskUsername: true,
            }),
            password: this.configuration.password
                ? Nats.mask(this.configuration.password)
                : undefined,
            token: this.configuration.token
                ? Nats.mask(this.configuration.token)
                : undefined,
            nkey: this.configuration.nkey
                ? Nats.mask(this.configuration.nkey)
                : undefined,
        };
    }

    /**
     * Get or create active NATS connection.
     */
    async getConnection(): Promise<NatsConnection> {
        if (!this.nc || this.nc.isClosed()) {
            const servers = (this.configuration.servers || '')
                .split(',')
                .map((s) => s.trim())
                .filter((s) => s.length > 0);

            const connectionOptions: NodeConnectionOptions = {
                servers,
            };

            if (this.configuration.user && this.configuration.password) {
                connectionOptions.user = this.configuration.user;
                connectionOptions.pass = this.configuration.password;
            } else if (this.configuration.token) {
                connectionOptions.token = this.configuration.token;
            } else if (this.configuration.nkey) {
                connectionOptions.authenticator = nkeyAuthenticator(
                    encoder.encode(this.configuration.nkey),
                );
            }

            this.nc = await connect(connectionOptions);
        }
        return this.nc;
    }

    protected sendNotification(payload: NotificationPayload): Promise<void> {
        const message: Record<string, unknown> = {
            title: payload.title,
            message: payload.body,
            mode: payload.mode,
        };
        if (payload.mode === 'simple') {
            message.container = payload.container;
        } else if (payload.mode === 'batch') {
            message.count = payload.containers?.length ?? 0;
            message.containers = payload.containers;
        } else if (payload.mode === 'rollback') {
            message.rollbackReport = payload.rollbackReport;
        }
        return this.publishMessage(message);
    }

    /**
     * Publish encoded message to NATS subject.
     */
    async publishMessage(message: Record<string, unknown>): Promise<void> {
        const nc = await this.getConnection();
        const data = encoder.encode(JSON.stringify(message));
        nc.publish(this.configuration.subject || 'wud.container', data);
    }

    /**
     * Drain and close NATS connection on deregistration.
     */
    async deregisterComponent(): Promise<void> {
        try {
            if (this.nc && !this.nc.isClosed()) {
                await this.nc.drain();
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.debug(`Error draining NATS connection: ${message}`);
        }
    }
}

export default Nats;
