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
 * WUD supported Nomad metadata keys.
 * Canonical prefix: getwud.app/
 * Supported prefixes: getwud.app/, getwud.app., wud., wud/, wud.getwud.io/
 */

export const NOMAD_META_PREFIX_CANONICAL = 'getwud.app/';
export const NOMAD_META_PREFIX_SHORT = 'wud.';

export const NOMAD_META_PREFIXES = [
    'getwud.app/',
    'getwud.app.',
    'wud.',
    'wud/',
    'wud.getwud.io/',
];

// Backward compatibility constants
const shortMeta = buildPrefixedMetaKeys(NOMAD_META_PREFIX_SHORT);
const canonicalMeta = buildPrefixedMetaKeys(NOMAD_META_PREFIX_CANONICAL);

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
} = shortMeta;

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
    watchDelay: wudWatchDelayCanonical,
    tagDelay: wudTagDelayCanonical,
    watchDelayPatch: wudWatchDelayPatchCanonical,
    watchDelayMinor: wudWatchDelayMinorCanonical,
    watchDelayMajor: wudWatchDelayMajorCanonical,
    watchDelayFrom: wudWatchDelayFromCanonical,
    watchDelayStrategy: wudWatchDelayStrategyCanonical,
} = canonicalMeta;

/**
 * Get a metadata value checking per-task override and all supported prefixes.
 */
export function getMetaValue(
    meta: Record<string, string> | undefined | null,
    baseKey: string,
    canonicalKeyOrTaskName?: string,
    taskName?: string,
): string | undefined {
    // Normalize actual taskName if 3-argument or 4-argument call
    const actualTaskName =
        taskName ??
        (canonicalKeyOrTaskName &&
        !canonicalKeyOrTaskName.includes('/') &&
        !canonicalKeyOrTaskName.includes('.')
            ? canonicalKeyOrTaskName
            : undefined);

    return getPrefixedMetaValue(
        meta,
        baseKey,
        NOMAD_META_PREFIXES,
        actualTaskName,
        {
            stripKnownPrefix: true,
            fallbackDirect: true,
            fallbackKey: canonicalKeyOrTaskName,
        },
    );
}
