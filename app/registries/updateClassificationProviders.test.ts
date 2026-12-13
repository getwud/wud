import { createHash } from 'node:crypto';
import type { ContainerImage } from '../model/container';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import { classifyVerifiedPair } from './updateClassification';
import {
    resolveLinuxServerPackageChanges,
    resolveVerifiedImagePair,
} from './updateClassificationProviders';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const source = 'https://github.com/linuxserver/docker-example';

const registry = 'https://ghcr.io/v2';

const repository = 'linuxserver/example';

const oldRevision = 'a'.repeat(40);
const newRevision = 'b'.repeat(40);

function fixture(
    manifest: string,
    revision: string,
    version: string,
    publisher = source,
): VerifiedImageEvidence {
    const configBytes = Buffer.from(
        JSON.stringify({
            os: 'linux',
            architecture: 'amd64',
            config: {
                Labels: {
                    'org.opencontainers.image.source': publisher,
                    'org.opencontainers.image.revision': revision,
                    'org.opencontainers.image.version': version,
                },
            },
        }),
    );

    return {
        identity: {
            registry,
            repository,
            os: 'linux',
            architecture: 'amd64',
            manifest,
            config: `sha256:${createHash('sha256')
                .update(configBytes)
                .digest('hex')}`,
        },
        configBytes,
    };
}

const installed = fixture(sha('1'), oldRevision, '5.3.1-ls490');

const available = fixture(sha('2'), newRevision, '5.3.1-ls492');

const image: ContainerImage = {
    id: installed.identity.config,
    registry: { name: 'ghcr.public', url: registry },
    name: repository,
    tag: { value: 'latest', semver: false },
    digest: { watch: true, value: sha('1') },
    os: 'linux',
    architecture: 'amd64',
};

const pair = {
    installed,
    available,
    installedReference: sha('1'),
    availableReference: sha('2'),
    installedImageId: image.id,
};

const versions = {
    installed: '5.3.1-ls490',
    available: '5.3.1-ls492',
};

const inventory = (version: string) =>
    Buffer.from(`NAME VERSION TYPE\nopenssl ${version} apk\nbusybox 1 apk\n`);

function registryLookup() {
    return jest.fn(async (target: ContainerImage, reference: string) => {
        if (target.name !== repository) {
            throw new Error('Unexpected target');
        }

        return reference === sha('2') ? available : installed;
    });
}

function publisherLookup() {
    return jest.fn(async (url: string) =>
        url.includes(oldRevision) ? inventory('1') : inventory('2'),
    );
}

