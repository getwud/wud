import { Summary, register } from '@prometheus-io/client';

let summaryGetTags: Summary<'type' | 'name'> | undefined;

export function init(): void {
    // Replace summary if init is called more than once
    if (summaryGetTags) {
        register.removeSingleMetric('wud_registry_response');
    }
    summaryGetTags = new Summary({
        name: 'wud_registry_response',
        help: 'The Registry response time (in second)',
        labelNames: ['type', 'name'],
    });
}

export function getSummaryTags(): Summary<'type' | 'name'> | undefined {
    return summaryGetTags;
}
