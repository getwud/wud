import joi from 'joi';
import semver from 'semver';
import logger from '../log';
import * as tag from '../tag';
import { isImageVersion } from './versionSource';

const log = logger.child({ component: 'model-container' });

const httpUriSchema = joi.string().uri({ scheme: ['http', 'https'] });

/**
 * Validate whether a string is a valid HTTP(S) URI.
 *
 * @param uri string | undefined | null
 * @returns boolean
 */
export function isValidUri(uri: string | undefined | null): boolean {
    if (!uri || typeof uri !== 'string') {
        return false;
    }
    const trimmed = uri.trim();
    if (trimmed === '') {
        return false;
    }
    for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            return false;
        }
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
    }
    if (!parsed.hostname || parsed.username !== '' || parsed.password !== '') {
        return false;
    }
    return !httpUriSchema.validate(trimmed).error;
}

/**
 * Sanitize and validate an untrusted HTTP(S) URL (such as one extracted from
 * OCI or legacy image labels).
 *
 * - Rejects non-strings, empty/whitespace-only strings, and ASCII control chars.
 * - Strictly allows only `http:` and `https:` protocols.
 * - Requires a non-empty hostname and rejects embedded credentials.
 * - Optionally strips a trailing `.git` (or `.git/`) suffix from repository paths.
 * - Validates the normalized URL with Joi's HTTP(S) URI schema.
 */
export function sanitizeHttpUrl(
    raw: unknown,
    options?: { stripGitSuffix?: boolean },
): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
        return undefined;
    }
    for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            return undefined;
        }
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return undefined;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return undefined;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
        return undefined;
    }
    if (options?.stripGitSuffix && /[^/]\.git\/?$/i.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(/\.git\/?$/i, '');
    }
    if (httpUriSchema.validate(parsed.href).error) {
        return undefined;
    }
    return parsed.href;
}
const {
    parse: parseSemver,
    diff: diffSemver,
    transform: transformTag,
    extractSemverComponents,
} = tag;

export interface ContainerImage {
    id: string;
    registry: {
        name: string;
        url: string;
    };
    name: string;
    tag: {
        value: string;
        semver: boolean;
    };
    digest: {
        watch: boolean;
        value?: string;
        repo?: string;
    };
    architecture: string;
    os: string;
    variant?: string;
    created?: string;
    version?: string;
    revision?: string;
    /**
     * Upstream (base) image to look up in the registry instead of the
     * container's own image. Set for locally built images that declare their
     * base image via the `wud.image.name` label or, with the
     * `wud.image.upstream.oci=true` opt-in, the OCI
     * `org.opencontainers.image.base.name` annotation.
     */
    upstream?: ContainerImageUpstream;
}

export interface ContainerImageUpstream {
    /** Raw reference as declared on the container. */
    ref: string;
    /** Where the reference comes from. */
    source: 'label' | 'oci';
    /** Normalized repository name used for registry lookups. */
    name: string;
    registry: {
        name: string;
        url: string;
    };
    /** Tag used as the comparison baseline for registry lookups. */
    tag: string;
}

export const CONTAINER_DELAY_FROM = ['created', 'detected'] as const;
export type ContainerDelayFrom = (typeof CONTAINER_DELAY_FROM)[number];

/**
 * Normalize a cool-down start point (label or watcher setting).
 * @returns the lowercased value, or undefined when empty or not a known value.
 */
export function parseDelayFrom(
    value: string | undefined,
): ContainerDelayFrom | undefined {
    const normalized = value?.trim().toLowerCase();
    return CONTAINER_DELAY_FROM.find((known) => known === normalized);
}

export const CONTAINER_DELAY_STRATEGIES = ['latest', 'matured'] as const;
export type ContainerDelayStrategy =
    (typeof CONTAINER_DELAY_STRATEGIES)[number];

/**
 * Normalize a cool-down strategy (label or watcher setting).
 * @returns the lowercased value, or undefined when empty or not a known value.
 */
export function parseDelayStrategy(
    value: string | undefined,
): ContainerDelayStrategy | undefined {
    const normalized = value?.trim().toLowerCase();
    return CONTAINER_DELAY_STRATEGIES.find((known) => known === normalized);
}

export interface ContainerResult {
    tag?: string;
    digest?: string;
    indexDigest?: string;
    created?: string;
    /** When the watcher first saw this exact result (tag + digest). */
    detectedAt?: string;
    version?: string;
    revision?: string;
    link?: string;
    changelogUrl?: string;
    preloaded?: boolean;
    candidates?: {
        major?: string;
        minor?: string;
        patch?: string;
    };
    hook?: {
        phase: string;
        parentTrigger: string;
    };
}

export interface ContainerUpdateKind {
    kind: 'tag' | 'digest' | 'unknown';
    localValue?: string;
    remoteValue?: string;
    semverDiff?:
        | 'major'
        | 'minor'
        | 'patch'
        | 'prerelease'
        | 'rebuild'
        | 'same'
        | 'unknown';
}

export interface Container {
    id: string;
    name: string;
    displayName: string;
    displayIcon: string;
    status: string;
    watcher: string;
    isOfficial?: boolean;
    documentationUrl?: string;
    changelogUrl?: string;
    upstreamUrl?: string;
    stack?: string;
    delay?: string;
    delayPatch?: string;
    delayMinor?: string;
    delayMajor?: string;
    /** Start of the cool-down: image creation date (default) or first detection. */
    delayFrom?: ContainerDelayFrom;
    /** Cool-down strategy: newest tag only ('latest', default) or newest matured tag ('matured'). */
    delayStrategy?: ContainerDelayStrategy;
    isCoolingDown?: boolean;
    coolingDownUntil?: number;
    overrideCooldown?: boolean;
    includeTags?: string;
    excludeTags?: string;
    transformTags?: string;
    linkTemplate?: string;
    link?: string;
    triggerInclude?: string;
    triggerExclude?: string;
    image: ContainerImage;
    result?: ContainerResult;
    error?: {
        message: string;
    };
    updateAvailable: boolean;
    updateKind: ContainerUpdateKind;
    labels?: Record<string, string>;
    resultChanged?: (otherContainer: Container | undefined) => boolean;
    snoozedVersion?: string;
    snoozedUntil?: number;
    isSnoozed?: boolean;
    updateEvent?: string;
    checkedAt?: string;
    updatedAt?: string;
    persistedUpdateAvailable?: boolean;
}

/**
 * Parse human duration string into milliseconds.
 * Supports units: s (seconds), m (minutes), h (hours), d (days), w (weeks), or raw ms.
 *
 * @param duration string | number | undefined
 * @returns number | undefined
 */
