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
 * WUD supported Kubernetes annotations.
 * Canonical prefix: getwud.app/
 * Supported aliases: wud/, wud.getwud.io/
 */

export const ANNOTATION_PREFIX_CANONICAL = 'getwud.app/';
export const ANNOTATION_PREFIX_SHORT = 'wud/';
export const ANNOTATION_PREFIX_LEGACY = 'wud.getwud.io/';

export const ANNOTATION_PREFIXES = [
    ANNOTATION_PREFIX_CANONICAL,
    ANNOTATION_PREFIX_SHORT,
    ANNOTATION_PREFIX_LEGACY,
];

// Canonical constants for direct references
const canonicalAnnotations = buildPrefixedMetaKeys(ANNOTATION_PREFIX_CANONICAL);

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
} = canonicalAnnotations;

/**
 * Get an annotation value by checking prefixes in order (canonical -> short -> legacy),
 * supporting container-specific overrides (${prefix}${key}.${containerName}).
 */
export function getAnnotationValue(
    annotations: Record<string, string> | undefined | null,
    key: string,
    containerName?: string,
): string | undefined {
    return getPrefixedMetaValue(
        annotations,
        key,
        ANNOTATION_PREFIXES,
        containerName,
        { stripKnownPrefix: false, fallbackDirect: false },
    );
}
