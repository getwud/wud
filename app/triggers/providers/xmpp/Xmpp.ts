import { client, xml } from '@xmpp/client';
import { type Container } from '../../../model/container';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface XmppConfiguration extends NotificationConfiguration {
    service?: string;
    domain?: string;
    user?: string;
    password?: string;
    to?: string;
    timeout?: number;
}

/**
 * XMPP Trigger implementation
 */
class Xmpp extends NotificationTrigger {
    public configuration: XmppConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            service: this.joi
                .string()
                .uri({ scheme: ['xmpp', 'xmpps', 'ws', 'wss'] })
                .required(),
            domain: this.joi.string().optional(),
            user: this.joi.string().required(),
            password: this.joi.string().required(),
            to: this.joi.string().required(),
            timeout: this.joi.number().greater(0).default(10_000),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): XmppConfiguration {
        return {
            ...this.configuration,
            service: this.configuration.service,
            domain: this.configuration.domain,
            user: this.configuration.user,
            password: Xmpp.mask(this.configuration.password),
            to: this.configuration.to,
        };
    }

    /**
     * Init trigger.
     */
    async initTrigger(): Promise<void> {
        // Nothing to do for XMPP since we connect per message
    }

    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<Container | Container[] | void> {
        await this.sendMessage(payload.title, payload.body);
        if (payload.mode === 'simple') {
            return payload.container;
        }
        if (payload.mode === 'batch') {
            return payload.containers;
        }
        return undefined;
    }

    /**
     * Post a message to an XMPP recipient.
     */
    async sendMessage(title: string, body: string): Promise<void> {
        return new Promise((resolve, reject) => {
            let settled = false;
            let timeoutHandle: ReturnType<typeof setTimeout> | undefined =
                undefined;

            const settle = (err?: Error) => {
                if (settled) {
                    return;
                }
                settled = true;
                if (timeoutHandle) {
                    clearTimeout(timeoutHandle);
                }
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            };

            const xmpp = client({
                service: this.configuration.service,
                domain: this.configuration.domain,
                username: this.configuration.user,
                password: this.configuration.password,
            });

            xmpp.on('error', (err: Error) => {
                this.log.error(`XMPP Error: ${err.message}`);
                settle(err);
            });

            xmpp.on('online', async (address: { toString(): string }) => {
                this.log.debug(`XMPP online as ${address.toString()}`);

                try {
                    const message = xml(
                        'message',
                        { type: 'chat', to: this.configuration.to },
                        xml('body', {}, `${title}\n\n${body}`),
                    );
                    await xmpp.send(message);
                    settle();
                } catch (e: unknown) {
                    settle(e instanceof Error ? e : new Error(String(e)));
                } finally {
                    await xmpp.stop().catch(() => undefined);
                }
            });

            xmpp.start().catch((err: Error) => {
                this.log.error(`XMPP Start Error: ${err.message}`);
                settle(err);
            });

            timeoutHandle = setTimeout(() => {
                const err = new Error(
                    `XMPP session timed out after ${this.configuration.timeout}ms`,
                );
                this.log.error(err.message);
                try {
                    xmpp.stop().catch(() => undefined);
                } catch {
                    // The connection may not be initialized yet
                }
                settle(err);
            }, this.configuration.timeout);
        });
    }
}

export default Xmpp;
