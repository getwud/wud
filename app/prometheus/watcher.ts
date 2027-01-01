import { Gauge, register } from '@prometheus-io/client';

let watchContainerGauge: Gauge<'type' | 'name'> | undefined;

export function init(): void {
    // Replace gauge if init is called more than once
    if (watchContainerGauge) {
        register.removeSingleMetric('wud_watcher_total');
    }
    watchContainerGauge = new Gauge({
        name: 'wud_watcher_total',
        help: 'The number of watched containers',
        labelNames: ['type', 'name'],
    });
}

export function getWatchContainerGauge(): Gauge<'type' | 'name'> | undefined {
    return watchContainerGauge;
}
