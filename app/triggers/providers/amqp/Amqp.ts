import amqp from 'amqplib';
import { type Container } from '../../../model/container';
import { type RollbackReport } from '../Trigger';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationMode,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface AmqpConfiguration extends NotificationConfiguration {
    url?: string;
    exchange?: string;
    routingkey?: string;
    exchangetype?: 'direct' | 'topic' | 'fanout' | 'headers';
    persistent?: boolean;
}

export interface AmqpMessagePayload {
    title: string;
    message: string;
    mode: NotificationMode;
    container?: Container;
    count?: number;
    containers?: Container[];
    rollbackReport?: RollbackReport;
}

interface AmqpChannel {
    assertExchange(
        exchange: string,
        type: string,
        options?: { durable?: boolean },
    ): Promise<unknown>;
    publish(
        exchange: string,
        routingKey: string,
        content: Buffer,
        options?: { persistent?: boolean; contentType?: string },
    ): boolean;
    close(): Promise<void>;
}

interface AmqpConnection {
    on(event: 'error', listener: (err: Error) => void): void;
    on(event: 'close', listener: () => void): void;
    createChannel(): Promise<AmqpChannel>;
    close(): Promise<void>;
}

/**
 * AMQP / RabbitMQ Trigger implementation
 */
class Amqp extends NotificationTrigger {
    public configuration: AmqpConfiguration = {};
    public connection: AmqpConnection | null = null;
    public channel: AmqpChannel | null = null;

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['amqp', 'amqps'] })
                .required(),
            exchange: this.joi.string().allow('').default(''),
            routingkey: this.joi.string().default('wud-container'),
            exchangetype: this.joi
                .string()
                .valid('direct', 'topic', 'fanout', 'headers')
                .default('topic'),
            persistent: this.joi.boolean().default(true),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): AmqpConfiguration {
        return {
            ...this.configuration,
            url: Amqp.mask(this.configuration.url),
        };
    }

    /**
     * Get or create AMQP channel.
     */
    async getChannel(): Promise<AmqpChannel> {
        if (!this.connection) {
            this.connection = (await amqp.connect(
                this.configuration.url!,
            )) as unknown as AmqpConnection;
            this.connection.on('error', (err: Error) => {
                this.log.warn(`AMQP connection error: ${err.message}`);
            });
            this.connection.on('close', () => {
                this.connection = null;
                this.channel = null;
            });
        }
        if (!this.channel) {
            this.channel = await this.connection.createChannel();
            if (this.configuration.exchange) {
                await this.channel.assertExchange(
                    this.configuration.exchange,
                    this.configuration.exchangetype!,
                    { durable: true },
                );
            }
        }
        return this.channel;
    }

    protected sendNotification(payload: NotificationPayload): Promise<boolean> {
        const message: AmqpMessagePayload = {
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
     * Publish payload to exchange and routing key.
     */
    async publishMessage(message: AmqpMessagePayload): Promise<boolean> {
        const channel = await this.getChannel();
        const content = Buffer.from(JSON.stringify(message));
        return channel.publish(
            this.configuration.exchange ?? '',
            this.configuration.routingkey!,
            content,
            {
                persistent: this.configuration.persistent,
                contentType: 'application/json',
            },
        );
    }

    /**
     * Cleanup AMQP connection on deregistration.
     */
    async deregisterComponent(): Promise<void> {
        try {
            if (this.channel) {
                await this.channel.close();
            }
            if (this.connection) {
                await this.connection.close();
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.debug(`Error closing AMQP connection: ${message}`);
        }
    }
}

export default Amqp;
