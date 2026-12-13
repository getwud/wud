import { createHash } from 'node:crypto';
import {
    parseSpdx,
    resolveSpdxPackageChanges,
} from './updateClassificationSpdx';
import { classifyVerifiedPair } from './updateClassification';
import type { VerifiedPublisherRelease } from './updateClassificationRelease';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const digest = (raw: Buffer) =>
    `sha256:${createHash('sha256').update(raw).digest('hex')}`;

const PREDICATE = 'https://spdx.dev/Document';

const INDEX = 'application/vnd.oci.image.index.v1+json';
const MANIFEST = 'application/vnd.oci.image.manifest.v1+json';
const ATTESTATION = 'application/vnd.in-toto+json';

const registry = 'https://registry-1.docker.io/v2';
const repository = 'henrygd/beszel';

function pkg(
    name: string,
    version: string,
    purl = `pkg:apk/${name}@${version}`,
) {
    return {
        name,
        versionInfo: version,
        externalRefs: [
            {
                referenceType: 'purl',
                referenceLocator: purl,
            },
        ],
    };
}

function document(packages: unknown[]) {
    return {
        spdxVersion: 'SPDX-2.3',
        packages,
    };
}

function fixture(
    value: string,
    packages: unknown[],
    options: {
        wrongSubject?: boolean;
        wrongPredicate?: boolean;
        wrongReference?: boolean;
        ambiguous?: boolean;
        wrongSize?: boolean;
        wrongManifestSize?: boolean;
        duplicatePlatform?: boolean;
    } = {},
) {
    const platform = sha(value);

    const evidence: VerifiedImageEvidence = {
        identity: {
            registry,
            repository,
            os: 'linux',
            architecture: 'amd64',
            manifest: platform,
            config: sha(value === '1' ? 'a' : 'b'),
        },
        configBytes: Buffer.alloc(0),
    };

    const statement = Buffer.from(
        JSON.stringify({
            _type: 'https://in-toto.io/Statement/v0.1',
            predicateType: options.wrongPredicate
                ? 'https://example.com/other'
                : PREDICATE,
            subject: [
                {
                    name: 'synthetic-image',
                    digest: {
                        sha256: (options.wrongSubject
                            ? sha('f')
                            : platform
                        ).slice(7),
                    },
                },
            ],
            predicate: document(packages),
        }),
    );

    const blob = digest(statement);

    const layer = {
        mediaType: ATTESTATION,
        digest: blob,
        size: statement.length + (options.wrongSize ? 1 : 0),
        annotations: {
            'in-toto.io/predicate-type': PREDICATE,
        },
    };

    const manifest = Buffer.from(
        JSON.stringify({
            schemaVersion: 2,
            mediaType: MANIFEST,
            layers: options.ambiguous ? [layer, layer] : [layer],
        }),
    );

    const attestation = digest(manifest);

    const platformDescriptor = {
        mediaType: MANIFEST,
        digest: platform,
        size: 100,
        platform: {
            os: 'linux',
            architecture: 'amd64',
        },
    };

    const index = Buffer.from(
        JSON.stringify({
            schemaVersion: 2,
            mediaType: INDEX,
            manifests: [
                platformDescriptor,
                ...(options.duplicatePlatform ? [platformDescriptor] : []),
                {
                    mediaType: MANIFEST,
                    digest: attestation,
                    size: manifest.length + (options.wrongManifestSize ? 1 : 0),
                    platform: {
                        os: 'unknown',
                        architecture: 'unknown',
                    },
                    annotations: {
                        'vnd.docker.reference.type': 'attestation-manifest',
                        'vnd.docker.reference.digest': options.wrongReference
                            ? sha('f')
                            : platform,
                    },
                },
            ],
        }),
    );

    return {
        evidence,
        index: digest(index),
        blob,
        objects: new Map<string, Buffer>([
            [`manifests/${digest(index)}`, index],
            [`manifests/${attestation}`, manifest],
            [`blobs/${blob}`, statement],
        ]),
    };
}