export function parseDurationMs(
    duration: string | number | undefined,
): number | undefined {
    if (duration === undefined || duration === null) {
        return undefined;
    }
    if (typeof duration === 'number') {
        return !isNaN(duration) && duration >= 0 ? duration : undefined;
    }
    const trimmed = String(duration).trim();
    if (trimmed === '') {
        return undefined;
    }
    if (/^\d+$/.test(trimmed)) {
        const parsed = parseInt(trimmed, 10);
        return !isNaN(parsed) && parsed >= 0 ? parsed : undefined;
    }
    const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z]+)$/);
    if (!match) {
        return undefined;
    }
    const value = parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    switch (unit) {
        case 's':
        case 'sec':
        case 'second':
        case 'seconds':
            return Math.round(value * 1000);
        case 'm':
        case 'min':
        case 'minute':
        case 'minutes':
            return Math.round(value * 60 * 1000);
        case 'h':
        case 'hr':
        case 'hour':
        case 'hours':
            return Math.round(value * 60 * 60 * 1000);
        case 'd':
        case 'day':
        case 'days':
            return Math.round(value * 24 * 60 * 60 * 1000);
        case 'w':
        case 'week':
        case 'weeks':
            return Math.round(value * 7 * 24 * 60 * 60 * 1000);
        case 'ms':
        case 'millis':
        case 'millisecond':
        case 'milliseconds':
            return Math.round(value);
        default:
            return undefined;
    }
}

// Container data schema
const schema = joi.object({
    id: joi.string().min(1).required(),
    name: joi.string().min(1).required(),
    displayName: joi.string().default(joi.ref('name')),
    displayIcon: joi.string().default('mdi:docker'),
    status: joi.string().default('unknown'),
    watcher: joi.string().min(1).required(),
    isOfficial: joi.boolean().default(false),
    documentationUrl: httpUriSchema.optional().allow(''),
    changelogUrl: httpUriSchema.optional().allow(''),
    upstreamUrl: httpUriSchema.optional().allow(''),
    stack: joi.string().allow('').optional(),
    delay: joi.string().allow('', null).optional(),
    delayPatch: joi.string().allow('', null).optional(),
    delayMinor: joi.string().allow('', null).optional(),
    delayMajor: joi.string().allow('', null).optional(),
    delayFrom: joi
        .string()
        .lowercase()
        .valid(...CONTAINER_DELAY_FROM)
        .allow(null)
        .optional(),
    delayStrategy: joi
        .string()
        .lowercase()
        .valid(...CONTAINER_DELAY_STRATEGIES)
        .allow(null)
        .optional(),
    isCoolingDown: joi.boolean().default(false),
    coolingDownUntil: joi.number().optional(),
    overrideCooldown: joi.boolean().optional(),
    includeTags: joi.string(),
    excludeTags: joi.string(),
    transformTags: joi.string(),
    linkTemplate: joi.string(),
    link: httpUriSchema.optional().allow(''),
    triggerInclude: joi.string(),
    triggerExclude: joi.string(),
    snoozedVersion: joi.string().allow('', null).optional(),
    snoozedUntil: joi.number().integer().allow(null).optional(),
    isSnoozed: joi.boolean().optional(),
    image: joi
        .object({
            id: joi.string().min(1).required(),
            registry: joi
                .object({
                    name: joi.string().min(1).required(),
                    url: joi.string().min(1).required(),
                })
                .required(),
            name: joi.string().min(1).required(),
            tag: joi
                .object({
                    value: joi.string().min(1).required(),
                    semver: joi.boolean().default(false),
                })
                .required(),
            digest: joi
                .object({
                    watch: joi.boolean().default(false),
                    value: joi.string(),
                    repo: joi.string(),
                })
                .required(),
            architecture: joi.string().min(1).required(),
            os: joi.string().min(1).required(),
            variant: joi.string(),
            created: joi.string().isoDate(),
            version: joi.string().optional().allow(null, ''),
            revision: joi.string().max(128).optional().allow(null, ''),
            upstream: joi
                .object({
                    ref: joi.string().min(1).required(),
                    source: joi.string().valid('label', 'oci').required(),
                    name: joi.string().min(1).required(),
                    registry: joi
                        .object({
                            name: joi.string().min(1).required(),
                            url: joi.string().allow('').required(),
                        })
                        .required(),
                    tag: joi.string().min(1).required(),
                })
                .optional(),
        })
        .required(),
    result: joi.object({
        tag: joi.string().min(1),
        digest: joi.string(),
        indexDigest: joi.string(),
        created: joi.string().isoDate(),
        detectedAt: joi.string().isoDate(),
        version: joi.string(),
        revision: joi.string().max(128).optional().allow(null, ''),
        link: httpUriSchema.optional().allow(''),
        changelogUrl: httpUriSchema.optional().allow(''),
        preloaded: joi.boolean().optional(),
        candidates: joi
            .object({
                major: joi.string(),
                minor: joi.string(),
                patch: joi.string(),
            })
            .optional(),
        hook: joi.object({
            phase: joi.string().valid('pre', 'post', 'failure', 'rollback'),
            parentTrigger: joi.string(),
        }),
    }),
    error: joi.object({
        message: joi.string().min(1).required(),
    }),
    updateAvailable: joi.boolean().default(false),
    updateKind: joi
        .object({
            kind: joi.string().allow('tag', 'digest', 'unknown').required(),
            localValue: joi.string(),
            remoteValue: joi.string(),
            semverDiff: joi
                .string()
                .allow(
                    'major',
                    'minor',
                    'patch',
                    'prerelease',
                    'rebuild',
                    'same',
                    'unknown',
                ),
        })
        .default({ kind: 'unknown' }),
    resultChanged: joi.function(),
    labels: joi.object(),
    updateEvent: joi.string().optional(),
    checkedAt: joi.string().allow(null, '').optional(),
    updatedAt: joi.string().allow(null, '').optional(),
    persistedUpdateAvailable: joi.boolean().optional(),
});

const CHANGELOG_LABEL_KEYS = [
    'wud.link.changelog',
    'getwud.app/link.changelog',
    'wud/link.changelog',
    'wud.getwud.io/link.changelog',
];
const UPSTREAM_LABEL_KEYS = [
    'wud.link.upstream',
    'getwud.app/link.upstream',
    'wud/link.upstream',
    'wud.getwud.io/link.upstream',
];
const DOC_LABEL_KEYS = [
    'wud.link.doc',
    'getwud.app/link.doc',
    'wud/link.doc',
    'wud.getwud.io/link.doc',
];
const TEMPLATE_LABEL_KEYS = [
    'wud.link.template',
    'getwud.app/link.template',
    'wud/link.template',
    'wud.getwud.io/link.template',
];

