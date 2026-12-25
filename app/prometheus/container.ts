import { Gauge, register } from '@prometheus-io/client';
import * as storeContainer from '../store/container';
import log from '../log';
import { flatten } from '../model/container';
import {
    registerContainerAdded,
    registerContainerUpdated,
    registerContainerRemoved,
} from '../event';

let gaugeContainer;
let metricsDirty = true;
let listenersRegistered = false;

export const CONTAINER_METRIC_LABEL_NAMES = [
    'changelog_url',
    'cooling_down_until',
    'delay',
    'delay_from',
    'display_icon',
    'display_name',
    'documentation_url',
    'error_message',
    'exclude_tags',
    'id',
    'image_architecture',
    'image_created',
    'image_digest_repo',
    'image_digest_value',
    'image_digest_watch',
    'image_id',
    'image_name',
    'image_os',
    'image_registry_name',
    'image_registry_url',
    'image_tag_semver',
    'image_tag_value',
    'image_variant',
    'image_version',
    'include_tags',
    'is_cooling_down',
    'is_official',
    'is_snoozed',
    'labels',
    'link_template',
    'link',
    'name',
    'result_changelog_url',
    'result_created',
    'result_digest',
    'result_link',
    'result_tag',
    'result_version',
    'snoozed_until',
    'snoozed_version',
    'stack',
    'status',
    'transform_tags',
    'trigger_exclude',
    'trigger_include',
    'update_available',
    'update_kind_kind',
    'update_kind_local_value',
    'update_kind_remote_value',
    'update_kind_semver_diff',
    'upstream_url',
    'watcher',
] as const;

const CONTAINER_METRIC_LABEL_NAMES_SET = new Set<string>(
    CONTAINER_METRIC_LABEL_NAMES,
);

/**
 * Populate gauge.
 */
export function populateGauge() {
    if (!metricsDirty || !gaugeContainer) {
        return;
    }

    gaugeContainer.reset();
    storeContainer.getContainers().forEach((container) => {
        try {
            const flatContainer = flatten(container);
            const flatContainerWithoutLabels = Object.keys(flatContainer)
                .filter(
                    (key) =>
                        !key.startsWith('labels_') &&
                        CONTAINER_METRIC_LABEL_NAMES_SET.has(key),
                )
                .reduce((obj, key) => {
                    obj[key] = flatContainer[key];
                    return obj;
                }, {});
            gaugeContainer.set(flatContainerWithoutLabels, 1);
        } catch (e) {
            log.warn(
                `${container.id} - Error when adding container to the metrics (${e.message})`,
            );
            log.debug(e);
        }
    });
    metricsDirty = false;
}

/**
 * Init Container prometheus gauge.
 */
export function init() {
    // Replace gauge if init is called more than once
    register.removeSingleMetric('wud_containers');
    gaugeContainer = new Gauge({
        name: 'wud_containers',
        help: 'The watched containers',
        collect() {
            populateGauge();
        },
        labelNames: [...CONTAINER_METRIC_LABEL_NAMES],
    });
    log.debug('Init container metrics');
    metricsDirty = true;
    if (!listenersRegistered) {
        registerContainerAdded(() => {
            metricsDirty = true;
        });
        registerContainerUpdated(() => {
            metricsDirty = true;
        });
        registerContainerRemoved(() => {
            metricsDirty = true;
        });
        listenersRegistered = true;
    }
    populateGauge();
    return gaugeContainer;
}

export function testable_reset() {
    metricsDirty = true;
    listenersRegistered = false;
    register.removeSingleMetric('wud_containers');
    gaugeContainer = undefined;
}
