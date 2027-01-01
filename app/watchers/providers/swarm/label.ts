import {
    WUD_META_KEYS,
    buildPrefixedMetaKeys,
    getPrefixedMetaValue,
} from '../../metadata';

export const {
    watch: KEY_WATCH,
    tagInclude: KEY_TAG_INCLUDE,
    tagExclude: KEY_TAG_EXCLUDE,
    tagTransform: KEY_TAG_TRANSFORM,
    watchDigest: KEY_WATCH_DIGEST,
    linkTemplate: KEY_LINK_TEMPLATE,
    linkChangelog: KEY_LINK_CHANGELOG,
    linkUpstream: KEY_LINK_UPSTREAM,
    linkDoc: KEY_LINK_DOC,
    displayName: KEY_DISPLAY_NAME,
    displayIcon: KEY_DISPLAY_ICON,
    triggerInclude: KEY_TRIGGER_INCLUDE,
    triggerExclude: KEY_TRIGGER_EXCLUDE,
    stack: KEY_STACK,
    watchDelay: KEY_WATCH_DELAY,
    tagDelay: KEY_TAG_DELAY,
    watchDelayPatch: KEY_WATCH_DELAY_PATCH,
    watchDelayMinor: KEY_WATCH_DELAY_MINOR,
    watchDelayMajor: KEY_WATCH_DELAY_MAJOR,
    watchDelayFrom: KEY_WATCH_DELAY_FROM,
    watchDelayStrategy: KEY_WATCH_DELAY_STRATEGY,
} = WUD_META_KEYS;

/**
 * WUD supported Docker Swarm labels.
 * Canonical prefix: getwud.app/
 * Supported prefixes: getwud.app/, wud., wud/, wud.getwud.io/
 */

export const SWARM_LABEL_PREFIX_CANONICAL = 'getwud.app/';
export const SWARM_LABEL_PREFIX_SHORT = 'wud.';

export const SWARM_LABEL_PREFIXES = [
    'getwud.app/',
    'wud.',
    'wud/',
    'wud.getwud.io/',
];

// Swarm specific labels
export const dockerStackNamespace = 'com.docker.stack.namespace';
export const dockerStackImage = 'com.docker.stack.image';

// Backward compatibility constants
const shortLabels = buildPrefixedMetaKeys(SWARM_LABEL_PREFIX_SHORT);
const canonicalLabels = buildPrefixedMetaKeys(SWARM_LABEL_PREFIX_CANONICAL);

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
    watchDelayStrategy: wudWatchDelayStrategy,
} = shortLabels;

export const {
    watch: wudWatchCanonical,
    tagInclude: wudTagIncludeCanonical,
    tagExclude: wudTagExcludeCanonical,
    tagTransform: wudTagTransformCanonical,
    watchDigest: wudWatchDigestCanonical,
    linkTemplate: wudLinkTemplateCanonical,
    linkChangelog: wudLinkChangelogCanonical,
    linkUpstream: wudLinkUpstreamCanonical,
    linkDoc: wudLinkDocCanonical,
    displayName: wudDisplayNameCanonical,
    displayIcon: wudDisplayIconCanonical,
    triggerInclude: wudTriggerIncludeCanonical,
    triggerExclude: wudTriggerExcludeCanonical,
    stack: wudStackCanonical,
    watchDelayPatch: wudWatchDelayPatchCanonical,
    watchDelayMinor: wudWatchDelayMinorCanonical,
    watchDelayMajor: wudWatchDelayMajorCanonical,
    watchDelayStrategy: wudWatchDelayStrategyCanonical,
} = canonicalLabels;

/**
 * Get a label value by checking all supported prefixes.
 */
export function getLabelValue(
    labels: Record<string, string> | undefined | null,
    baseKey: string,
): string | undefined {
    return getPrefixedMetaValue(
        labels,
        baseKey,
        SWARM_LABEL_PREFIXES,
        undefined,
        { stripKnownPrefix: true, fallbackDirect: true },
    );
}