export const OCI_SOURCE_LABEL = 'org.opencontainers.image.source';
export const LEGACY_VCS_URL_LABEL = 'org.label-schema.vcs-url';
export const OCI_DOCUMENTATION_LABEL = 'org.opencontainers.image.documentation';
export const OCI_URL_LABEL = 'org.opencontainers.image.url';
export const OCI_REVISION_LABEL = 'org.opencontainers.image.revision';
export const OCI_UPSTREAM_LABEL_KEYS = [OCI_SOURCE_LABEL, LEGACY_VCS_URL_LABEL];

export interface ForgeInfo {
    provider: 'github' | 'gitlab' | 'codeberg';
    repoUrl: string;
    releasesUrl: string;
    compareUrlTemplate: (fromRev: string, toRev: string) => string;
}

const MAX_OCI_REVISION_LENGTH = 128;
const FORGE_SEGMENT_REGEX = /^[a-zA-Z0-9._-]+$/;

/**
 * Sanitize an untrusted OCI revision value (e.g. `org.opencontainers.image.revision`).
 * Rejects non-strings, empty values, ASCII control characters, and values > 128 chars.
 */
export function sanitizeOciRevision(raw: unknown): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.length > MAX_OCI_REVISION_LENGTH) {
        return undefined;
    }
    for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            return undefined;
        }
    }
    return trimmed;
}

/**
 * Derive forge metadata from a clean repository root URL on GitHub, GitLab (including subgroups), or Codeberg.
 * Returns undefined for non-forge URLs or non-root paths (e.g. /releases, /blob, /tree, query params, fragments).
 */
export function deriveForgeInfo(rawUrl: unknown): ForgeInfo | undefined {
    const sanitized = sanitizeHttpUrl(rawUrl, { stripGitSuffix: true });
    if (!sanitized) {
        return undefined;
    }
    let parsed: URL;
    try {
        parsed = new URL(sanitized);
    } catch {
        return undefined;
    }
    if (parsed.search !== '' || parsed.hash !== '' || parsed.port !== '') {
        return undefined;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
    if (segments.length < 2) {
        return undefined;
    }
    if (
        segments.some(
            (segment) =>
                segment === '.' ||
                segment === '..' ||
                !FORGE_SEGMENT_REGEX.test(segment),
        )
    ) {
        return undefined;
    }

    if (host === 'github.com') {
        if (segments.length !== 2) {
            return undefined;
        }
        const [owner, repo] = segments;
        const repoUrl = `https://github.com/${owner}/${repo}`;
        return {
            provider: 'github',
            repoUrl,
            releasesUrl: `${repoUrl}/releases`,
            compareUrlTemplate: (fromRev: string, toRev: string) =>
                `${repoUrl}/compare/${encodeURIComponent(fromRev)}...${encodeURIComponent(toRev)}`,
        };
    }

    if (host === 'gitlab.com') {
        if (segments.includes('-')) {
            return undefined;
        }
        const repoPath = segments.join('/');
        const repoUrl = `https://gitlab.com/${repoPath}`;
        return {
            provider: 'gitlab',
            repoUrl,
            releasesUrl: `${repoUrl}/-/releases`,
            compareUrlTemplate: (fromRev: string, toRev: string) =>
                `${repoUrl}/-/compare/${encodeURIComponent(fromRev)}...${encodeURIComponent(toRev)}`,
        };
    }

    if (host === 'codeberg.org') {
        if (segments.length !== 2) {
            return undefined;
        }
        const [owner, repo] = segments;
        const repoUrl = `https://codeberg.org/${owner}/${repo}`;
        return {
            provider: 'codeberg',
            repoUrl,
            releasesUrl: `${repoUrl}/releases`,
            compareUrlTemplate: (fromRev: string, toRev: string) =>
                `${repoUrl}/compare/${encodeURIComponent(fromRev)}...${encodeURIComponent(toRev)}`,
        };
    }

    return undefined;
}

function getFirstLabel(
    labels: Record<string, string> | undefined,
    keys: string[],
): string | undefined {
    if (!labels) return undefined;
    for (const key of keys) {
        const val = labels[key];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
            return String(val).trim();
        }
    }
    return undefined;
}

function getFirstValidOciUrl(
    labels: Record<string, string> | undefined,
    keys: string[],
    containerName: string,
    options?: { stripGitSuffix?: boolean },
): string | undefined {
    if (!labels) {
        return undefined;
    }
    for (const key of keys) {
        const raw = labels[key];
        if (raw === undefined || raw === null) {
            continue;
        }
        const rawStr = typeof raw === 'string' ? raw : String(raw);
        if (rawStr.trim() === '') {
            continue;
        }
        const sanitized = sanitizeHttpUrl(raw, options);
        if (sanitized) {
            return sanitized;
        }
        log.debug(
            `Ignoring invalid OCI label "${key}" ("${rawStr}") for container ${containerName}`,
        );
    }
    return undefined;
}

function areUrlsEquivalent(a: string, b: string): boolean {
    try {
        const urlA = new URL(a);
        const urlB = new URL(b);
        urlA.pathname = urlA.pathname.replace(/\/+$/, '');
        urlB.pathname = urlB.pathname.replace(/\/+$/, '');
        return urlA.href === urlB.href;
    } catch {
        return a === b;
    }
}

/**
 * Check whether an image is an official Docker Hub image.
 *
 * An image is considered official if:
 * 1. The registry is Docker Hub (registry.name === 'hub' or docker.io).
 * 2. The image name does not include a slash (e.g. postgres, redis, nginx),
 *    OR starts explicitly with library/ (e.g. library/postgres).
 * 3. It does not contain a private registry domain/port.
 *
 * @param image ContainerImage
 * @returns boolean
 */
export function isDockerOfficialImage(image: ContainerImage): boolean {
    if (!image || !image.name) {
        return false;
    }
    // A locally built image tracking an upstream image is never the official
    // image itself, even when its single-segment name looks like a `library/*`
    // Docker Hub repository (e.g. `caddy-porkbun`).
    if (image.upstream) {
        return false;
    }
    const registryName = image.registry?.name?.toLowerCase();
    const registryUrl = image.registry?.url?.toLowerCase() || '';
    const isHub = registryName === 'hub' || registryUrl.includes('docker.io');
    if (!isHub) {
        return false;
    }
    const cleanName = image.name.trim().toLowerCase();
    if (cleanName.startsWith('library/')) {
        const repo = cleanName.slice('library/'.length);
        return repo.length > 0 && !repo.includes('/');
    }
    return cleanName.length > 0 && !cleanName.includes('/');
}

