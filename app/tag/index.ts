/**
 * Semver utils.
 */
import semver from 'semver';
import log from '../log';
import type { Container } from '../model/container';

export interface TagComponents {
    prefix: string;
    version: string;
    suffix: string;
    flavor: string;
    flavorVersion: string;
    prerelease?: string;
    isPrerelease: boolean;
}

/**
 * Known architecture and platform patterns that may prefix a tag.
 */
export const ARCH_PLATFORM_PREFIX_REGEX =
    /^(?:(?:linux|windows|darwin|alpine)[-_])?(?:(?:amd64|arm64(?:v\d+)?|armv\d+[a-z]*|armhf|armel|i[3-6]86|x86_64|x86|32bit|64bit|ppc64le|s390x|mips64le|riscv64|windowsltsc\d*|win\d+|nanoserver)[-_]?)+/i;

/**
 * Return true if tag appears to be a pre-release (rc, beta, alpha, preview, dev).
 */
export function isPrerelease(tag: unknown): boolean {
    if (!tag || typeof tag !== 'string') {
        return false;
    }
    return (
        /(?:^|[-._])(rc|beta|alpha|preview|dev)\d*(?:[-._]|$)/i.test(tag) ||
        /\d+(?:rc|beta|alpha|preview|dev)\d*/i.test(tag)
    );
}

/**
 * Extract prefix, version, suffix, and flavor from a tag.
 */
export function extractTagComponents(tag: unknown): TagComponents {
    if (!tag || typeof tag !== 'string') {
        return {
            prefix: '',
            version: '',
            suffix: '',
            flavor: '',
            flavorVersion: '',
            isPrerelease: false,
        };
    }

    let remaining = tag.trim();
    let prefix = '';

    // 1. Detect and separate architecture/platform prefix (e.g. "linux-amd64-", "amd64-")
    const archMatch = remaining.match(ARCH_PLATFORM_PREFIX_REGEX);
    if (archMatch) {
        prefix = archMatch[0];
        remaining = remaining.substring(prefix.length);
    }

    // 2. Detect common version prefix (e.g. "v", "version-", "release-", or other letter prefix before version)
    const verPrefixMatch = remaining.match(/^([a-zA-Z_-]+[-_]|v(?=\d))/);
    if (verPrefixMatch) {
        prefix += verPrefixMatch[0];
        remaining = remaining.substring(verPrefixMatch[0].length);
    }

    // 3. Extract version and suffix
    // Look for numeric sequence (e.g. 1.2.3, 16.3, 4.0.13.2932, or bare 8)
    const verMatch = remaining.match(/^(\d+(?:\.\d+)*)(.*)$/);
    let version: string;
    let suffix: string;

    if (verMatch) {
        version = verMatch[1];
        suffix = verMatch[2];
    } else {
        const looseMatch = remaining.match(/^(\d+)(.*)$/);
        if (looseMatch) {
            version = looseMatch[1];
            suffix = looseMatch[2];
        } else {
            version = remaining;
            suffix = '';
        }
    }

    // 4. Extract flavor and prerelease from suffix
    let flavor = '';
    let flavorVersion = '';
    let prerelease = '';
    const isTagPrerelease = isPrerelease(tag);

    if (suffix) {
        const cleanSuffix = suffix.replace(/^[-_.]/, '');
        // If suffix has no letters (e.g. 09-01 dates) or is a git commit hash, it is not an OS/distro flavor
        const isGitHash =
            /^[0-9a-f]{7,40}$/i.test(cleanSuffix) &&
            /[a-f]/i.test(cleanSuffix) &&
            /\d/.test(cleanSuffix);
        const hasLetters = /[a-zA-Z]/.test(cleanSuffix);

        if (hasLetters && !isGitHash) {
            let flavorCandidate = cleanSuffix;
            const prereleasePrefixMatch = cleanSuffix.match(
                /^(?:rc|beta|alpha|preview|dev)\d*(?:[-._]\d+)*[-_.]?/i,
            );
            if (prereleasePrefixMatch) {
                flavorCandidate = cleanSuffix.substring(
                    prereleasePrefixMatch[0].length,
                );
            }
            if (flavorCandidate && !isPrerelease(flavorCandidate)) {
                const flavorMatch = flavorCandidate.match(
                    /^([a-zA-Z]+(?:[-_][a-zA-Z]+)*)/,
                );
                if (flavorMatch) {
                    flavor = flavorMatch[1].toLowerCase();
                    // Version attached to the flavor (e.g. "alpine3.24", "alpine.3.24" -> "3.24")
                    const flavorVersionMatch = flavorCandidate
                        .substring(flavorMatch[1].length)
                        .match(/^[-_.]?(\d+(?:\.\d+)*)/);
                    flavorVersion = flavorVersionMatch
                        ? flavorVersionMatch[1]
                        : '';
                }
            }
        }
    }

    if (isTagPrerelease) {
        const parsed = parse(tag);
        if (parsed?.prerelease && parsed.prerelease.length > 0) {
            const filteredPrerelease = parsed.prerelease.filter(
                (part) => String(part).toLowerCase() !== flavor.toLowerCase(),
            );
            prerelease = filteredPrerelease.join('.');
        }
        if (!prerelease) {
            const prereleaseMatch = tag.match(
                /(?:^|[-._])((?:rc|beta|alpha|preview|dev)\d*(?:[-._]\d+)*)/i,
            );
            if (prereleaseMatch) {
                prerelease = prereleaseMatch[1];
            }
        }
    }

    return {
        prefix,
        version,
        suffix,
        flavor,
        flavorVersion,
        prerelease,
        isPrerelease: isTagPrerelease,
    };
}

