import { Counter, register } from '@prometheus-io/client';

let triggerCounter: Counter<'type' | 'name' | 'status'> | undefined;

export function init(): void {
    // Replace counter if init is called more than once
    if (triggerCounter) {
        register.removeSingleMetric('wud_trigger_count');
    }
    triggerCounter = new Counter({
        name: 'wud_trigger_count',
        help: 'Total count of trigger events',
        labelNames: ['type', 'name', 'status'],
    });
}

export function getTriggerCounter():
    Counter<'type' | 'name' | 'status'> | undefined {
    return triggerCounter;
}
