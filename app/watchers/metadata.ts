import type { ContainerDelayLabels } from './Watcher';

/**
 * Canonical unprefixed WUD metadata key suffixes shared across all watchers
 * (Docker, Swarm, Kubernetes, Nomad).
 */
export const WUD_META_KEYS = {
    watch: 'watch',
    tagInclude: 'tag.include',
    tagExclude: 'tag.exclude',
    tagTransform: 'tag.transform',
    watchDigest: 'watch.digest',
    linkTemplate: 'link.template',
    linkChangelog: 'link.changelog',
    linkUpstream: 'link.upstream',
    linkDoc: 'link.doc',
    displayName: 'display.name',
    displayIcon: 'display.icon',
    triggerInclude: 'trigger.include',
    triggerExclude: 'trigger.exclude',
    stack: 'stack',
    watchDelay: 'watch.delay',
    tagDelay: 'tag.delay',
    watchDelayPatch: 'watch.delay.patch',
    watchDelayMinor: 'watch.delay.minor',
    watchDelayMajor: 'watch.delay.major',
    watchDelayFrom: 'watch.delay.from',
    watchDelayStrategy: 'watch.delay.strategy',
} as const;

export type WudMetaKeyName = keyof typeof WUD_META_KEYS;
export type WudMetaKeySuffix = (typeof WUD_META_KEYS)[WudMetaKeyName];

// Shared base key constants re-exported by watcher metadata modules
export const KEY_WATCH = WUD_META_KEYS.watch;
export const KEY_TAG_INCLUDE = WUD_META_KEYS.tagInclude;
export const KEY_TAG_EXCLUDE = WUD_META_KEYS.tagExclude;
export const KEY_TAG_TRANSFORM = WUD_META_KEYS.tagTransform;
export const KEY_WATCH_DIGEST = WUD_META_KEYS.watchDigest;
export const KEY_LINK_TEMPLATE = WUD_META_KEYS.linkTemplate;
export const KEY_LINK_CHANGELOG = WUD_META_KEYS.linkChangelog;
export const KEY_LINK_UPSTREAM = WUD_META_KEYS.linkUpstream;
export const KEY_LINK_DOC = WUD_META_KEYS.linkDoc;
export const KEY_DISPLAY_NAME = WUD_META_KEYS.displayName;
export const KEY_DISPLAY_ICON = WUD_META_KEYS.displayIcon;
export const KEY_TRIGGER_INCLUDE = WUD_META_KEYS.triggerInclude;
export const KEY_TRIGGER_EXCLUDE = WUD_META_KEYS.triggerExclude;
export const KEY_STACK = WUD_META_KEYS.stack;
export const KEY_WATCH_DELAY = WUD_META_KEYS.watchDelay;
export const KEY_TAG_DELAY = WUD_META_KEYS.tagDelay;
export const KEY_WATCH_DELAY_PATCH = WUD_META_KEYS.watchDelayPatch;
export const KEY_WATCH_DELAY_MINOR = WUD_META_KEYS.watchDelayMinor;
export const KEY_WATCH_DELAY_MAJOR = WUD_META_KEYS.watchDelayMajor;
export const KEY_WATCH_DELAY_FROM = WUD_META_KEYS.watchDelayFrom;
export const KEY_WATCH_DELAY_STRATEGY = WUD_META_KEYS.watchDelayStrategy;

export interface PrefixedMetaLookupOptions {
    /**
     * Strip any matching prefix from `key` before applying `prefixes`.
     * Defaults to `true`.
     */
    stripKnownPrefix?: boolean;
    /**
     * Fall back to direct lookup (`map[key]`) when no prefixed entry matches.
     * Defaults to `false`.
     */
    fallbackDirect?: boolean;
    /**
     * Additional exact key to check as a final fallback when `fallbackDirect` is enabled.
     */
    fallbackKey?: string;
}

/**
 * Resolve a metadata value from a key/value map by testing `prefixes` in
 * priority order, optionally checking per-item overrides (`${prefix}${key}.${itemSuffix}`)
 * before base keys (`${prefix}${key}`).
 */