function setup(
    before = fixture('1', [pkg('openssl', '1'), pkg('removed', '1')]),
    after = fixture('2', [pkg('openssl', '2'), pkg('added', '1')]),
) {
    const objects = new Map([...before.objects, ...after.objects]);

    const pair = {
        installed: before.evidence,
        available: after.evidence,
        installedReference: before.index,
        availableReference: after.index,
        installedImageId: before.index,
    };

    const lookup = jest.fn(async (path: string) => {
        const raw = objects.get(path);

        if (!raw) {
            throw new Error('Missing synthetic object');
        }

        return raw;
    });

    return { pair, lookup, objects, before, after };
}

describe('Strict SPDX package identities', () => {
    test('preserves qualifiers and namespace', () => {
        const parsed = parseSpdx(
            document([
                pkg('library', '1', 'pkg:apk/ns/library@1?arch=x86_64'),
                pkg('library', '1', 'pkg:apk/ns/library@1?arch=aarch64'),
            ]),
        );

        expect(parsed.packages.size).toBe(2);
    });

    test('decodes version and skips mismatched references', () => {
        const parsed = parseSpdx(
            document([
                pkg('valid', '1+2', 'pkg:apk/valid@1%2B2'),
                pkg('invalid', '1', 'pkg:apk/invalid@2'),
                pkg('malformed', '1', 'pkg:apk/malformed@%ZZ'),
            ]),
        );

        expect(parsed.packages.size).toBe(1);
        expect(parsed.skipped).toBe(2);
    });

    test('preserves multiple versions as ambiguous', () => {
        const parsed = parseSpdx(
            document([pkg('library', '1'), pkg('library', '2')]),
        );

        expect([...parsed.packages.values()][0].size).toBe(2);
    });

    test.each([
        {},
        document([]),
        document([{}]),
        { spdxVersion: 'SPDX-3.0', packages: [pkg('a', '1')] },
    ])('rejects unsupported or empty SPDX %#', (data) => {
        expect(() => parseSpdx(data)).toThrow();
    });
});

describe('Immutable SPDX evidence', () => {
    test('verifies complete digest chain and positive package changes', async () => {
        const { pair, lookup } = setup();

        const proof = await resolveSpdxPackageChanges(pair, lookup);

        expect(proof?.changes).toEqual([
            {
                package: 'openssl',
                type: 'apk',
                before: '1',
                after: '2',
            },
        ]);

        expect(proof?.installedPackageCount).toBe(2);
        expect(proof?.availablePackageCount).toBe(2);
        expect(lookup).toHaveBeenCalledTimes(6);

        expect(
            classifyVerifiedPair({
                ...pair,
                packages: proof,
            }).classification,
        ).toBe('dependency_update');
    });

    test('does not infer removals or upgrades from ambiguous identities', async () => {
        const { pair, lookup } = setup(
            fixture('1', [
                pkg('removed', '1'),
                pkg('ambiguous', '1'),
                pkg('ambiguous', '2'),
            ]),
            fixture('2', [pkg('added', '1'), pkg('ambiguous', '3')]),
        );

        const proof = await resolveSpdxPackageChanges(pair, lookup);

        expect(proof?.changes).toEqual([]);

        expect(
            classifyVerifiedPair({
                ...pair,
                packages: proof,
            }).meaningful,
        ).toBeNull();
    });

    test.each([
        { wrongSubject: true },
        { wrongPredicate: true },
        { wrongReference: true },
        { ambiguous: true },
        { wrongSize: true },
        { wrongManifestSize: true },
        { duplicatePlatform: true },
    ])('rejects invalid attestation chain %j', async (options) => {
        const { pair, lookup } = setup(
            fixture('1', [pkg('openssl', '1')]),
            fixture('2', [pkg('openssl', '2')], options),
        );

        expect(await resolveSpdxPackageChanges(pair, lookup)).toBeUndefined();
    });

    test('rejects tampered blob bytes', async () => {
        const { pair, lookup, objects, after } = setup();

        const path = `blobs/${after.blob}`;
        const tampered = Buffer.from(objects.get(path)!);

        tampered[tampered.length - 1] ^= 1;
        objects.set(path, tampered);

        expect(await resolveSpdxPackageChanges(pair, lookup)).toBeUndefined();
    });

    test('discovers candidate parent but verifies immutable index', async () => {
        const { pair, lookup, objects, after } = setup();

        objects.set(
            'manifests/latest',
            objects.get(`manifests/${after.index}`)!,
        );

        const proof = await resolveSpdxPackageChanges(
            {
                ...pair,
                availableReference: pair.available.identity.manifest,
            },
            lookup,
            'latest',
        );

        expect(proof?.availableIndex).toBe(after.index);

        expect(lookup).toHaveBeenCalledWith(
            `manifests/${after.index}`,
            expect.any(String),
            expect.any(Number),
            expect.any(AbortSignal),
        );
    });

    test('rejects a mutable tag pointing at another platform', async () => {
        const { pair, lookup, objects, before } = setup();

        objects.set(
            'manifests/latest',
            objects.get(`manifests/${before.index}`)!,
        );

        expect(
            await resolveSpdxPackageChanges(
                {
                    ...pair,
                    availableReference: pair.available.identity.manifest,
                },
                lookup,
                'latest',
            ),
        ).toBeUndefined();
    });

    test('does not request evidence from an unsupported publisher', async () => {
        const { pair, lookup } = setup();

        expect(
            await resolveSpdxPackageChanges(
                {
                    ...pair,
                    installed: {
                        ...pair.installed,
                        identity: {
                            ...pair.installed.identity,
                            repository: 'other/example',
                        },
                    },
                },
                lookup,
            ),
        ).toBeUndefined();

        expect(lookup).not.toHaveBeenCalled();
    });

    test('uses installed immutable parent index fallback', async () => {
        const { pair, lookup } = setup();

        const proof = await resolveSpdxPackageChanges(
            {
                ...pair,
                installedReference: pair.installed.identity.manifest,
            },
            lookup,
        );

        expect(proof?.installedIndex).toBe(pair.installedImageId);
    });
});

