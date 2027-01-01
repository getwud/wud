import { collectDefaultMetrics, register } from '@prometheus-io/client';

import logger from '../log';
const log = logger.child({ component: 'prometheus' });
import * as configuration from '../configuration';
import * as container from './container';
import * as trigger from './trigger';
import * as watcher from './watcher';
import * as registry from './registry';

/**
 * Start the Prometheus registry.
 */
export function init(): void {
    const prometheusConfiguration = configuration.getPrometheusConfiguration();
    if (!prometheusConfiguration.enabled) {
        log.info('Prometheus monitoring disabled');
        return;
    }
    log.info('Init Prometheus module');
    collectDefaultMetrics();
    container.init();
    registry.init();
    trigger.init();
    watcher.init();
}

/**
 * Return all metrics as string for Prometheus scrapping.
 */
export async function output(): Promise<string> {
    return register.metrics();
}
