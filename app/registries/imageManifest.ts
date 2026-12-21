import { createHash } from 'node:crypto';
import type { ContainerImage } from '../model/container';
import type { RegistryManifestResponse } from './Registry';

export const MANIFEST_LIMIT = 4 * 1024 * 1024;
export const CONFIG_LIMIT = 2 * 1024 * 1024;

/** Preserve the missing immutable manifest signal without an Axios request or body. */
export class MissingManifestError extends Error {
    constructor(readonly digest: string) {
        super('Registry manifest not found');
    }
}

export interface Descriptor {
    digest: string;
    mediaType: string;
    size?: number;
}

export interface VersionTarget {
    config?: Descriptor;
    child?: Descriptor;
    createdOnly?: boolean;
}

export function isDigest(value: unknown): value is string {
    return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

function sha256(raw: Buffer): string {
    return 'sha256:' + createHash('sha256').update(raw).digest('hex');
}

export function readRegistryJson<T>(
    raw: Buffer,
    limit: number,
    expected?: Descriptor,
): T {
    if (
        !Buffer.isBuffer(raw) ||
        raw.length > limit ||
        (expected &&
            (expected.digest !== sha256(raw) ||
                (expected.size !== undefined && expected.size !== raw.length)))
    ) {
        throw new Error('Invalid image metadata');
    }
    return parseRegistryJson(raw.toString('utf8'));
}

export function parseRegistryJson<T>(raw: string): T {
    try {
        return JSON.parse(raw);
    } catch {
        // Node JSON errors can contain part of the input, including environment variables.
        throw new Error('Invalid image metadata');
    }
}

export function matchesPlatform(
    image: ContainerImage,
    platform?: {
        os?: string;
        architecture?: string;
        variant?: string;
    },
): boolean {
    return Boolean(
        image.os &&
        image.architecture &&
        platform?.os === image.os &&
        platform.architecture === image.architecture &&
        (platform.variant ?? '') === (image.variant ?? ''),
    );
}

const IMAGE_TYPES = [
    'application/vnd.docker.distribution.manifest.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
];

export function imageConfigDescriptor(
    manifest: RegistryManifestResponse,
): Descriptor | undefined {
    const config = manifest?.config;
    if (
        manifest?.schemaVersion === 2 &&
        IMAGE_TYPES.includes(manifest.mediaType) &&
        !manifest.artifactType &&
        !manifest.subject &&
        Array.isArray(manifest.layers) &&
        isDigest(config?.digest) &&
        (config.mediaType ===
            'application/vnd.docker.container.image.v1+json' ||
            config.mediaType === 'application/vnd.oci.image.config.v1+json')
    ) {
        return config;
    }
}

/** Only use the config hint when the GET and HEAD refer to the same content. */
export function versionTarget(
    image: ContainerImage,
    raw: Buffer,
    manifest: RegistryManifestResponse,
    resolved: string,
    root?: string,
    requested?: string,
): VersionTarget | undefined {
    const actual = sha256(raw);
    if (
        !isDigest(resolved) ||
        (requested && requested !== actual) ||
        (root && root !== actual) ||
        manifest.subject
    ) {
        return undefined;
    }
    if (!manifest.manifests) {
        const config = imageConfigDescriptor(manifest);
        return resolved === actual && config ? { config } : undefined;
    }
    if (
        !Array.isArray(manifest.manifests) ||
        (!root && !requested) ||
        (manifest.mediaType !== 'application/vnd.oci.image.index.v1+json' &&
            manifest.mediaType !==
                'application/vnd.docker.distribution.manifest.list.v2+json')
    ) {
        return undefined;
    }
    const children = manifest.manifests.filter(
        (child) => !child.artifactType && IMAGE_TYPES.includes(child.mediaType),
    );
    const child = children.find((entry) => entry.digest === resolved);
    if (child) {
        const matching = children.filter((entry) =>
            matchesPlatform(image, entry.platform),
        );
        return {
            child,
            createdOnly: matching.length !== 1 || matching[0] !== child,
        };
    }
}