describe('Combined release and SPDX evidence', () => {
    function releaseProof(
        pair: ReturnType<typeof setup>['pair'],
    ): VerifiedPublisherRelease {
        return {
            provider: 'publisher_release_commit',
            source: 'https://github.com/henrygd/beszel',
            installedImageId: pair.installedImageId,
            installed: {
                identity: pair.installed.identity,
                reference: pair.installedReference,
                version: '1.2.3',
                releaseTag: 'v1.2.3',
                revision: 'a'.repeat(40),
            },
            available: {
                identity: pair.available.identity,
                reference: pair.availableReference,
                version: '1.2.4',
                releaseTag: 'v1.2.4',
                revision: 'b'.repeat(40),
            },
            evidenceUrl: 'https://github.com/henrygd/beszel',
            releaseUrl: 'https://github.com/henrygd/beszel/releases/tag/v1.2.4',
        };
    }

    test('classifies verified published application release', () => {
        const { pair } = setup();

        expect(
            classifyVerifiedPair({
                ...pair,
                publisherRelease: releaseProof(pair),
            }).classification,
        ).toBe('application_update');
    });

    test('combines positive publisher release and dependency evidence', async () => {
        const { pair, lookup } = setup();

        const packages = await resolveSpdxPackageChanges(pair, lookup);

        expect(
            classifyVerifiedPair({
                ...pair,
                packages,
                publisherRelease: releaseProof(pair),
            }).classification,
        ).toBe('application_and_dependency_update');
    });

    test('preserves release proof when optional SPDX evidence is unavailable', () => {
        const { pair } = setup();

        expect(
            classifyVerifiedPair({
                ...pair,
                packages: undefined,
                publisherRelease: releaseProof(pair),
            }).meaningful,
        ).toBe(true);
    });

    test('rejects stale release proof for another candidate', () => {
        const { pair } = setup();
        const proof = releaseProof(pair);

        proof.available.reference = sha('f');

        expect(
            classifyVerifiedPair({
                ...pair,
                publisherRelease: proof,
            }).meaningful,
        ).toBeNull();
    });

    test('rejects release proof with inconsistent release tag', () => {
        const { pair } = setup();
        const proof = releaseProof(pair);

        proof.available.releaseTag = 'v9.9.9';

        expect(
            classifyVerifiedPair({
                ...pair,
                publisherRelease: proof,
            }).meaningful,
        ).toBeNull();
    });
});