/**
 * Parse a string to a semver (return null is it cannot be parsed as a valid semver).
 * @param rawVersion
 * @returns {*|SemVer}
 */
export function parse(rawVersion: unknown): semver.SemVer | null {
    if (rawVersion === null || rawVersion === undefined) {
        throw new Error('Invalid version: null or undefined');
    }
    if (typeof rawVersion !== 'string' || rawVersion.trim() === '') {
        return null;
    }

    const trimmed = rawVersion.trim();

    // 1. Reject branch names (e.g. fix__69, feature__502_specific_triggers, bugfix/123)
    if (
        /^(?:fix|feature|feat|bugfix|hotfix|chore|docs|refactor|test|revert|ci|build|pr|pull)[-_/]/i.test(
            trimmed,
        )
    ) {
        return null;
    }

    // 2. Reject git commit hashes (e.g. 13696b1, 98239515-ls42, cf1f086c-ls51)
    if (
        /^[0-9a-f]{7,40}$/i.test(trimmed) &&
        /[a-f]/i.test(trimmed) &&
        /\d/.test(trimmed)
    ) {
        return null;
    }
    if (/^[0-9a-f]{7,40}-ls\d+$/i.test(trimmed)) {
        return null;
    }

    // 3. Strip architecture and platform prefixes (e.g. linux-amd64-, windowsltsc2022-amd64-, amd64-, 32bit-)
    let versionToParse = trimmed;
    if (ARCH_PLATFORM_PREFIX_REGEX.test(trimmed)) {
        versionToParse = trimmed.replace(ARCH_PLATFORM_PREFIX_REGEX, '');
        // If nothing or no digits remain after stripping architecture, not a version (e.g. 32bit-stretch -> stretch)
        if (!/\d/.test(versionToParse)) {
            return null;
        }
    }

    // 4. Try strict semver clean and parse first
    const rawVersionCleaned = semver.clean(versionToParse);
    const rawVersionSemver = semver.parse(
        rawVersionCleaned !== null ? rawVersionCleaned : versionToParse,
    );
    // Hurrah!
    if (rawVersionSemver !== null) {
        return rawVersionSemver;
    }

    // 5. Try loose clean ONLY if the version does not contain 4 or more numeric segments.
    // node-semver's loose clean regex matches 'X.Y.Z.W' by matching a single digit for Z and
    // treating the remainder as a loose prerelease without a hyphen (e.g. '4.0.13.2932' -> '4.0.1-3.2932').
    // Skipping loose clean for 4+ segment versions prevents this corruption.
    if (!/^\D*\d+(\.\d+){3,}/.test(versionToParse)) {
        const looseCleaned = semver.clean(versionToParse, { loose: true });
        if (looseCleaned !== null) {
            const looseSemver = semver.parse(looseCleaned, { loose: true });
            if (looseSemver !== null) {
                return looseSemver;
            }
        }
    }

    // 6. Last chance: try to coerce (with loose: true to tolerate leading zeros like 2025.08.05 or 1.02.03).
    // All data behind patch digit will be lost.
    return semver.coerce(versionToParse, { loose: true });
}

