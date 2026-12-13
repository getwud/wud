import { createHash } from 'node:crypto';
import { ContainerImage } from '../model/container';
import { ImageIdentity, isDigest } from './versionEvidence';

const IMAGE_MANIFESTS = [
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
];

const IMAGE_INDEXES = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
];

const CONFIG_TYPES = [
    'application/vnd.oci.image.config.v1+json',
    'application/vnd.docker.container.image.v1+json',
];

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;

export interface VerifiedImageEvidence {
    identity: ImageIdentity;
    configBytes: Buffer;
    manifestBytes?: Buffer;
}

type RawLookup = (
    path: string,
    accept: string,
    maxBytes: number,
) => Promise<Buffer>;

function digestBytes(raw: Buffer): string {
    return `sha256:${createHash('sha256').update(raw).digest('hex')}`;
}

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Invalid image evidence object');
    }

    return value as Record<string, unknown>;
}

function parse(
    raw: Buffer,
    limit: number,
    expectedDigest?: string,
): Record<string, unknown> {
    if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > limit) {
        throw new Error('Invalid image evidence size');
    }

    if (expectedDigest && digestBytes(raw) !== expectedDigest) {
        throw new Error('Image evidence digest mismatch');
    }

    return object(JSON.parse(raw.toString('utf8')));
}

function supported(types: readonly string[], mediaType: unknown): boolean {
    return typeof mediaType === 'string' && types.includes(mediaType);
}

function matchesPlatform(
    platform: Record<string, unknown>,
    image: ContainerImage,
): boolean {
    return (
        platform.os === image.os &&
        platform.architecture === image.architecture &&
        (platform.variant ?? '') === (image.variant ?? '')
    );
}

/**
 * Resolve immutable platform evidence without changing the existing
 * watcher's manifest resolution or update semantics.
 */
export async function resolveVerifiedImageEvidence(
    image: ContainerImage,
    reference: string,
    lookup: RawLookup,
): Promise<VerifiedImageEvidence> {
    if (
        !isDigest(reference) &&
        !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(reference)
    ) {
        throw new Error('Invalid image reference');
    }

    if (
        !image.registry.url ||
        !image.name ||
        !image.architecture ||
        !image.os ||
        image.upstream
    ) {
        throw new Error('Unsupported image evidence target');
    }

    let raw = await lookup(
        `manifests/${reference}`,
        [...IMAGE_INDEXES, ...IMAGE_MANIFESTS].join(', '),
        MAX_MANIFEST_BYTES,
    );

    let manifest = parse(
        raw,
        MAX_MANIFEST_BYTES,
        isDigest(reference) ? reference : undefined,
    );

    if (
        manifest.schemaVersion !== 2 ||
        manifest.artifactType ||
        manifest.subject
    ) {
        throw new Error('Unsupported image manifest');
    }

    if (supported(IMAGE_INDEXES, manifest.mediaType)) {
        if (!Array.isArray(manifest.manifests)) {
            throw new Error('Invalid image index');
        }

        const matching = manifest.manifests
            .map(object)
            .filter(
                (descriptor) =>
                    supported(IMAGE_MANIFESTS, descriptor.mediaType) &&
                    !descriptor.artifactType &&
                    descriptor.platform !== undefined &&
                    matchesPlatform(object(descriptor.platform), image),
            );

        if (matching.length !== 1) {
            throw new Error('Image platform missing or ambiguous');
        }

        const descriptor = matching[0];

        if (!isDigest(descriptor.digest)) {
            throw new Error('Invalid platform digest');
        }

        raw = await lookup(
            `manifests/${descriptor.digest}`,
            IMAGE_MANIFESTS.join(', '),
            MAX_MANIFEST_BYTES,
        );

        manifest = parse(raw, MAX_MANIFEST_BYTES, descriptor.digest);

        if (
            manifest.mediaType !== descriptor.mediaType ||
            (descriptor.size !== undefined && descriptor.size !== raw.length)
        ) {
            throw new Error('Platform descriptor mismatch');
        }
    }

    if (
        manifest.schemaVersion !== 2 ||
        !supported(IMAGE_MANIFESTS, manifest.mediaType) ||
        manifest.artifactType ||
        manifest.subject ||
        !Array.isArray(manifest.layers)
    ) {
        throw new Error('Unsupported platform manifest');
    }

    const config = object(manifest.config);

    if (
        !isDigest(config.digest) ||
        !supported(CONFIG_TYPES, config.mediaType)
    ) {
        throw new Error('Invalid image configuration descriptor');
    }

    const configBytes = await lookup(
        `blobs/${config.digest}`,
        CONFIG_TYPES.join(', '),
        MAX_CONFIG_BYTES,
    );

    const configData = parse(configBytes, MAX_CONFIG_BYTES, config.digest);

    if (
        !matchesPlatform(configData, image) ||
        (config.size !== undefined && config.size !== configBytes.length)
    ) {
        throw new Error('Image configuration platform mismatch');
    }

    return {
        identity: {
            registry: image.registry.url,
            repository: image.name,
            os: image.os,
            architecture: image.architecture,
            variant: image.variant,
            manifest: digestBytes(raw),
            config: config.digest,
        },
        configBytes,
        manifestBytes: raw,
    };
}
