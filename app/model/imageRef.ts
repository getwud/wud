/**
 * Parsed OCI / Docker image reference.
 */
export interface ParsedImageRef {
    /** Registry domain (including optional port), or undefined when implicit (Docker Hub). */
    domain?: string;
    /** Repository path (e.g. `nginx`, `library/nginx`, `org/sub/app`). */
    path: string;
    /** Optional tag (e.g. `latest`, `1.25-alpine`). */
    tag?: string;
    /** Optional digest (e.g. `sha256:abcdef...`). */
    digest?: string;
}

const DIGEST_REGEX = /^[a-z0-9]+(?:[+._-][a-z0-9]+)*:[a-fA-F0-9]+$/;
const TAG_REGEX = /^[\w][\w.-]{0,127}$/;
const PATH_SEGMENT_REGEX = /^[a-zA-Z0-9]+(?:[._-]+[a-zA-Z0-9]+)*$/;
const IPV6_DOMAIN_REGEX = /^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;
const HOST_DOMAIN_REGEX =
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*(?::\d{1,5})?$/;

function isValidDomain(domain: string): boolean {
    if (!domain) {
        return false;
    }
    if (domain.startsWith('[')) {
        return IPV6_DOMAIN_REGEX.test(domain);
    }
    return HOST_DOMAIN_REGEX.test(domain);
}

function isDomainSegment(segment: string): boolean {
    return (
        segment === 'localhost' ||
        segment.includes('.') ||
        segment.includes(':')
    );
}

/**
 * Parse an OCI / Docker image reference string into domain, path, tag, and digest.
 *
 * Examples:
 * - `nginx` -> `{ path: 'nginx' }`
 * - `nginx:1.25` -> `{ path: 'nginx', tag: '1.25' }`
 * - `localhost:5000/repo:tag` -> `{ domain: 'localhost:5000', path: 'repo', tag: 'tag' }`
 * - `ghcr.io/org/sub/app:1.0@sha256:abc` -> `{ domain: 'ghcr.io', path: 'org/sub/app', tag: '1.0', digest: 'sha256:abc' }`
 * - `[::1]:5000/repo:tag` -> `{ domain: '[::1]:5000', path: 'repo', tag: 'tag' }`
 */
export function parseImageRef(imageName: string): ParsedImageRef | undefined {
    if (typeof imageName !== 'string') {
        return undefined;
    }
    const trimmed = imageName.trim();
    if (!trimmed || /\s/.test(trimmed)) {
        return undefined;
    }

    let nameAndTag = trimmed;
    let digest: string | undefined;

    const atIndex = trimmed.indexOf('@');
    if (atIndex !== -1) {
        nameAndTag = trimmed.slice(0, atIndex);
        digest = trimmed.slice(atIndex + 1);
        if (!nameAndTag || !DIGEST_REGEX.test(digest)) {
            return undefined;
        }
    }

    let domain: string | undefined;
    let pathAndTag = nameAndTag;

    const firstSlash = nameAndTag.indexOf('/');
    if (firstSlash !== -1) {
        const firstSegment = nameAndTag.slice(0, firstSlash);
        const remainder = nameAndTag.slice(firstSlash + 1);
        if (isDomainSegment(firstSegment)) {
            if (!isValidDomain(firstSegment) || !remainder) {
                return undefined;
            }
            domain = firstSegment;
            pathAndTag = remainder;
        }
    }

    let path = pathAndTag;
    let tag: string | undefined;

    const colonIndex = pathAndTag.indexOf(':');
    if (colonIndex !== -1) {
        path = pathAndTag.slice(0, colonIndex);
        tag = pathAndTag.slice(colonIndex + 1);
        if (!tag || !TAG_REGEX.test(tag)) {
            return undefined;
        }
    }

    if (!path || path.startsWith('/') || path.endsWith('/')) {
        return undefined;
    }

    const segments = path.split('/');
    if (segments.some((segment) => !PATH_SEGMENT_REGEX.test(segment))) {
        return undefined;
    }

    const result: ParsedImageRef = { path };
    if (domain !== undefined) {
        result.domain = domain;
    }
    if (tag !== undefined) {
        result.tag = tag;
    }
    if (digest !== undefined) {
        result.digest = digest;
    }
    return result;
}

export default parseImageRef;