export interface SemverComponents {
    major: string;
    minor: string;
    patch: string;
    prerelease: string;
    version: string;
}

/**
 * Extract semver components from a raw tag string, preserving leading zeros for CalVer tags.
 *
 * @param rawVersion Raw version or tag string
 * @returns SemverComponents | null
 */
export function extractSemverComponents(
    rawVersion: string,
): SemverComponents | null {
    if (!rawVersion || typeof rawVersion !== 'string') {
        return null;
    }
    const versionSemver = parse(rawVersion);
    if (!versionSemver) {
        return null;
    }
    const components = extractTagComponents(rawVersion);
    const numericSegments = components.version
        ? components.version.split('.')
        : [];

    const major =
        numericSegments[0] !== undefined &&
        parseInt(numericSegments[0], 10) === versionSemver.major
            ? numericSegments[0]
            : String(versionSemver.major);

    const minor =
        numericSegments[1] !== undefined &&
        parseInt(numericSegments[1], 10) === versionSemver.minor
            ? numericSegments[1]
            : String(versionSemver.minor);

    const patch =
        numericSegments[2] !== undefined &&
        parseInt(numericSegments[2], 10) === versionSemver.patch
            ? numericSegments[2]
            : String(versionSemver.patch);

    const prerelease =
        versionSemver.prerelease && versionSemver.prerelease.length > 0
            ? String(versionSemver.prerelease[0])
            : components.prerelease || '';

    const version = `${major}.${minor}.${patch}`;

    return {
        major,
        minor,
        patch,
        prerelease,
        version,
    };
}

/**
 * Return true if version1 is semver greater than version2.
 * @param version1
 * @param version2
 */
export function isGreater(version1: string, version2: string): boolean {
    const version1Semver = parse(version1);
    const version2Semver = parse(version2);

    // No comparison possible
    if (version1Semver === null || version2Semver === null) {
        return false;
    }

    // CalVer vs SemVer boundary check (#866, #335):
    // If current tag is standard SemVer (major < 100), do not propose 4-digit CalVer tags (>= 2000) or Ubuntu CalVer tags
    if (version2Semver.major < 100 && version1Semver.major >= 2000) {
        return false;
    }
    if (
        version2Semver.major < 100 &&
        typeof version1 === 'string' &&
        /^\d{2}\.0\d(?:\.|$)/.test(version1) &&
        !(typeof version2 === 'string' && /^\d{2}\.0\d(?:\.|$)/.test(version2))
    ) {
        // e.g. 20.04.1 (Ubuntu CalVer tag) vs standard SemVer (e.g. 4.6.2)
        return false;
    }

    const comp1 = extractTagComponents(version1);
    const comp2 = extractTagComponents(version2);

    // Channel stability check:
    // If current tag is stable and candidate is a pre-release, candidate must NOT upgrade current tag.
    if (comp1.isPrerelease && !comp2.isPrerelease) {
        return false;
    }

    // Flavor pinning level check (#1564):
    // A bare flavor ('3-alpine', floating base image) and a versioned flavor
    // ('3-alpine3.24', pinned base image) are different channels for the same
    // image. Never propose crossing from one to the other in either direction.
    if (
        comp1.flavor &&
        comp1.flavor === comp2.flavor &&
        Boolean(comp1.flavorVersion) !== Boolean(comp2.flavorVersion)
    ) {
        return false;
    }

    // Base semver equality (major, minor, patch match):
    const sameBase =
        version1Semver.major === version2Semver.major &&
        version1Semver.minor === version2Semver.minor &&
        version1Semver.patch === version2Semver.patch;

    if (sameBase) {
        // 1. Bare tag vs variant tag:
        // When SemVer versions are equal, a bare tag ('8') MUST NOT be superseded by a variant tag ('8-foo').
        // In SemVer specification, a version without prerelease/build suffix has higher precedence
        // than one with a prerelease suffix, and a bare release is the canonical base.
        const v1HasSuffix = Boolean(comp1.suffix);
        const v2HasSuffix = Boolean(comp2.suffix);

        if (v1HasSuffix && !v2HasSuffix) {
            return false;
        }
        if (!v1HasSuffix && v2HasSuffix) {
            return true;
        }

        // 2. Different flavors (e.g. 8.8-trixie vs 8.8-alpine):
        if (
            !comp1.isPrerelease &&
            !comp2.isPrerelease &&
            comp1.flavor &&
            comp2.flavor &&
            comp1.flavor !== comp2.flavor
        ) {
            return false;
        }

        // 3. Stable release supersedes prerelease of the same base version and flavor
        // (e.g. 3.14-alpine > 3.14-rc1-alpine, 3.14-alpine3.24 > 3.14-rc1-alpine3.24):
        if (
            !comp1.isPrerelease &&
            comp2.isPrerelease &&
            comp1.flavor === comp2.flavor
        ) {
            return true;
        }

        // 4. Fallback to numeric-aware string comparison:
        // This handles:
        // - Dates like 2025-09-01 vs 2025-08-05
        // - Multi-part build tags (e.g. 4.0.13.2933-ls275 vs 4.0.13.2932-ls274)
        // - Alphanumeric suffixes like p14 vs p13 (numeric chunks compared numerically)
        // - Extension versions like 18-vectorchord1.1.2 vs 18-vectorchord1.1.1
        return (
            version1.localeCompare(version2, undefined, { numeric: true }) > 0
        );
    }

    // Different base versions:
    // Flavor preservation: if both are stable releases and have non-matching flavors, reject drift
    if (
        !comp1.isPrerelease &&
        !comp2.isPrerelease &&
        comp1.flavor !== comp2.flavor
    ) {
        return false;
    }

    return semver.gt(version1Semver, version2Semver);
}