export function getPrefixedMetaValue(
    map: Record<string, string> | undefined | null,
    key: string,
    prefixes: readonly string[],
    itemSuffix?: string,
    options: PrefixedMetaLookupOptions = {},
): string | undefined {
    if (!map) return undefined;

    const {
        stripKnownPrefix = true,
        fallbackDirect = false,
        fallbackKey,
    } = options;

    let rawKey = key;
    if (stripKnownPrefix) {
        for (const prefix of prefixes) {
            if (rawKey.startsWith(prefix)) {
                rawKey = rawKey.substring(prefix.length);
                break;
            }
        }
    }

    // 1. Check per-item override across all prefixes in priority order
    if (itemSuffix) {
        for (const prefix of prefixes) {
            const candidate = `${prefix}${rawKey}.${itemSuffix}`;
            if (map[candidate] !== undefined) {
                return map[candidate];
            }
        }
    }

    // 2. Check base key across all prefixes in priority order
    for (const prefix of prefixes) {
        const candidate = `${prefix}${rawKey}`;
        if (map[candidate] !== undefined) {
            return map[candidate];
        }
    }

    // 3. Optional fallback direct check
    if (fallbackDirect) {
        if (map[key] !== undefined) {
            return map[key];
        }
        if (fallbackKey && map[fallbackKey] !== undefined) {
            return map[fallbackKey];
        }
    }

    return undefined;
}

/**
 * Build a map of prefixed metadata key strings from a prefix and key suffix table.
 */
export function buildPrefixedMetaKeys<P extends string>(
    prefix: P,
): { [T in WudMetaKeyName]: `${P}${(typeof WUD_META_KEYS)[T]}` };
export function buildPrefixedMetaKeys<
    P extends string,
    K extends Record<string, string>,
>(prefix: P, keys: K): { [T in keyof K]: `${P}${K[T]}` };
export function buildPrefixedMetaKeys<
    P extends string,
    K extends Record<string, string>,
>(prefix: P, keys?: K): Record<string, string> {
    const source: Record<string, string> = keys ?? WUD_META_KEYS;
    const result: Record<string, string> = {};
    for (const [name, suffix] of Object.entries(source)) {
        result[name] = `${prefix}${suffix}`;
    }
    return result;
}

export type WudMetaLookup = (key: WudMetaKeySuffix) => string | undefined;

/**
 * Extract the 6 cool-down delay metadata fields using a watcher-specific lookup function.
 */
export function extractDelayLabels(
    lookup: WudMetaLookup,
): ContainerDelayLabels {
    return {
        delay:
            lookup(WUD_META_KEYS.watchDelay) || lookup(WUD_META_KEYS.tagDelay),
        delayPatch: lookup(WUD_META_KEYS.watchDelayPatch),
        delayMinor: lookup(WUD_META_KEYS.watchDelayMinor),
        delayMajor: lookup(WUD_META_KEYS.watchDelayMajor),
        delayFrom: lookup(WUD_META_KEYS.watchDelayFrom),
        delayStrategy: lookup(WUD_META_KEYS.watchDelayStrategy),
    };
}

export interface CommonWudMetadata {
    includeTags?: string;
    excludeTags?: string;
    transformTags?: string;
    linkTemplate?: string;
    changelogUrl?: string;
    upstreamUrl?: string;
    documentationUrl?: string;
    displayName?: string;
    displayIcon?: string;
    triggerInclude?: string;
    triggerExclude?: string;
    stack?: string;
    delayLabels: ContainerDelayLabels;
}

/**
 * Extract the common WUD container metadata fields using a watcher-specific lookup function.
 */
export function extractCommonWudMetadata(
    lookup: WudMetaLookup,
): CommonWudMetadata {
    return {
        includeTags: lookup(WUD_META_KEYS.tagInclude),
        excludeTags: lookup(WUD_META_KEYS.tagExclude),
        transformTags: lookup(WUD_META_KEYS.tagTransform),
        linkTemplate: lookup(WUD_META_KEYS.linkTemplate),
        changelogUrl: lookup(WUD_META_KEYS.linkChangelog),
        upstreamUrl: lookup(WUD_META_KEYS.linkUpstream),
        documentationUrl: lookup(WUD_META_KEYS.linkDoc),
        displayName: lookup(WUD_META_KEYS.displayName),
        displayIcon: lookup(WUD_META_KEYS.displayIcon),
        triggerInclude: lookup(WUD_META_KEYS.triggerInclude),
        triggerExclude: lookup(WUD_META_KEYS.triggerExclude),
        stack: lookup(WUD_META_KEYS.stack),
        delayLabels: extractDelayLabels(lookup),
    };
}