const TOKEN_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/;
const METHOD_CALL_REGEX =
    /^([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\.(padStart|padEnd)\(\s*(\d{1,2})(?:\s*,\s*(?:'([^'\\]{0,10})'|"([^"\\]{0,10})"))?\s*\)$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const ALLOWED_ROOTS = new Set([
    'major',
    'minor',
    'patch',
    'prerelease',
    'version',
    'original',
    'raw',
    'tag',
    'transformed',
    'image',
    'container',
    'result',
]);

/**
 * Safely interpolate a template string using a restricted context object,
 * preventing arbitrary code execution and prototype pollution.
 *
 * @param template string
 * @param context Record<string, unknown>
 * @returns string
 */
export function safeInterpolate(
    template: string,
    context: Record<string, unknown>,
): string {
    if (!template.includes('${')) {
        return template;
    }

    const openMatches = template.match(/\$\{/g);
    const openCount = openMatches ? openMatches.length : 0;
    let replacedCount = 0;

    const result = template.replace(/\$\{([^}]*)\}/g, (_match, expr) => {
        replacedCount++;

        let path: string;
        let method: 'padStart' | 'padEnd' | undefined;
        let padLen = 0;
        let padChar: string | undefined;

        if (TOKEN_REGEX.test(expr)) {
            path = expr;
        } else {
            const methodMatch = expr.match(METHOD_CALL_REGEX);
            if (methodMatch) {
                path = methodMatch[1];
                method = methodMatch[2] as 'padStart' | 'padEnd';
                padLen = parseInt(methodMatch[3], 10);
                if (methodMatch[4] !== undefined) {
                    padChar = methodMatch[4];
                } else if (methodMatch[5] !== undefined) {
                    padChar = methodMatch[5];
                }
            } else {
                throw new Error(
                    `Syntax violation: invalid expression '\${${expr}}'`,
                );
            }
        }

        const segments = path.split('.');
        for (const segment of segments) {
            if (FORBIDDEN_KEYS.has(segment)) {
                throw new Error(`Forbidden property access: '${segment}'`);
            }
        }

        const rootVar = segments[0];
        if (!ALLOWED_ROOTS.has(rootVar)) {
            throw new Error(`Unauthorized root variable: '${rootVar}'`);
        }

        let current: unknown = context[rootVar];
        for (let i = 1; i < segments.length; i++) {
            if (
                current === null ||
                current === undefined ||
                typeof current !== 'object'
            ) {
                current = undefined;
                break;
            }
            current = (current as Record<string, unknown>)[segments[i]];
        }

        let currentStr: string;
        if (
            typeof current === 'string' ||
            (typeof current === 'number' && !Number.isNaN(current)) ||
            typeof current === 'boolean'
        ) {
            currentStr = String(current);
        } else {
            return '';
        }

        if (method === 'padStart') {
            return padChar !== undefined
                ? currentStr.padStart(padLen, padChar)
                : currentStr.padStart(padLen);
        }
        if (method === 'padEnd') {
            return padChar !== undefined
                ? currentStr.padEnd(padLen, padChar)
                : currentStr.padEnd(padLen);
        }

        return currentStr;
    });

    if (replacedCount !== openCount) {
        throw new Error(
            'Syntax violation: unclosed or malformed template expression',
        );
    }

    return result;
}

/**
 * Render a link template string with container variables.
 *
 * @param template string | undefined
 * @param containerParam Container
 * @param originalTagValue string
 * @returns string | undefined
 */
export function renderLinkTemplate(
    template: string | undefined,
    containerParam: Container,
    originalTagValue?: string,
): string | undefined {
    if (!template || typeof template !== 'string') {
        return undefined;
    }
    const trimmed = template.trim();
    if (!trimmed.includes('${')) {
        return trimmed;
    }

    const currentTag =
        originalTagValue !== undefined
            ? originalTagValue
            : containerParam.image?.tag?.value || '';

    const raw = currentTag;
    const original = currentTag;
    const transformed =
        containerParam.transformTags && currentTag
            ? transformTag(
                  containerParam.transformTags,
                  currentTag,
                  containerParam,
              )
            : currentTag;
    let major = '';
    let minor = '';
    let patch = '';
    let prerelease = '';
    let version = '';

    if (containerParam.image?.tag?.semver && transformed) {
        const semverComponents = extractSemverComponents(transformed);
        if (semverComponents) {
            major = semverComponents.major;
            minor = semverComponents.minor;
            patch = semverComponents.patch;
            prerelease = semverComponents.prerelease;
            version = semverComponents.version;
        }
    }
    // Export result for dynamic template interpolation (${result.tag}, etc.)
    // Plain data properties copied to avoid triggering the result.link getter
    const resultTag =
        currentTag ||
        containerParam.result?.tag ||
        containerParam.image?.tag?.value ||
        '';
    const result: Record<string, unknown> = { tag: resultTag };
    if (containerParam.result) {
        if (containerParam.result.digest !== undefined) {
            result.digest = containerParam.result.digest;
        }
        if (containerParam.result.created !== undefined) {
            result.created = containerParam.result.created;
        }
        if (containerParam.result.version !== undefined) {
            result.version = containerParam.result.version;
        }
        if (containerParam.result.revision !== undefined) {
            result.revision = containerParam.result.revision;
        }
        if (containerParam.result.changelogUrl !== undefined) {
            result.changelogUrl = containerParam.result.changelogUrl;
        }
    }

    const container = new Proxy(containerParam, {
        get(target, prop, receiver) {
            if (prop === 'result') {
                return result;
            }
            return Reflect.get(target, prop, receiver);
        },
    });

    const context: Record<string, unknown> = {
        major,
        minor,
        patch,
        prerelease,
        version,
        original,
        raw,
        tag: currentTag,
        transformed,
        image: containerParam.image,
        container,
        result,
    };

    try {
        return safeInterpolate(trimmed, context);
    } catch {
        return trimmed;
    }
}

/**
 * Resolve container rich metadata adhering to precedence:
 * 1) Explicit local container labels / annotations
 * 2) Standalone defaults (official Docker Hub images)
 * 3) Backward-compatibility link fallback
 */
export function resolveContainerMetadata(container: Container): Container {
    if (!container) {
        return container;
    }
    const labels = container.labels || {};
    const image = container.image;

    // 1. isOfficial resolution
    let isOfficial = false;
    if (container.isOfficial) {
        isOfficial = true;
    } else if (image) {
        isOfficial = isDockerOfficialImage(image);
    }
    container.isOfficial = isOfficial;

    // Preserve templated URLs on container labels so re-validations retain raw templates
    if (
        container.changelogUrl &&
        container.changelogUrl.includes('${') &&
        !getFirstLabel(labels, CHANGELOG_LABEL_KEYS)
    ) {
        labels['wud.link.changelog'] = container.changelogUrl;
        container.labels = labels;
    }
    if (
        container.upstreamUrl &&
        container.upstreamUrl.includes('${') &&
        !getFirstLabel(labels, UPSTREAM_LABEL_KEYS)
    ) {
        labels['wud.link.upstream'] = container.upstreamUrl;
        container.labels = labels;
    }
    if (
        container.documentationUrl &&
        container.documentationUrl.includes('${') &&
        !getFirstLabel(labels, DOC_LABEL_KEYS) &&
        !container.linkTemplate
    ) {
        labels['wud.link.doc'] = container.documentationUrl;
        container.labels = labels;
    }

    // 2. upstreamUrl resolution (resolved before changelogUrl to enable deterministic forge releases fallback)
    const containerIdentifier = container.name || container.id;
    const explicitUpstream =
        getFirstLabel(labels, UPSTREAM_LABEL_KEYS) ||
        (typeof container.upstreamUrl === 'string' &&
        container.upstreamUrl.trim() !== ''
            ? container.upstreamUrl.trim()
            : undefined);
    let resolvedUpstream: string | undefined;
    if (explicitUpstream) {
        resolvedUpstream = renderLinkTemplate(explicitUpstream, container);
        if (resolvedUpstream && !isValidUri(resolvedUpstream)) {
            log.warn(
                `Invalid upstream URL "${resolvedUpstream}" for container ${containerIdentifier}, ignoring`,
            );
            resolvedUpstream = undefined;
        }
    } else {
        resolvedUpstream = getFirstValidOciUrl(
            labels,
            OCI_UPSTREAM_LABEL_KEYS,
            containerIdentifier,
            { stripGitSuffix: true },
        );
        if (!resolvedUpstream) {
            const ociUrlCandidate = getFirstValidOciUrl(
                labels,
                [OCI_URL_LABEL],
                containerIdentifier,
                { stripGitSuffix: true },
            );
            if (ociUrlCandidate && deriveForgeInfo(ociUrlCandidate)) {
                resolvedUpstream = ociUrlCandidate;
            }
        }
    }
    container.upstreamUrl = resolvedUpstream || undefined;

    // 3. changelogUrl resolution
    const rawChangelog =
        getFirstLabel(labels, CHANGELOG_LABEL_KEYS) || container.changelogUrl;
    let resolvedChangelog = renderLinkTemplate(rawChangelog, container);
    if (resolvedChangelog && !isValidUri(resolvedChangelog)) {
        log.warn(
            `Invalid changelog URL "${resolvedChangelog}" for container ${containerIdentifier}, ignoring`,
        );
        resolvedChangelog = undefined;
    }
    if (!resolvedChangelog && !rawChangelog && container.upstreamUrl) {
        const forgeInfo = deriveForgeInfo(container.upstreamUrl);
        if (forgeInfo && isValidUri(forgeInfo.releasesUrl)) {
            resolvedChangelog = forgeInfo.releasesUrl;
        }
    }
    container.changelogUrl = resolvedChangelog || undefined;

    if (container.result) {
        if (container.result.tag && rawChangelog) {
            let candidateChangelog = renderLinkTemplate(
                rawChangelog,
                container,
                container.result.tag,
            );
            if (candidateChangelog && !isValidUri(candidateChangelog)) {
                candidateChangelog = undefined;
            }
            if (candidateChangelog) {
                container.result.changelogUrl = candidateChangelog;
            }
        }
        if (
            container.result.changelogUrl &&
            !isValidUri(container.result.changelogUrl)
        ) {
            container.result.changelogUrl = undefined;
        }
        const resultLinkDescriptor = Object.getOwnPropertyDescriptor(
            container.result,
            'link',
        );
        if (
            (!resultLinkDescriptor ||
                resultLinkDescriptor.writable ||
                resultLinkDescriptor.set) &&
            container.result.link &&
            !isValidUri(container.result.link)
        ) {
            container.result.link = undefined;
        }
    }

    // 4. documentationUrl resolution
    const explicitDoc =
        getFirstLabel(labels, DOC_LABEL_KEYS) ||
        getFirstLabel(labels, TEMPLATE_LABEL_KEYS) ||
        (typeof container.linkTemplate === 'string' &&
        container.linkTemplate.trim() !== ''
            ? container.linkTemplate.trim()
            : undefined) ||
        (typeof container.documentationUrl === 'string' &&
        container.documentationUrl.trim() !== ''
            ? container.documentationUrl.trim()
            : undefined);
    let resolvedDoc: string | undefined;
    if (explicitDoc) {
        resolvedDoc = renderLinkTemplate(explicitDoc, container);
        if (resolvedDoc && !isValidUri(resolvedDoc)) {
            log.warn(
                `Invalid documentation URL "${resolvedDoc}" for container ${containerIdentifier}, ignoring`,
            );
            resolvedDoc = undefined;
        }
    } else {
        resolvedDoc = getFirstValidOciUrl(
            labels,
            [OCI_DOCUMENTATION_LABEL],
            containerIdentifier,
        );
        if (!resolvedDoc) {
            const ociUrl = getFirstValidOciUrl(
                labels,
                [OCI_URL_LABEL],
                containerIdentifier,
            );
            if (
                ociUrl &&
                (!resolvedUpstream ||
                    !areUrlsEquivalent(ociUrl, resolvedUpstream))
            ) {
                resolvedDoc = ociUrl;
            }
        }
        if (!resolvedDoc && container.isOfficial && image?.name) {
            const repoName = image.name.trim().replace(/^library\//, '');
            if (repoName) {
                const hubDoc = `https://hub.docker.com/_/${repoName}`;
                if (isValidUri(hubDoc)) {
                    resolvedDoc = hubDoc;
                } else {
                    log.warn(
                        `Invalid documentation URL "${hubDoc}" for container ${containerIdentifier}, ignoring`,
                    );
                }
            }
        }
    }
    container.documentationUrl = resolvedDoc || undefined;

    // 5. Historical link fallback: documentationUrl || upstreamUrl || link
    const descriptor = Object.getOwnPropertyDescriptor(container, 'link');
    if (!descriptor || descriptor.writable || descriptor.set) {
        if (!container.linkTemplate) {
            const validExistingLink =
                typeof container.link === 'string' && isValidUri(container.link)
                    ? container.link.trim()
                    : undefined;
            container.link =
                container.documentationUrl ||
                container.upstreamUrl ||
                validExistingLink;
        } else if (container.link && !isValidUri(container.link)) {
            container.link = undefined;
        }
    }

    return container;
}

/**
 * Render Link template.
 * @param container
 * @returns {undefined|*}
 */
function getLink(container: Container, originalTagValue: string) {
    if (!container || !container.linkTemplate) {
        return undefined;
    }
    const rendered = renderLinkTemplate(
        container.linkTemplate,
        container,
        originalTagValue,
    );
    return rendered && isValidUri(rendered) ? rendered : undefined;
}

/**
 * Computed isSnoozed property.
 * @param container
 */
function addIsSnoozedProperty(container: Container) {
    Object.defineProperty(container, 'isSnoozed', {
        enumerable: true,
        get(this: Container) {
            if (!this.snoozedVersion || !this.result) {
                return false;
            }
            const candidateMatches =
                this.snoozedVersion === this.result.tag ||
                this.snoozedVersion === this.result.digest;
            const timeValid =
                !this.snoozedUntil || Date.now() < this.snoozedUntil;
            return Boolean(candidateMatches && timeValid);
        },
    });
}

/**
 * Tag the registry result is compared against: the upstream tag when the
 * container tracks an upstream image (the local tag of a locally built
 * derivative may not be comparable), the container's own tag otherwise.
 */
export function getBaselineTag(container: Container): string {
    return container.image.upstream?.tag ?? container.image.tag.value;
}

/**
 * Check whether a candidate update exists (different tag, digest, or created date).
 * @param container
 * @returns {boolean}
 */
function isCandidateUpdateAvailable(container: Container): boolean {
    if (container.image === undefined || container.result === undefined) {
        return false;
    }

    // Compare digests if we have them
    if (
        container.image.digest?.watch &&
        container.image.digest.value !== undefined &&
        container.result.digest !== undefined
    ) {
        // Direct match with resolved leaf manifest digest
        if (container.image.digest.value === container.result.digest) {
            return false;
        }

        // Direct match between local repo digest and remote leaf manifest digest
        if (
            container.image.digest.repo &&
            container.image.digest.repo === container.result.digest
        ) {
            return false;
        }

        // Symmetrical match between local repo/value digest and remote index digest
        if (
            container.result.indexDigest &&
            (container.image.digest.value === container.result.indexDigest ||
                container.image.digest.repo === container.result.indexDigest)
        ) {
            return false;
        }

        return true;
    }

    // Compare tags otherwise
    let updateAvailable = false;
    if (
        container.result.tag !== undefined &&
        container.result.tag !== null &&
        container.result.tag !== ''
    ) {
        // When tracking an upstream image, the baseline is the upstream tag
        // (the local tag of a derivative image may not be comparable).
        const localTag = transformTag(
            container.transformTags,
            getBaselineTag(container),
            container,
        );
        const remoteTag = transformTag(
            container.transformTags,
            container.result.tag,
            container,
        );
        updateAvailable = localTag !== remoteTag;
    }

    // Fallback to image created date (especially for legacy v1 manifests)
    if (
        container.image.created !== undefined &&
        container.result.created !== undefined
    ) {
        const createdDate = new Date(container.image.created).getTime();
        const createdDateResult = new Date(container.result.created!).getTime();

        updateAvailable = updateAvailable || createdDate !== createdDateResult;
    }
    return updateAvailable;
}

/**
 * Start of the cool-down window in ms, or undefined when it cannot be computed.
 * 'detected' counts from the first time this result was seen; a result the store
 * has not stamped yet was just detected, so it starts now (fails closed).
 * @param container
 */
function getCooldownStart(container: Container): number | undefined {
    if (container.delayFrom === 'detected') {
        if (!container.result?.detectedAt) {
            return Date.now();
        }
        const detected = new Date(container.result.detectedAt).getTime();
        return isNaN(detected) ? Date.now() : detected;
    }
    if (!container.result?.created) {
        return undefined;
    }
    const created = new Date(container.result.created).getTime();
    return isNaN(created) ? undefined : created;
}

// SemVer coercion drops both the fourth component and a second dotted version.
function extraVersionComponents(version: string): string {
    const { version: numeric, suffix } = tag.extractTagComponents(version);
    const extra = numeric.split('.').slice(3).join('.');
    return suffix.startsWith('_') && isImageVersion(version)
        ? extra + suffix
        : extra;
}

/**
 * Compute the candidate update kind independently of `container.updateAvailable`
 * so cooldown evaluation can inspect `semverDiff` without triggering recursion.
 */
function computeCandidateUpdateKind(container: Container): ContainerUpdateKind {
    const updateKind: ContainerUpdateKind = {
        kind: 'unknown',
        localValue: undefined,
        remoteValue: undefined,
        semverDiff: undefined,
    };
    if (container.image === undefined || container.result === undefined) {
        return updateKind;
    }

    if (
        container.result.tag !== undefined &&
        container.result.tag !== null &&
        container.result.tag !== '' &&
        getBaselineTag(container) !== container.result.tag
    ) {
        updateKind.kind = 'tag';
        let semverDiffWud: ContainerUpdateKind['semverDiff'] = 'unknown';
        const isSemver = container.image.tag?.semver;
        if (isSemver) {
            const semverDiff = diffSemver(
                transformTag(
                    container.transformTags,
                    getBaselineTag(container),
                    container,
                ),
                transformTag(
                    container.transformTags,
                    container.result.tag,
                    container,
                ),
            );
            switch (semverDiff) {
                case 'major':
                case 'premajor':
                    semverDiffWud = 'major';
                    break;
                case 'minor':
                case 'preminor':
                    semverDiffWud = 'minor';
                    break;
                case 'patch':
                case 'prepatch':
                    semverDiffWud = 'patch';
                    break;
                case 'prerelease':
                    semverDiffWud = 'prerelease';
                    break;
                default:
                    semverDiffWud = 'unknown';
            }
        }
        updateKind.localValue = container.image.tag.value;
        updateKind.remoteValue = container.result.tag;
        updateKind.semverDiff = semverDiffWud;
    } else if (
        container.image.digest &&
        container.image.digest.value !== container.result.digest
    ) {
        updateKind.kind = 'digest';
        updateKind.localValue = container.image.digest.value;
        updateKind.remoteValue = container.result.digest;
        if (
            container.image.version !== undefined &&
            container.image.version !== null &&
            container.image.version !== '' &&
            container.result.version !== undefined &&
            container.result.version !== null &&
            container.result.version !== ''
        ) {
            try {
                const v1 = parseSemver(container.image.version);
                const v2 = parseSemver(container.result.version);
                if (!v1 || !v2) {
                    updateKind.semverDiff = 'unknown';
                } else {
                    const rawDiff = diffSemver(
                        container.image.version,
                        container.result.version,
                    );
                    if (rawDiff) {
                        switch (rawDiff) {
                            case 'major':
                            case 'premajor':
                                updateKind.semverDiff = 'major';
                                break;
                            case 'minor':
                            case 'preminor':
                                updateKind.semverDiff = 'minor';
                                break;
                            case 'patch':
                            case 'prepatch':
                                updateKind.semverDiff = 'patch';
                                break;
                            case 'prerelease':
                                updateKind.semverDiff = 'prerelease';
                                break;
                            default:
                                updateKind.semverDiff = 'unknown';
                        }
                    } else if (
                        semver.eq(v1, v2) &&
                        extraVersionComponents(container.image.version) ===
                            extraVersionComponents(container.result.version)
                    ) {
                        updateKind.semverDiff = 'rebuild';
                    } else {
                        updateKind.semverDiff = 'unknown';
                    }
                }
            } catch {
                updateKind.semverDiff = 'unknown';
            }
        }
    }

    return updateKind;
}

function normalizeSemverDiff(
    rawDiff: string | null | undefined,
): ContainerUpdateKind['semverDiff'] {
    switch (rawDiff) {
        case 'major':
        case 'premajor':
            return 'major';
        case 'minor':
        case 'preminor':
            return 'minor';
        case 'patch':
        case 'prepatch':
            return 'patch';
        case 'prerelease':
            return 'prerelease';
        default:
            return 'unknown';
    }
}

function resolveDelayMsForSemverDiff(
    container: Container,
    semverDiff?: ContainerUpdateKind['semverDiff'],
): number | undefined {
    let specificMs: number | undefined;
    switch (semverDiff) {
        case 'patch':
            specificMs = parseDurationMs(container.delayPatch);
            break;
        case 'minor':
            specificMs = parseDurationMs(container.delayMinor);
            break;
        case 'major':
            specificMs = parseDurationMs(container.delayMajor);
            break;
        default:
            specificMs = undefined;
    }
    if (specificMs !== undefined) {
        return specificMs;
    }
    return parseDurationMs(container.delay);
}

/**
 * Check whether any cool-down delay configured on the container is strictly positive.
 */
export function hasAnyPositiveDelay(container: Container): boolean {
    const candidates = [
        container.delay,
        container.delayPatch,
        container.delayMinor,
        container.delayMajor,
    ];
    return candidates.some((value) => {
        const ms = parseDurationMs(value);
        return ms !== undefined && ms > 0;
    });
}

/**
 * Resolve the effective cool-down delay in milliseconds for a specific candidate tag
 * without mutating the container or requiring `container.result` to be set.
 * Note: an explicit `0s` returns `0` (not `undefined`) and does NOT fall back to `delay`.
 */
export function resolveDelayMsForTag(
    container: Container,
    candidateTag: string,
): number | undefined {
    let semverDiff: ContainerUpdateKind['semverDiff'];
    if (container.image?.tag?.semver && candidateTag) {
        const rawDiff = diffSemver(
            transformTag(
                container.transformTags,
                getBaselineTag(container),
                container,
            ),
            transformTag(container.transformTags, candidateTag, container),
        );
        semverDiff = normalizeSemverDiff(rawDiff);
    }
    return resolveDelayMsForSemverDiff(container, semverDiff);
}

/**
 * Resolve the effective cool-down delay in milliseconds for a container based on
 * the candidate update's SemVer diff (`patch`, `minor`, `major`), falling back to
 * the generic `delay` when no specific delay applies or is configured.
 * Note: an explicit `0s` returns `0` (not `undefined`) and does NOT fall back.
 */
export function resolveEffectiveDelayMs(
    container: Container,
): number | undefined {
    if (isCandidateUpdateAvailable(container)) {
        const { semverDiff } = computeCandidateUpdateKind(container);
        return resolveDelayMsForSemverDiff(container, semverDiff);
    }
    return parseDurationMs(container.delay);
}

/**
 * Computed function to check whether there is an update.
 * @param container
 * @returns {boolean}
 */
function addUpdateAvailableProperty(container: Container) {
    Object.defineProperty(container, 'coolingDownUntil', {
        enumerable: true,
        get(this: Container) {
            if (!this.result) {
                return undefined;
            }
            const delayMs = resolveEffectiveDelayMs(this);
            if (delayMs === undefined || delayMs <= 0) {
                return undefined;
            }
            const start = getCooldownStart(this);
            return start === undefined ? undefined : start + delayMs;
        },
    });

    Object.defineProperty(container, 'isCoolingDown', {
        enumerable: true,
        get(this: Container) {
            if (this.coolingDownUntil === undefined) {
                return false;
            }
            if (Date.now() >= this.coolingDownUntil) {
                return false;
            }
            return isCandidateUpdateAvailable(this);
        },
    });

    Object.defineProperty(container, 'updateAvailable', {
        enumerable: true,
        get(this: Container) {
            if (this.isCoolingDown && !this.overrideCooldown) {
                return false;
            }
            if (this.isSnoozed) {
                return false;
            }
            return isCandidateUpdateAvailable(this);
        },
    });
}

/**
 * Computed link property.
 * @param container
 * @returns {undefined|*}
 */
function addLinkProperty(container: Container) {
    if (container.linkTemplate) {
        Object.defineProperty(container, 'link', {
            enumerable: true,
            configurable: true,
            get(this: Container) {
                return (
                    getLink(container, container.image?.tag?.value || '') ||
                    this.documentationUrl ||
                    this.upstreamUrl ||
                    this.changelogUrl
                );
            },
            set(_val: string) {
                // No-op setter to avoid 'only a getter' errors
            },
        });
    } else {
        const validExistingLink =
            typeof container.link === 'string' && isValidUri(container.link)
                ? container.link.trim()
                : undefined;
        container.link =
            validExistingLink ||
            container.documentationUrl ||
            container.upstreamUrl ||
            container.changelogUrl;
    }

    if (container.result) {
        const descriptor = Object.getOwnPropertyDescriptor(
            container.result,
            'link',
        );
        const rawResultLink =
            descriptor && !descriptor.get ? descriptor.value : undefined;
        const validRawResultLink =
            typeof rawResultLink === 'string' && isValidUri(rawResultLink)
                ? rawResultLink.trim()
                : undefined;

        Object.defineProperty(container.result, 'link', {
            enumerable: true,
            configurable: true,
            get() {
                return (
                    (container.linkTemplate
                        ? getLink(container, container.result?.tag ?? '')
                        : undefined) ||
                    container.result?.changelogUrl ||
                    container.changelogUrl ||
                    validRawResultLink
                );
            },
            set(_val: string) {
                // No-op setter to avoid 'only a getter' errors
            },
        });
    }
}

/**
 * Computed updateKind property.
 * @param container
 * @returns {{semverDiff: undefined, kind: string, remoteValue: undefined, localValue: undefined}}
 */
function addUpdateKindProperty(container: Container) {
    Object.defineProperty(container, 'updateKind', {
        enumerable: true,
        get(this: Container) {
            if (
                this.image === undefined ||
                this.result === undefined ||
                !this.updateAvailable
            ) {
                return {
                    kind: 'unknown',
                    localValue: undefined,
                    remoteValue: undefined,
                    semverDiff: undefined,
                };
            }
            return computeCandidateUpdateKind(this);
        },
    });
}

/**
 * Computed function to check whether the result is different.
 * @param otherContainer
 * @returns {boolean}
 */
function resultChangedFunction(
    this: Container,
    otherContainer: Container | undefined,
) {
    return (
        otherContainer === undefined ||
        this.result?.tag !== otherContainer.result?.tag ||
        this.result?.digest !== otherContainer.result?.digest ||
        this.result?.created !== otherContainer.result?.created
    );
}

/**
 * Add computed function to check whether the result is different.
 * @param container
 * @returns {*}
 */
function addResultChangedFunction(container: Container) {
    const containerWithResultChanged = container;
    containerWithResultChanged.resultChanged = resultChangedFunction;
    return containerWithResultChanged;
}

/**
 * Apply validation to the container object.
 * @param container
 * @returns {*}
 */
export function validate(container: any): Container {
    if (container && typeof container === 'object') {
        resolveContainerMetadata(container as Container);
    }
    const validation = schema.validate(container);
    if (validation.error) {
        throw new Error(
            `Error when validating container properties ${validation.error}`,
        );
    }
    const containerValidated = validation.value as Container;

    // Add computed properties
    addIsSnoozedProperty(containerValidated);
    addUpdateAvailableProperty(containerValidated);
    addUpdateKindProperty(containerValidated);
    addLinkProperty(containerValidated);

    // Add computed functions
    addResultChangedFunction(containerValidated);

    // Keep internal transition metadata properties non-enumerable
    if (containerValidated.checkedAt !== undefined) {
        Object.defineProperty(containerValidated, 'checkedAt', {
            enumerable: false,
            writable: true,
            configurable: true,
            value: containerValidated.checkedAt,
        });
    }
    if (containerValidated.updatedAt !== undefined) {
        Object.defineProperty(containerValidated, 'updatedAt', {
            enumerable: false,
            writable: true,
            configurable: true,
            value: containerValidated.updatedAt,
        });
    }
    if (containerValidated.persistedUpdateAvailable !== undefined) {
        Object.defineProperty(containerValidated, 'persistedUpdateAvailable', {
            enumerable: false,
            writable: true,
            configurable: true,
            value: containerValidated.persistedUpdateAvailable,
        });
    }

    return containerValidated;
}

/**
 * Check whether a container transitioned out of cooldown.
 * Handles dynamic getters by checking:
 * 1. Explicit cooldown/update flags on containerInDb (e.g. from unit tests or mocks).
 * 2. When containerInDb has dynamic getters, checking whether containerInDb was checked/updated
 *    while cooldown was still active (checkedAt / updatedAt < coolingDownUntil).
 * 3. Checking whether update was previously marked as unavailable in DB (persistedUpdateAvailable === false).
 */
export function hasTransitionedOutOfCooldown(
    containerInDb: Container,
    containerWithResult: Container,
): boolean {
    const isUpdateAvailable = Boolean(containerWithResult.updateAvailable);
    if (!isUpdateAvailable) {
        return false;
    }

    const lastCheckedStr = containerInDb.checkedAt || containerInDb.updatedAt;
    const lastCheckedMs = lastCheckedStr
        ? new Date(
              lastCheckedStr.includes('T')
                  ? lastCheckedStr
                  : lastCheckedStr.replace(' ', 'T') +
                        (lastCheckedStr.endsWith('Z') ? '' : 'Z'),
          ).getTime()
        : undefined;

    const checkedDuringCooldown = Boolean(
        containerInDb.coolingDownUntil !== undefined &&
        lastCheckedMs !== undefined &&
        !isNaN(lastCheckedMs) &&
        lastCheckedMs < containerInDb.coolingDownUntil,
    );

    const wasCoolingDown =
        Boolean(containerInDb.isCoolingDown) || checkedDuringCooldown;

    const wasUpdateAvailable = checkedDuringCooldown
        ? false
        : containerInDb.persistedUpdateAvailable !== undefined
          ? containerInDb.persistedUpdateAvailable
          : Boolean(containerInDb.updateAvailable);

    return (!wasUpdateAvailable || wasCoolingDown) && isUpdateAvailable;
}

function snakeCase(input: string): string {
    return input
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toLowerCase();
}

function flattenObject(
    source: Record<string, unknown>,
    prefix = '',
    target: Record<string, unknown> = {},
): Record<string, unknown> {
    for (const [rawKey, value] of Object.entries(source)) {
        const key = snakeCase(rawKey);
        const newKey = prefix ? `${prefix}_${key}` : key;
        if (
            value !== null &&
            typeof value === 'object' &&
            !Buffer.isBuffer(value) &&
            !(value instanceof Date) &&
            !(value instanceof RegExp)
        ) {
            const entries = Object.entries(value as Record<string, unknown>);
            if (entries.length === 0) {
                target[newKey] = value;
            } else {
                flattenObject(value as Record<string, unknown>, newKey, target);
            }
        } else {
            target[newKey] = value;
        }
    }
    return target;
}

/**
 * Flatten the container object (useful for k/v based integrations).
 * @param container
 * @returns {*}
 */
export function flatten(container: Container) {
    const containerFlatten: Record<string, unknown> = flattenObject(
        container as unknown as Record<string, unknown>,
    );
    delete containerFlatten.result_changed;
    return containerFlatten;
}

/**
 * Build the business id of the container.
 * @param container
 * @returns {string}
 */
export function fullName(container: Container) {
    return `${container.watcher}_${container.name}`;
}

// The following exports are meant for testing only
export {
    getLink as testable_getLink,
    addUpdateKindProperty as testable_addUpdateKindProperty,
    safeInterpolate as testable_safeInterpolate,
};