/**
 * Diff between 2 semver versions.
 * @param version1
 * @param version2
 * @returns {*|string|null}
 */
export function diff(
    version1: string,
    version2: string,
): semver.ReleaseType | null {
    const version1Semver = parse(version1);
    const version2Semver = parse(version2);

    // No diff possible
    if (version1Semver === null || version2Semver === null) {
        return null;
    }
    return semver.diff(version1Semver, version2Semver);
}

/**
 * Transform a tag using a formula.
 * @param transformFormula
 * @param originalTag
 * @param container Optional container name or container context to identify the container upon error
 * @return {*}
 */
export function transform(
    transformFormula?: string,
    originalTag?: string,
    container?: string | Container | { name?: string; id?: string },
): string | undefined {
    // No formula ? return original tag value
    if (!transformFormula || transformFormula === '') {
        return originalTag;
    }
    try {
        const transformFormulaSplit = transformFormula.split(/\s*=>\s*/);
        const transformRegex = new RegExp(transformFormulaSplit[0]);
        const placeholders = transformFormulaSplit[1].match(/\$\d+/g);
        const originalTagMatches = originalTag.match(transformRegex);

        let transformedTag = transformFormulaSplit[1];
        placeholders.forEach((placeholder) => {
            const placeholderIndex = Number.parseInt(
                placeholder.substring(1),
                10,
            );
            transformedTag = transformedTag.replace(
                new RegExp(placeholder.replace('$', '\\$'), 'g'),
                // An optional capture group may not participate in the match
                // (for example an optional group in the formula). Substitute
                // an empty string for it, rather than letting replace() coerce
                // undefined into the literal "undefined" and corrupt the tag.
                originalTagMatches[placeholderIndex] !== undefined
                    ? originalTagMatches[placeholderIndex]
                    : '',
            );
        });
        return transformedTag;
    } catch (e) {
        // Upon error; log & fallback to original tag value
        const containerContext =
            typeof container === 'object' && container !== null
                ? container.name || container.id
                : container;
        const containerSuffix = containerContext
            ? ` for container [${containerContext}]`
            : '';
        log.warn(
            `Error when applying transform function [${transformFormula}] to tag [${originalTag}]${containerSuffix}`,
        );
        log.debug(e);
        return originalTag;
    }
}

