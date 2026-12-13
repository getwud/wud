import { createHash } from 'node:crypto';
import type { ContainerImage } from '../model/container';
import { isDigest, sameIdentity, validIdentity } from './versionEvidence';
import type { ImageIdentity } from './versionEvidence';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import {
    linuxserverApplicationChanged,
    packageDiff,
    parsePackages,
} from './updateClassification';
import type {
    ClassificationInput,
    VerifiedPackageChanges,
} from './updateClassification';

type ImageLookup = (
    image: ContainerImage,
    reference: string,
) => Promise<VerifiedImageEvidence>;

type InventoryLookup = (
    url: string,
    maxBytes: number,
    signal: AbortSignal,
) => Promise<Buffer>;

export type VerifiedImagePair = Pick<
    ClassificationInput,
    | 'installed'
    | 'available'
    | 'installedReference'
    | 'availableReference'
    | 'installedImageId'
>;

export interface PublisherInventoryEvidence extends VerifiedPackageChanges {
    provider: 'publisher_package_inventory';
    source: string;
    installedRevision: string;
    availableRevision: string;
    installedVersion: string;
    availableVersion: string;
    installedPackageCount: number;
    availablePackageCount: number;
    evidenceUrl: string;
}

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_INVENTORY_BYTES = 1024 * 1024;
const MAX_CHANGES = 512;

const LINUXSERVER_REGISTRIES = new Set([
    'https://registry-1.docker.io/v2',
    'https://ghcr.io/v2',
    'https://lscr.io/v2',
]);

function matchesImage(identity: ImageIdentity, image: ContainerImage): boolean {
    return (
        validIdentity(identity) &&
        identity.registry === image.registry.url &&
        identity.repository === image.name &&
        identity.os === image.os &&
        identity.architecture === image.architecture &&
        (identity.variant ?? '') === (image.variant ?? '')
    );
}

/**
 * Resolve both immutable references and bind the installed
 * platform to the running image ID, including parent indexes.
 */
export async function resolveVerifiedImagePair(
    image: ContainerImage,
    installedReference: string,
    availableReference: string,
    lookup: ImageLookup,
): Promise<VerifiedImagePair | undefined> {
    if (
        image.upstream ||
        !isDigest(image.id) ||
        !isDigest(installedReference) ||
        !isDigest(availableReference)
    ) {
        return undefined;
    }

    const installedImageId = image.id;

    try {
        const installed = await lookup(image, installedReference);

        if (!matchesImage(installed.identity, image)) {
            return undefined;
        }

        if (
            ![
                installedReference,
                installed.identity.manifest,
                installed.identity.config,
            ].includes(installedImageId)
        ) {
            const alternate = await lookup(image, installedImageId);

            if (!sameIdentity(installed.identity, alternate.identity)) {
                return undefined;
            }
        }

        const available =
            installedReference === availableReference
                ? installed
                : await lookup(image, availableReference);

        if (
            !matchesImage(available.identity, image) ||
            image.id !== installedImageId
        ) {
            return undefined;
        }

        return {
            installed,
            available,
            installedReference,
            availableReference,
            installedImageId,
        };
    } catch {
        return undefined;
    }
}

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function linuxserverSource(identity: ImageIdentity): string | undefined {
    if (
        !validIdentity(identity) ||
        !LINUXSERVER_REGISTRIES.has(identity.registry) ||
        identity.os !== 'linux' ||
        identity.architecture !== 'amd64' ||
        !['', 'v1'].includes(identity.variant ?? '')
    ) {
        return undefined;
    }

    const match = identity.repository.match(
        /^linuxserver\/([a-z0-9][a-z0-9._-]*)$/,
    );

    return match
        ? `https://github.com/linuxserver/docker-${match[1]}`
        : undefined;
}

