import type { Container } from '../../../model/container';
import Trigger, { type TriggerConfiguration } from '../Trigger';

export interface MockConfiguration extends TriggerConfiguration {
    mock?: string;
}

/**
 * Mock Trigger implementation (for tests)
 */
class Mock extends Trigger {
    public configuration: MockConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            mock: this.joi.string().default('mock'),
        });
    }

    /**
     * Mock trigger only logs a dummy line...
     */
    async trigger(container: Container): Promise<void> {
        this.log.info(
            `MOCK triggered title = \n${this.renderSimpleTitle(container)}`,
        );
        this.log.info(
            `MOCK triggered body  = \n${this.renderSimpleBody(container)}`,
        );
    }

    /**
     * Mock trigger only logs a dummy line...
     */
    async triggerBatch(containers: Container[]): Promise<void> {
        this.log.info(
            `MOCK triggered title = \n${this.renderBatchTitle(containers)}`,
        );
        this.log.info(
            `MOCK triggered body  = \n${this.renderBatchBody(containers)}`,
        );
    }
}

export default Mock;