/**
 * Interpolate dynamic SemVer and tag variables into a filter pattern (e.g. wud.tag.include / wud.tag.exclude).
 *
 * Supported variables:
 * - ${major}: Major version
 * - ${minor}: Minor version
 * - ${patch}: Patch version
 * - ${version}: Full version (${major}.${minor}.${patch})
 * - ${flavor}: OS / distro flavor (e.g. alpine3.20, bookworm, slim)
 * - ${prerelease}: Prerelease identifier
 * - ${prefix}: Tag prefix (e.g. v, release-)
 * - ${raw} / ${original}: Original image tag value
 *
 * If the container's tag is not a valid semver and a semver variable (${major}, ${minor}, ${patch}, ${version})
 * is referenced, it is replaced with "(?!)" (negative lookahead guaranteed not to match) and a warning is logged.
 *
 * If no dynamic variables are referenced in the pattern, it is returned untouched.
 *
 * @param filterPattern Tag filter pattern (regex string)
 * @param container Target container
 * @returns Interpolated regex pattern
 */
export function interpolateTagFilter(
    filterPattern: string,
    container: Container,
): string {
    if (
        !filterPattern ||
        typeof filterPattern !== 'string' ||
        !filterPattern.includes('${')
    ) {
        return filterPattern;
    }

    const rawTag = container?.image?.tag?.value ?? '';
    const semverComponents = extractSemverComponents(rawTag);
    const components = extractTagComponents(rawTag);

    return filterPattern.replace(
        /\$\{(major|minor|patch|version|flavor|prerelease|prefix|raw|original)\}/g,
        (_match, varName) => {
            switch (varName) {
                case 'major':
                case 'minor':
                case 'patch':
                case 'version': {
                    if (!semverComponents) {
                        log.warn(
                            `Container image tag "${rawTag}" is not a valid semver; cannot interpolate \${${varName}} into tag filter pattern "${filterPattern}"`,
                        );
                        return '(?!)';
                    }
                    return semverComponents[varName];
                }
                case 'flavor': {
                    if (!components.flavor) {
                        return '';
                    }
                    if (components.suffix) {
                        const cleanSuffix = components.suffix.replace(
                            /^[-_.]/,
                            '',
                        );
                        const fullFlavorMatch = cleanSuffix.match(
                            new RegExp(
                                `^(${components.flavor}[-_]?[0-9]+(?:\\.[0-9]+)*)`,
                                'i',
                            ),
                        );
                        if (fullFlavorMatch) {
                            return fullFlavorMatch[1].toLowerCase();
                        }
                    }
                    return components.flavor;
                }
                case 'prerelease':
                    return components.prerelease || '';
                case 'prefix':
                    return components.prefix || '';
                case 'raw':
                case 'original':
                    return rawTag;
                default:
                    return _match;
            }
        },
    );
}

export type UpdateCandidateKind = 'major' | 'minor' | 'patch';

export type UpdateCandidates = Partial<Record<UpdateCandidateKind, string>>;

/**
 * Group candidate tags by semver diff kind (major / minor / patch).
 * Candidate order is preserved within each group.
 * @param currentTag the current (local) tag
 * @param candidates candidate tags, sorted by semver desc
 * @param transformFormula optional transform formula
 * @param container optional container context (for transform errors)
 * @returns the candidate tags per kind (kinds without candidates are omitted)
 */
export function groupCandidatesByKind(
    currentTag: string,
    candidates: string[],
    transformFormula?: string,
    container?: Container,
): Partial<Record<UpdateCandidateKind, string[]>> {
    const groups: Partial<Record<UpdateCandidateKind, string[]>> = {};
    const currentTransformed = transform(
        transformFormula,
        currentTag,
        container,
    );
    for (const candidate of candidates || []) {
        let kind: UpdateCandidateKind | undefined;
        try {
            switch (
                diff(
                    currentTransformed,
                    transform(transformFormula, candidate, container),
                )
            ) {
                case 'major':
                case 'premajor':
                    kind = 'major';
                    break;
                case 'minor':
                case 'preminor':
                    kind = 'minor';
                    break;
                case 'patch':
                case 'prepatch':
                    kind = 'patch';
                    break;
            }
        } catch {
            kind = undefined;
        }
        if (kind) {
            (groups[kind] ??= []).push(candidate);
        }
    }
    return groups;
}
