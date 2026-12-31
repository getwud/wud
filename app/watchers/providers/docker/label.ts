import { buildPrefixedMetaKeys } from '../../metadata';

/**
 * WUD supported Docker labels.
 */
const dockerLabels = buildPrefixedMetaKeys('wud.');

export const {
    watch: wudWatch,
    tagInclude: wudTagInclude,
    tagExclude: wudTagExclude,
    tagTransform: wudTagTransform,
    watchDigest: wudWatchDigest,
    linkTemplate: wudLinkTemplate,
    linkChangelog: wudLinkChangelog,
    linkUpstream: wudLinkUpstream,
    linkDoc: wudLinkDoc,
    displayName: wudDisplayName,
    displayIcon: wudDisplayIcon,
    triggerInclude: wudTriggerInclude,
    triggerExclude: wudTriggerExclude,
    stack: wudStack,
    watchDelay: wudWatchDelay,
    tagDelay: wudTagDelay,
    watchDelayPatch: wudWatchDelayPatch,
    watchDelayMinor: wudWatchDelayMinor,
    watchDelayMajor: wudWatchDelayMajor,
    watchDelayFrom: wudWatchDelayFrom,
    watchDelayStrategy: wudWatchDelayStrategy,
} = dockerLabels;

/**
 * Docker compose project (stack) label.
 */
export const dockerComposeProject = 'com.docker.compose.project';

/**
 * Automatic rollback labels (Docker-only).
 */
export const wudRollbackEnable = 'wud.rollback.enable';
export const wudRollbackWindow = 'wud.rollback.window';
export const wudRollbackInterval = 'wud.rollback.interval';
export const wudRollbackGrace = 'wud.rollback.grace';
