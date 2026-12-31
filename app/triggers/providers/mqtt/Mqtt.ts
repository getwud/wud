import fs from 'fs/promises';
import mqtt, { IClientOptions, MqttClient } from 'mqtt';
import Trigger, { RollbackReport, TriggerConfiguration } from '../Trigger';
import Hass from './Hass';
import {
    registerContainerAdded,
    registerContainerUpdated,
    unregisterContainerAdded,
    unregisterContainerUpdated,
} from '../../../event';
import { Container, flatten } from '../../../model/container';
import { isOneshot } from '../../../runtime/mode';

const containerDefaultTopic = 'wud/container';
const hassDefaultPrefix = 'homeassistant';

/**
 * Get container topic.
 * @param baseTopic
 * @param container
 * @return {string}
 */
function getContainerTopic({ baseTopic, container }) {
    const containerName = container.name.replace(/\./g, '-');
    return `${baseTopic}/${container.watcher}/${containerName}`;
}

export interface MqqtConfiguration extends TriggerConfiguration {
    url: string;
    topic: string;
    clientid: string;
    user: string;
    password: string;
    hass: {
        enabled: boolean;
        prefix: string;
        discovery: boolean;
        entities: 'all' | 'summary';
        discovery_entities?: 'all' | 'summary';
        deviceid: string;
        devicename: string;
    };
    tls: {
        clientkey: string;
        clientcert: string;
        cachain: string;
        rejectunauthorized: boolean;
    };
}

/**
 * MQTT Trigger implementation
 */
class Mqtt extends Trigger {
    /**
     * Get the Trigger configuration schema.
     * @returns {*}
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({
                    scheme: ['mqtt', 'mqtts', 'tcp', 'tls', 'ws', 'wss'],
                })
                .required(),
            topic: this.joi.string().default(containerDefaultTopic),
            clientid: this.joi
                .string()
                .default(`wud_${Math.random().toString(16).substring(2, 10)}`),
            user: this.joi.string(),
            password: this.joi.string(),
            hass: this.joi
                .object({
                    enabled: this.joi.boolean().default(false),
                    prefix: this.joi.string().default(hassDefaultPrefix),
                    discovery: this.joi.boolean().when('enabled', {
                        is: true,
                        then: this.joi.boolean().default(true),
                    }),
                    entities: this.joi
                        .string()
                        .valid('all', 'summary')
                        .when('discovery_entities', {
                            is: this.joi.exist(),
                            then: this.joi
                                .string()
                                .valid('all', 'summary')
                                .default(this.joi.ref('discovery_entities')),
                            otherwise: this.joi
                                .string()
                                .valid('all', 'summary')
                                .default('all'),
                        }),
                    discovery_entities: this.joi
                        .string()
                        .valid('all', 'summary'),
                    deviceid: this.joi.string().default('wud'),
                    devicename: this.joi.string().default('wud'),
                })
                .default({
                    enabled: false,
                    prefix: hassDefaultPrefix,
                    discovery: false,
                    entities: 'all',
                    discovery_entities: 'all',
                    deviceid: 'wud',
                    devicename: 'wud',
                }),
            tls: this.joi
                .object({
                    clientkey: this.joi.string(),
                    clientcert: this.joi.string(),
                    cachain: this.joi.string(),
                    rejectunauthorized: this.joi.boolean().default(true),
                })
                .default({
                    clientkey: undefined,
                    clientcert: undefined,
                    cachain: undefined,
                    rejectunauthorized: true,
                }),
        });
    }

    declare configuration: MqqtConfiguration;

    /**
     * Sanitize sensitive data
     * @returns {*}
     */
    maskConfiguration() {
        return {
            ...this.configuration,
            url: Mqtt.maskUrl(this.configuration.url),
            topic: this.configuration.topic,
            user: this.configuration.user,
            password: Mqtt.mask(this.configuration.password),
            hass: this.configuration.hass,
        };
    }

    private hass: Hass;
    private client: MqttClient;