function verifiedMetadata(
    evidence: VerifiedImageEvidence,
    expectedSource: string,
    expectedVersion: string,
): { revision: string; version: string } | undefined {
    const raw = evidence.configBytes;

    if (
        !Buffer.isBuffer(raw) ||
        raw.length === 0 ||
        raw.length > MAX_CONFIG_BYTES ||
        `sha256:${createHash('sha256').update(raw).digest('hex')}` !==
            evidence.identity.config
    ) {
        return undefined;
    }

    try {
        const config = record(JSON.parse(raw.toString('utf8')));

        if (
            config?.os !== evidence.identity.os ||
            config?.architecture !== evidence.identity.architecture ||
            (config?.variant ?? '') !== (evidence.identity.variant ?? '')
        ) {
            return undefined;
        }

        const labels = record(record(config.config)?.Labels);
        const source = labels?.['org.opencontainers.image.source'];
        const version = labels?.['org.opencontainers.image.version'];
        const revision = labels?.['org.opencontainers.image.revision'];

        if (
            source !== expectedSource ||
            typeof version !== 'string' ||
            version.length === 0 ||
            version.length > 256 ||
            version !== expectedVersion ||
            typeof revision !== 'string' ||
            !/^[0-9a-f]{40}$/.test(revision)
        ) {
            return undefined;
        }

        return { revision, version };
    } catch {
        return undefined;
    }
}

/**
 * Compare publisher inventories pinned to verified OCI source
 * revisions. Network access is supplied by a bounded caller.
 * Equal inventories are not proof of identical image content.
 */
export async function resolveLinuxServerPackageChanges(
    pair: VerifiedImagePair,
    versions: {
        installed: string;
        available: string;
    },
    lookup: InventoryLookup,
    onFailure?: (reason: string) => void,
): Promise<PublisherInventoryEvidence | undefined> {
    const beforeIdentity = pair.installed.identity;
    const afterIdentity = pair.available.identity;
    const source = linuxserverSource(beforeIdentity);

    if (
        !source ||
        linuxserverSource(afterIdentity) !== source ||
        beforeIdentity.registry !== afterIdentity.registry ||
        beforeIdentity.repository !== afterIdentity.repository ||
        (beforeIdentity.variant ?? '') !== (afterIdentity.variant ?? '') ||
        !isDigest(pair.installedReference) ||
        !isDigest(pair.availableReference) ||
        !isDigest(pair.installedImageId)
    ) {
        return undefined;
    }

    const before = verifiedMetadata(pair.installed, source, versions.installed);
    const after = verifiedMetadata(pair.available, source, versions.available);

    if (!before || !after) return undefined;

    const repository = source.slice('https://github.com/'.length);
    const signal = AbortSignal.timeout(20000);

    const inventory = async (revision: string) => {
        signal.throwIfAborted();

        const raw = await lookup(
            `https://raw.githubusercontent.com/${repository}/${revision}/package_versions.txt`,
            MAX_INVENTORY_BYTES,
            signal,
        );

        signal.throwIfAborted();

        if (
            !Buffer.isBuffer(raw) ||
            raw.length === 0 ||
            raw.length > MAX_INVENTORY_BYTES
        ) {
            throw new Error('Invalid publisher inventory size');
        }

        return parsePackages(
            new TextDecoder('utf-8', { fatal: true }).decode(raw),
        );
    };

    let stage = 'Installed publisher inventory';

    try {
        const installedPackages = await inventory(before.revision);
        stage = 'Candidate publisher inventory';
        const availablePackages =
            before.revision === after.revision
                ? installedPackages
                : await inventory(after.revision);

        const changes = packageDiff(installedPackages, availablePackages);

        if (changes.length > MAX_CHANGES) {
            onFailure?.('Publisher package changes exceed limit');
            return undefined;
        }

        return {
            provider: 'publisher_package_inventory',
            installed: beforeIdentity,
            available: afterIdentity,
            changes,
            applicationChanged: linuxserverApplicationChanged(
                before.version,
                after.version,
            ),
            source,
            installedRevision: before.revision,
            availableRevision: after.revision,
            installedVersion: before.version,
            availableVersion: after.version,
            installedPackageCount: installedPackages.size,
            availablePackageCount: availablePackages.size,
            evidenceUrl: `${source}/compare/${before.revision}...${after.revision}`,
        };
    } catch (error) {
        const reason =
            error instanceof Error &&
            [
                'Unknown inventory format',
                'Empty package inventory',
                'Package inventory too large',
                'Package inventory exceeds limit',
                'Invalid publisher inventory size',
            ].includes(error.message)
                ? error.message
                : 'lookup failed';

        onFailure?.(`${stage} ${reason}`);
        return undefined;
    }
}
