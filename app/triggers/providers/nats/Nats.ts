import {
    connect,
    nkeyAuthenticator,
    type NatsConnection,
    type NodeConnectionOptions,
} from '@nats-io/transport-node';
import Trigger, {
    type RollbackReport,
    type TriggerConfiguration,
} from '../Trigger';
import { type Container } from '../../../model/container';

const encoder = new TextEncoder();

export interface NatsConfiguration extends TriggerConfiguration {
    servers?: string;
    subject?: string;
    user?: string;
    password?: string;
    token?: string;
    nkey?: string;
    disabletitle?: boolean;
}

/**
 * NATS Trigger implementation
 */
class Nats extends Trigger {
    public configuration: NatsConfiguration = {};
    public nc?: NatsConnection;

    /**
     * Get the Trigger configuration schema.
     * @returns {*}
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
     * @returns {*}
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
     * @returns {Promise<NatsConnection>}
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

    /**
     * Publish container update to NATS subject.
     * @param container the container
     * @returns {Promise<void>}
     */
    async trigger(container: Container): Promise<void> {
        const payload = {
            title: this.configuration.disabletitle
                ? ''
                : this.renderSimpleTitle(container),
            message: this.renderSimpleBody(container),
            mode: 'simple',
            container,
        };
        return this.publishMessage(payload);
    }

    /**
     * Publish batch container updates to NATS subject.
     * @param containers
     * @returns {Promise<void>}
     */
    async triggerBatch(containers: Container[]): Promise<void> {
        const payload = {
            title: this.configuration.disabletitle
                ? ''
                : this.renderBatchTitle(containers),
            message: this.renderBatchBody(containers),
            mode: 'batch',
            count: containers.length,
            containers,
        };
        return this.publishMessage(payload);
    }

    /**
     * Publish encoded message to NATS subject.
     * @param {Record<string, unknown>} message
     * @returns {Promise<void>}
     */
    async publishMessage(message: Record<string, unknown>): Promise<void> {
        const nc = await this.getConnection();
        const data = encoder.encode(JSON.stringify(message));
        nc.publish(this.configuration.subject || 'wud.container', data);
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Publish a rollback report to the NATS subject.
     * @param rollbackReport the rollback report
     * @returns {Promise<void>}
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<void> {
        return this.publishMessage({
            title: this.configuration.disabletitle
                ? ''
                : this.renderRollbackTitle(rollbackReport),
            message: this.renderRollbackBody(rollbackReport),
            mode: 'rollback',
            rollbackReport,
        });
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
