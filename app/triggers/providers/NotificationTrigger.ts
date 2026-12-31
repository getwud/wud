import Trigger, {
    type RollbackReport,
    type TriggerConfiguration,
} from './Trigger';
import { type Container } from '../../model/container';

export type NotificationMode = 'simple' | 'batch' | 'rollback';

export interface NotificationConfiguration extends TriggerConfiguration {
    disabletitle?: boolean;
}

export interface NotificationPayload {
    mode: NotificationMode;
    title: string;
    body: string;
    text: string;
    container?: Container;
    containers?: Container[];
    rollbackReport?: RollbackReport;
}

/**
 * Base class for notification triggers.
 *
 * Centralizes title/body rendering, `disabletitle` handling, message formatting,
 * and rollback notification opt-in across simple, batch, and rollback modes.
 */
abstract class NotificationTrigger extends Trigger {
    public configuration: NotificationConfiguration = {};

    /**
     * Notification triggers support rollback notifications by default.
     */
    supportsRollbackNotifications(): boolean {
        return true;
    }

    /**
     * Resolve the effective title, returning an empty string when `disabletitle` is enabled.
     */
    protected resolveTitle(rawTitle: string): string {
        return this.configuration.disabletitle ? '' : rawTitle;
    }

    /**
     * Combine title and body into a single formatted text message.
     * Subclasses can override this for provider-specific formatting.
     */
    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `${title}\n\n${body}` : body;
    }

    /**
     * Compose a formatted message for a single container notification.
     */
    composeMessage(container: Container): string {
        const body = this.renderSimpleBody(container);
        const title = this.configuration.disabletitle
            ? ''
            : this.resolveTitle(this.renderSimpleTitle(container));
        return this.formatTitleAndBody(title, body);
    }

    /**
     * Compose a formatted message for a batch container notification.
     */
    composeBatchMessage(containers: Container[]): string {
        const body = this.renderBatchBody(containers);
        const title = this.configuration.disabletitle
            ? ''
            : this.resolveTitle(this.renderBatchTitle(containers));
        return this.formatTitleAndBody(title, body);
    }

    /**
     * Send a notification for a single container.
     */
    async trigger(container: Container): Promise<unknown> {
        const body = this.renderSimpleBody(container);
        const title = this.configuration.disabletitle
            ? ''
            : this.resolveTitle(this.renderSimpleTitle(container));
        return this.sendNotification({
            mode: 'simple',
            title,
            body,
            text: this.formatTitleAndBody(title, body),
            container,
        });
    }

    /**
     * Send a notification for a batch of containers.
     */
    async triggerBatch(containers: Container[]): Promise<unknown> {
        const body = this.renderBatchBody(containers);
        const title = this.configuration.disabletitle
            ? ''
            : this.resolveTitle(this.renderBatchTitle(containers));
        return this.sendNotification({
            mode: 'batch',
            title,
            body,
            text: this.formatTitleAndBody(title, body),
            containers,
        });
    }

    /**
     * Send a notification for a rollback report.
     */
    async triggerRollback(rollbackReport: RollbackReport): Promise<unknown> {
        const body = this.renderRollbackBody(rollbackReport);
        const title = this.configuration.disabletitle
            ? ''
            : this.resolveTitle(this.renderRollbackTitle(rollbackReport));
        return this.sendNotification({
            mode: 'rollback',
            title,
            body,
            text: this.formatTitleAndBody(title, body),
            rollbackReport,
        });
    }

    /**
     * Deliver the rendered notification payload via the provider's transport.
     */
    protected abstract sendNotification(
        payload: NotificationPayload,
    ): Promise<unknown>;
}

export default NotificationTrigger;
