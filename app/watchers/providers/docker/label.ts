// @ts-nocheck
/**
 * WUD supported Docker labels.
 */

/**
 * Should the container be tracked? (true | false).
 */
export const wudWatch = 'wud.watch';

/**
 * Optional regex indicating what tags to consider.
 */
export const wudTagInclude = 'wud.tag.include';

/**
 * Optional regex indicating what tags to not consider.
 */
export const wudTagExclude = 'wud.tag.exclude';

/**
 * Optional transform function to apply to the tag.
 */
export const wudTagTransform = 'wud.tag.transform';

/**
 * Should container digest be tracked? (true | false).
 */
export const wudWatchDigest = 'wud.watch.digest';

/**
 * Optional templated string pointing to a browsable link.
 */
export const wudLinkTemplate = 'wud.link.template';

/**
 * Optional link pointing to container changelog / release notes.
 */
export const wudLinkChangelog = 'wud.link.changelog';

/**
 * Optional link pointing to upstream source code repository.
 */
export const wudLinkUpstream = 'wud.link.upstream';

/**
 * Optional link pointing to documentation.
 */
export const wudLinkDoc = 'wud.link.doc';

/**
 * Optional friendly name to display.
 */
export const wudDisplayName = 'wud.display.name';

/**
 * Optional friendly icon to display.
 */
export const wudDisplayIcon = 'wud.display.icon';

/**
 * Optional list of triggers to include
 */
export const wudTriggerInclude = 'wud.trigger.include';

/**
 * Optional list of triggers to exclude
 */
export const wudTriggerExclude = 'wud.trigger.exclude';

/**
 * Docker compose project (stack) label.
 */
export const dockerComposeProject = 'com.docker.compose.project';

/**
 * Optional stack/project override label.
 */
export const wudStack = 'wud.stack';

/**
 * Optional cool-down delay before update is considered available.
 */
export const wudWatchDelay = 'wud.watch.delay';
export const wudTagDelay = 'wud.tag.delay';

/**
 * Optional per-SemVer-kind cool-down delays before update is considered available.
 */
export const wudWatchDelayPatch = 'wud.watch.delay.patch';
export const wudWatchDelayMinor = 'wud.watch.delay.minor';
export const wudWatchDelayMajor = 'wud.watch.delay.major';

/**
 * Start of the cool-down delay: image creation date or first detection
 * by WUD (created | detected).
 */
export const wudWatchDelayFrom = 'wud.watch.delay.from';

/**
 * Cool-down candidate selection strategy (latest | matured).
 */
export const wudWatchDelayStrategy = 'wud.watch.delay.strategy';

/**
 * Enable automatic rollback when the replacement container fails its health
 * gate. (true | false).
 */
export const wudRollbackEnable = 'wud.rollback.enable';

/**
 * Health-check deadline (ms) for containers that declare a HEALTHCHECK.
 */
export const wudRollbackWindow = 'wud.rollback.window';

/**
 * Health-check poll interval (ms).
 */
export const wudRollbackInterval = 'wud.rollback.interval';

/**
 * Smoke-test duration (ms) for containers without a HEALTHCHECK.
 */
export const wudRollbackGrace = 'wud.rollback.grace';
