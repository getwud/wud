import type { ProducerOptions, SASLMechanismValue } from '@platformatic/kafka';
import Trigger, {
    type RollbackReport,
    type TriggerConfiguration,
} from '../Trigger';
import { type Container } from '../../../model/container';

export interface KafkaAuthConfiguration {
    type: SASLMechanismValue;
    user: string;
    password: string;
}

export interface KafkaConfiguration extends TriggerConfiguration {
    brokers?: string;
    topic?: string;
    clientId?: string;
    ssl?: boolean;
    authentication?: KafkaAuthConfiguration;
}

/**
 * Kafka Trigger implementation
 */
class Kafka extends Trigger {
    public configuration: KafkaConfiguration = {};
    public producerOptions!: ProducerOptions<string, string, string, string>;

    /**
     * Get the Trigger configuration schema.
     * @returns {*}
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            brokers: this.joi.string().required(),
            topic: this.joi.string().default('wud-container'),
            clientId: this.joi.string().default('wud'),
            ssl: this.joi.boolean().default(false),
            authentication: this.joi.object({
                type: this.joi
                    .string()
                    .allow('PLAIN')
                    .allow('SCRAM-SHA-256')
                    .allow('SCRAM-SHA-512')
                    .default('PLAIN'),
                user: this.joi.string().required(),
                password: this.joi.string().required(),
            }),
        });
    }

    /**
     * Sanitize sensitive data
     * @returns {*}
     */
    maskConfiguration(): KafkaConfiguration {
        return {
            ...this.configuration,
            brokers: Kafka.maskUrlList(this.configuration.brokers),
            topic: this.configuration.topic,
            clientId: this.configuration.clientId,
            ssl: this.configuration.ssl,
            authentication: this.configuration.authentication
                ? {
                      type: this.configuration.authentication.type,
                      user: this.configuration.authentication.user,
                      password: Kafka.mask(
                          this.configuration.authentication.password,
                      ),
                  }
                : undefined,
        };
    }

    /**
     * Init trigger.
     */
    async initTrigger(): Promise<void> {
        const bootstrapBrokers = (this.configuration.brokers || '')
            .split(/\s*,\s*/)
            .map((broker) => broker.trim())
            .filter((broker) => broker.length > 0);
        const options: ProducerOptions<string, string, string, string> = {
            clientId: this.configuration.clientId || 'wud',
            bootstrapBrokers,
        };
        if (this.configuration.ssl) {
            options.tls = {};
        }
        if (this.configuration.authentication) {
            options.sasl = {
                mechanism: this.configuration.authentication.type,
                username: this.configuration.authentication.user,
                password: this.configuration.authentication.password,
            };
        }
        this.producerOptions = options;
    }

    /**
     * Send one or more string values to the configured Kafka topic and close the producer.
     */
    async sendValues(values: string[]): Promise<void> {
        const { Producer, stringSerializers } =
            await import('@platformatic/kafka');
        const topic = this.configuration.topic || 'wud-container';
        const producer = new Producer({
            ...this.producerOptions,
            serializers: stringSerializers,
        });
        try {
            await producer.send({
                messages: values.map((value) => ({ topic, value })),
            });
        } finally {
            await producer.close();
        }
    }

    /**
     * Send a record to a Kafka topic with new container version details.
     *
     * @param container the container
     * @returns {Promise<void>}
     */
    async trigger(container: Container): Promise<void> {
        await this.sendValues([JSON.stringify(container)]);
    }

    /**
     * Send a record to a Kafka topic with new container versions details.
     * @param containers
     * @returns {Promise<void>}
     */
    async triggerBatch(containers: Container[]): Promise<void> {
        await this.sendValues(
            containers.map((container) => JSON.stringify(container)),
        );
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Send a rollback report to the Kafka topic.
     * @param rollbackReport the rollback report
     * @returns {Promise<void>}
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<void> {
        await this.sendValues([
            JSON.stringify({
                title: this.renderRollbackTitle(rollbackReport),
                message: this.renderRollbackBody(rollbackReport),
                rollbackReport,
            }),
        ]);
    }
}

export default Kafka;