describe('Immutable classification pair', () => {
    test('binds installed config and candidate', async () => {
        const lookup = registryLookup();

        expect(
            await resolveVerifiedImagePair(image, sha('1'), sha('2'), lookup),
        ).toEqual(pair);

        expect(lookup).toHaveBeenCalledTimes(2);
    });

    test('accepts verified alternate installed index', async () => {
        const lookup = registryLookup();
        const indexed = { ...image, id: sha('3') };

        const result = await resolveVerifiedImagePair(
            indexed,
            sha('1'),
            sha('2'),
            lookup,
        );

        expect(result?.installedImageId).toBe(sha('3'));
        expect(lookup).toHaveBeenCalledTimes(3);
        expect(lookup).toHaveBeenCalledWith(indexed, sha('3'));
    });

    test('rejects mismatched alternate installed index', async () => {
        const lookup = registryLookup();

        lookup
            .mockResolvedValueOnce(installed)
            .mockResolvedValueOnce(available);

        expect(
            await resolveVerifiedImagePair(
                { ...image, id: sha('3') },
                sha('1'),
                sha('2'),
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).toHaveBeenCalledTimes(2);
    });

    test('rejects mutable references without lookup', async () => {
        const lookup = registryLookup();

        expect(
            await resolveVerifiedImagePair(image, sha('1'), 'latest', lookup),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('deduplicates identical references', async () => {
        const lookup = registryLookup();

        const result = await resolveVerifiedImagePair(
            image,
            sha('1'),
            sha('1'),
            lookup,
        );

        expect(result?.available).toEqual(installed);
        expect(lookup).toHaveBeenCalledTimes(1);
    });

    test('rejects cross-repository candidate', async () => {
        const lookup = registryLookup();

        lookup.mockResolvedValueOnce(installed).mockResolvedValueOnce({
            ...available,
            identity: {
                ...available.identity,
                repository: 'another/example',
            },
        });

        expect(
            await resolveVerifiedImagePair(image, sha('1'), sha('2'), lookup),
        ).toBeUndefined();
    });

    test('handles unavailable registry evidence safely', async () => {
        const lookup = registryLookup();

        lookup.mockRejectedValueOnce(new Error('Offline'));

        expect(
            await resolveVerifiedImagePair(image, sha('1'), sha('2'), lookup),
        ).toBeUndefined();
    });
});

describe('LinuxServer publisher inventories', () => {
    test('uses immutable publisher revisions and identifies dependency changes', async () => {
        const lookup = publisherLookup();

        const result = await resolveLinuxServerPackageChanges(
            pair,
            versions,
            lookup,
        );

        expect(result?.changes).toEqual([
            {
                package: 'openssl',
                type: 'apk',
                before: '1',
                after: '2',
            },
        ]);

        expect(result?.applicationChanged).toBe(false);
        expect(result?.installedPackageCount).toBe(2);

        expect(result?.evidenceUrl).toBe(
            `${source}/compare/${oldRevision}...${newRevision}`,
        );

        expect(lookup).toHaveBeenCalledTimes(2);

        expect(lookup).toHaveBeenNthCalledWith(
            1,
            `https://raw.githubusercontent.com/linuxserver/docker-example/${oldRevision}/package_versions.txt`,
            1048576,
            expect.any(AbortSignal),
        );

        expect(
            classifyVerifiedPair({ ...pair, packages: result }).classification,
        ).toBe('dependency_update');
    });

    test('compares inventories containing duplicate-count annotations', async () => {
        const lookup = jest.fn(async (url: string) =>
            Buffer.from(
                url.includes(oldRevision)
                    ? 'NAME VERSION TYPE\nexample-library 1 dotnet (+1 duplicate)\nopenssl 1 apk'
                    : 'NAME VERSION TYPE\nexample-library 1 dotnet (+5 duplicates)\nopenssl 2 apk',
            ),
        );

        const result = await resolveLinuxServerPackageChanges(
            pair,
            versions,
            lookup,
        );

        expect(result?.installedPackageCount).toBe(2);
        expect(result?.availablePackageCount).toBe(2);
        expect(result?.applicationChanged).toBe(false);
        expect(result?.changes).toEqual([
            { package: 'openssl', type: 'apk', before: '1', after: '2' },
        ]);
        expect(
            classifyVerifiedPair({ ...pair, packages: result }).classification,
        ).toBe('dependency_update');
    });

    test('detects combined application and dependency changes', async () => {
        const updatedPair = {
            ...pair,
            available: fixture(sha('2'), newRevision, '5.3.2-ls492'),
        };

        const result = await resolveLinuxServerPackageChanges(
            updatedPair,
            { ...versions, available: '5.3.2-ls492' },
            publisherLookup(),
        );

        expect(
            classifyVerifiedPair({
                ...updatedPair,
                packages: result,
            }).classification,
        ).toBe('application_and_dependency_update');
    });

    test('equal inventories remain unverified', async () => {
        const result = await resolveLinuxServerPackageChanges(
            pair,
            versions,
            async () => inventory('1'),
        );

        expect(result?.changes).toEqual([]);

        expect(
            classifyVerifiedPair({ ...pair, packages: result }).meaningful,
        ).toBeNull();
    });

    test('deduplicates matching source revisions', async () => {
        const lookup = publisherLookup();

        const result = await resolveLinuxServerPackageChanges(
            {
                ...pair,
                available: fixture(sha('2'), oldRevision, '5.3.1-ls492'),
            },
            versions,
            lookup,
        );

        expect(result?.changes).toEqual([]);
        expect(lookup).toHaveBeenCalledTimes(1);
    });

    test('rejects unexpected publisher source', async () => {
        const lookup = publisherLookup();

        const result = await resolveLinuxServerPackageChanges(
            {
                ...pair,
                available: fixture(
                    sha('2'),
                    newRevision,
                    versions.available,
                    'https://github.com/another/example',
                ),
            },
            versions,
            lookup,
        );

        expect(result).toBeUndefined();
        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects mismatched observed version', async () => {
        const lookup = publisherLookup();

        expect(
            await resolveLinuxServerPackageChanges(
                pair,
                { ...versions, available: 'wrong-version' },
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects invalid source revisions', async () => {
        const lookup = publisherLookup();

        expect(
            await resolveLinuxServerPackageChanges(
                {
                    ...pair,
                    available: fixture(sha('2'), 'master', versions.available),
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects tampered configuration bytes', async () => {
        const lookup = publisherLookup();

        expect(
            await resolveLinuxServerPackageChanges(
                {
                    ...pair,
                    available: {
                        ...available,
                        configBytes: Buffer.from('{}'),
                    },
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects unsupported publisher registry', async () => {
        const lookup = publisherLookup();

        expect(
            await resolveLinuxServerPackageChanges(
                {
                    ...pair,
                    installed: {
                        ...installed,
                        identity: {
                            ...installed.identity,
                            registry: 'https://example.org/v2',
                        },
                    },
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('rejects unsupported platform', async () => {
        const lookup = publisherLookup();

        expect(
            await resolveLinuxServerPackageChanges(
                {
                    ...pair,
                    installed: {
                        ...installed,
                        identity: {
                            ...installed.identity,
                            architecture: 'arm64',
                        },
                    },
                },
                versions,
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test.each([
        Buffer.alloc(0),
        Buffer.alloc(1048577),
        Buffer.from([0xff]),
        Buffer.from('invalid inventory'),
    ])('rejects malformed or oversized inventory %#', async (raw) => {
        expect(
            await resolveLinuxServerPackageChanges(
                pair,
                versions,
                async () => raw,
            ),
        ).toBeUndefined();
    });

    test('preserves coexisting versions in complete publisher inventories', async () => {
        const result = await resolveLinuxServerPackageChanges(
            pair,
            versions,
            async (url) =>
                Buffer.from(
                    'library 1 dotnet\nlibrary 2 dotnet\n' +
                        (url.includes(oldRevision)
                            ? 'openssl 1 apk'
                            : 'openssl 2 apk'),
                ),
        );

        expect(result?.installedPackageCount).toBe(2);
        expect(result?.changes).toEqual([
            { package: 'openssl', type: 'apk', before: '1', after: '2' },
        ]);
    });

    test('reports safe inventory failures without exposing exception text', async () => {
        const failure = jest.fn();

        expect(
            await resolveLinuxServerPackageChanges(
                pair,
                versions,
                async () => {
                    throw new Error('private exception details');
                },
                failure,
            ),
        ).toBeUndefined();
        expect(failure).toHaveBeenCalledWith(
            'Installed publisher inventory lookup failed',
        );
    });

    test('handles publisher request failure without classification', async () => {
        expect(
            await resolveLinuxServerPackageChanges(pair, versions, async () => {
                throw new Error('Rate limited');
            }),
        ).toBeUndefined();
    });
});