    async initTrigger() {
        // Enforce simple mode
        this.configuration.mode = 'simple';

        if (this.configuration.hass.enabled) {
            this.hass = new Hass({
                configuration: this.configuration,
                log: this.log,
            });
        }

        // Set MQTT connection options and create client
        const options: IClientOptions = {
            clientId: this.configuration.clientid,
        };
        if (this.configuration.user) {
            options.username = this.configuration.user;
        }
        if (this.configuration.password) {
            options.password = this.configuration.password;
        }
        if (this.configuration.tls.clientkey) {
            options.key = await fs.readFile(this.configuration.tls.clientkey);
        }
        if (this.configuration.tls.clientcert) {
            options.cert = await fs.readFile(this.configuration.tls.clientcert);
        }
        if (this.configuration.tls.cachain) {
            options.ca = [await fs.readFile(this.configuration.tls.cachain)];
        }
        options.rejectUnauthorized = this.configuration.tls.rejectunauthorized;
        options.manualConnect = true;
        options.reconnectPeriod = 10000; // Reconnect every 10 seconds
        if (this.hass && !isOneshot()) {
            options.will = this.hass.getWill();
        }
        this.client = mqtt.connect(this.configuration.url, options);

        // Register MQTT connection event handlers
        this.client.on('connect', () => {
            this.log.debug('MQTT client connected');
            if (this.hass && !isOneshot()) {
                this.hass.updateConnectionStatusSensor(true);
            }
        });

        this.client.on('reconnect', () => {
            this.log.debug('MQTT client reconnecting');
        });

        this.client.on('close', () => {
            this.log.debug('MQTT connection closed');
        });

        this.client.on('disconnect', (packet) => {
            this.log.debug(
                `MQTT client disconnected, reasonCode: ${packet?.reasonCode}`,
            );
        });

        this.client.on('error', (error: mqtt.ErrorWithReasonCode) => {
            const message =
                error?.code &&
                error?.message &&
                !error.message.includes(error.code.toString())
                    ? `${error.message} (${error.code})`
                    : error?.message || error?.code || error;
            this.log.error(`MQTT client error (${message})`);
        });

        this.client.on('end', () => {
            this.log.debug('MQTT client ended');
        });

        // Start MQTT client and initialize HA integration if enabled
        this.client.connect();
        if (this.hass) {
            this.hass.init(this.client);
        }
        registerContainerAdded(this.onContainerAdded);
        registerContainerUpdated(this.onContainerUpdated);
    }

    private onContainerAdded = async (container: Container): Promise<void> => {
        try {
            await this.trigger(container);
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(
                `Cannot publish container added to MQTT (${message})`,
            );
            this.log.debug(e);
        }
    };

    private onContainerUpdated = async (
        container: Container,
    ): Promise<void> => {
        try {
            await this.trigger(container);
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.log.warn(
                `Cannot publish container updated to MQTT (${message})`,
            );
            this.log.debug(e);
        }
    };

    /**
     * Send an MQTT message with new image version details.
     *
     * @param container the container
     */
    async trigger(container: Container) {
        if (!this.client || !this.client.connected) {
            throw new Error('MQTT client is not connected');
        }
        const containerTopic = getContainerTopic({
            baseTopic: this.configuration.topic,
            container,
        });

        this.log.debug(`Publish container result to ${containerTopic}`);
        return new Promise<void>((resolve, reject) => {
            this.client.publish(
                containerTopic,
                JSON.stringify(flatten(container)),
                {
                    retain: true,
                },
                (err) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve();
                    }
                },
            );
        });
    }

    /**
     * Mqtt trigger does not support batch mode.
     */

    async triggerBatch() {
        throw new Error('This trigger does not support "batch" mode');
    }

    /**
     * MQTT publishes one topic per container: no batch execution.
     */
    supportsBatch(): boolean {
        return false;
    }

    /**
     * This trigger supports rollback notifications.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Publish a rollback report on the `<topic>/rollback` MQTT topic.
     * @param rollbackReport the rollback report
     */
    async triggerRollback(rollbackReport: RollbackReport) {
        const rollbackTopic = `${this.configuration.topic}/rollback`;
        this.log.debug(`Publish rollback report to ${rollbackTopic}`);
        this.client.publish(rollbackTopic, JSON.stringify(rollbackReport));
    }

    /**
     * Deregister the component
     */
    async deregisterComponent(): Promise<void> {
        unregisterContainerAdded(this.onContainerAdded);
        unregisterContainerUpdated(this.onContainerUpdated);
        if (this.hass && !isOneshot()) {
            this.hass.updateConnectionStatusSensor(false);
        }
        if (this.client && typeof this.client.end === 'function') {
            this.client.end(true);
        }
    }
}

export default Mqtt;
