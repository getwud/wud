import { createHash } from 'node:crypto';
import {
    classifyVerifiedPair,
    linuxserverApplicationChanged,
    packageDiff,
    parsePackages,
    sbomDiff,
    sbomKey,
} from './updateClassification';
import type {
    ClassificationInput,
    VerifiedPackageChanges,
} from './updateClassification';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import type { ResolvedVersion } from './versionEvidenceProviders';

const sha = (char: string) => `sha256:${char.repeat(64)}`;

const digest = (raw: Buffer) =>
    `sha256:${createHash('sha256').update(raw).digest('hex')}`;

function evidence(
    version = '1.2.3',
    layers = ['a', 'b'],
    annotation = 'original',
): VerifiedImageEvidence {
    const configBytes = Buffer.from(
        JSON.stringify({
            os: 'linux',
            architecture: 'amd64',
            config: { Labels: { version } },
        }),
    );

    const config = digest(configBytes);

    const manifestBytes = Buffer.from(
        JSON.stringify({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.manifest.v1+json',
            config: { digest: config },
            annotations: { description: annotation },
            layers: layers.map((char) => ({
                digest: sha(char),
                mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
                size: 123,
            })),
        }),
    );

    return {
        identity: {
            registry: 'https://registry.example/v2',
            repository: 'example/application',
            os: 'linux',
            architecture: 'amd64',
            manifest: digest(manifestBytes),
            config,
        },
        configBytes,
        manifestBytes,
    };
}

function pair(
    installed = evidence(),
    available = evidence('1.2.4'),
): ClassificationInput {
    return {
        installed,
        available,
        installedReference: installed.identity.manifest,
        availableReference: available.identity.manifest,
        installedImageId: installed.identity.config,
    };
}

function releases(
    input: ClassificationInput,
    before: string,
    after: string,
): NonNullable<ClassificationInput['releases']> {
    const installed: ResolvedVersion = {
        kind: 'release_alias',
        identity: input.installed.identity,
        reference: input.installedReference,
        installedImageId: input.installedImageId,
        verifiedAt: Date.now(),
        version: before,
        releaseTag: before,
        imageTag: before,
    };

    return {
        installed,
        available: {
            kind: 'release_alias',
            identity: input.available.identity,
            reference: input.availableReference,
            verifiedAt: Date.now(),
            version: after,
            releaseTag: after,
            imageTag: after,
        },
    };
}

function packages(input: ClassificationInput): VerifiedPackageChanges {
    return {
        provider: 'publisher_package_inventory',
        installed: input.installed.identity,
        available: input.available.identity,
        applicationChanged: false,
        changes: packageDiff(
            parsePackages('NAME VERSION TYPE\nexample-lib 1.0 apk'),
            parsePackages('NAME VERSION TYPE\nexample-lib 1.1 apk'),
        ),
    };
}

describe('Publisher package comparison', () => {
    test('compares additions, removals and version changes', () => {
        const before = parsePackages(
            'NAME VERSION TYPE\nalpha 1 apk\nbeta 1 apk\nsame 1 apk',
        );

        const after = parsePackages(
            'NAME VERSION TYPE\nalpha 2 apk\ngamma 1 apk\nsame 1 apk',
        );

        expect(packageDiff(before, after)).toEqual([
            { package: 'alpha', type: 'apk', before: '1', after: '2' },
            { package: 'beta', type: 'apk', before: '1', after: null },
            { package: 'gamma', type: 'apk', before: null, after: '1' },
        ]);
    });

    test.each([
        '',
        'NAME VERSION TYPE',
        'invalid row',
    ])('rejects invalid package inventory: %p', (raw) => {
        expect(() => parsePackages(raw)).toThrow();
    });

    test('accepts publisher duplicate-count annotations without changing identity', () => {
        const before = parsePackages(
            'NAME VERSION TYPE\nexample-library 1 dotnet (+1 duplicate)\nalpha 1 apk',
        );
        const after = parsePackages(
            'NAME VERSION TYPE\nexample-library 1 dotnet (+5 duplicates)\nalpha 2 apk',
        );

        expect(before).toEqual(
            parsePackages('example-library 1 dotnet\nalpha 1 apk'),
        );
        expect(packageDiff(before, after)).toEqual([
            { package: 'alpha', type: 'apk', before: '1', after: '2' },
        ]);
    });

    test.each([
        'alpha 1 dotnet (+0 duplicates)',
        'alpha 1 dotnet (+-1 duplicate)',
        'alpha 1 dotnet (+2 unknown)',
        'alpha 1 dotnet (+2 duplicates) extra',
        'alpha 1 dotnet unexpected data',
    ])('rejects invalid annotated inventory: %p', (raw) => {
        expect(() => parsePackages(raw)).toThrow();
    });

    test('preserves multiple versions and ignores duplicate occurrences', () => {
        const before = parsePackages(
            'library 1 dotnet\nlibrary 2 dotnet\nlibrary 2 dotnet',
        );
        const reordered = parsePackages(
            'library 2 dotnet (+1 duplicate)\nlibrary 1 dotnet',
        );
        const after = parsePackages('library 2 dotnet\nlibrary 3 dotnet');

        expect([...before.values()][0]).toEqual(new Set(['1', '2']));
        expect(packageDiff(before, reordered)).toEqual([]);
        expect(packageDiff(before, after)).toEqual([
            { package: 'library', type: 'dotnet', before: '1', after: null },
            { package: 'library', type: 'dotnet', before: null, after: '3' },
        ]);
    });

    test('rejects oversized inventories', () => {
        expect(() => parsePackages('a'.repeat(1024 * 1024 + 1))).toThrow(
            'too large',
        );
    });

    test('returns no changes for equal inventories', () => {
        const inventory = parsePackages('alpha 1 apk');

        expect(packageDiff(inventory, inventory)).toEqual([]);
    });

    test('uses positive matching SBOM package identities only', () => {
        const matched = sbomKey('apk', 'alpha', 'arch=x86_64', '');
        const missing = sbomKey('apk', 'missing', '', '');
        const ambiguous = sbomKey('apk', 'ambiguous', '', '');
        const added = sbomKey('apk', 'added', '', '');

        const before = new Map([
            [matched, new Set(['1'])],
            [missing, new Set(['1'])],
            [ambiguous, new Set(['1', '2'])],
        ]);

        const after = new Map([
            [matched, new Set(['2'])],
            [ambiguous, new Set(['3'])],
            [added, new Set(['1'])],
        ]);

        expect(sbomDiff(before, after)).toEqual([
            { package: 'alpha', type: 'apk', before: '1', after: '2' },
        ]);
    });

    test.each([
        ['1.2.3-ls1', '1.2.3-ls2', false],
        ['1.2.3-ls1', '1.2.4-ls2', true],
        ['latest', '1.2.4-ls2', null],
        [undefined, '1.2.4-ls2', null],
    ])(
        'compares LinuxServer application versions',
        (before, after, expected) => {
            expect(linuxserverApplicationChanged(before, after)).toBe(expected);
        },
    );
});

describe('Native meaningful update classification', () => {
    test('recognizes an identical immutable platform image', () => {
        const installed = evidence();

        const result = classifyVerifiedPair(pair(installed, installed));

        expect(result.classification).toBe('identical_platform_image');
        expect(result.meaningful).toBe(false);
    });

    test('recognizes different manifests with identical config and ordered layers', () => {
        const input = pair(
            evidence('1.2.3', ['a', 'b'], 'before'),
            evidence('1.2.3', ['a', 'b'], 'after'),
        );

        expect(input.installed.identity.manifest).not.toBe(
            input.available.identity.manifest,
        );

        expect(classifyVerifiedPair(input).meaningful).toBe(false);
    });

    test('does not treat changed layer order as identical', () => {
        const input = pair(
            evidence('1.2.3', ['a', 'b']),
            evidence('1.2.3', ['b', 'a']),
        );

        expect(classifyVerifiedPair(input).meaningful).toBeNull();
    });

    test('rejects tampered manifest evidence', () => {
        const input = pair(
            evidence('1.2.3', ['a'], 'before'),
            evidence('1.2.3', ['a'], 'after'),
        );

        input.available.manifestBytes = input.installed.manifestBytes;

        expect(classifyVerifiedPair(input).meaningful).toBeNull();
    });

    test('does not infer equality from configuration alone', () => {
        const input = pair(evidence('1.2.3', ['a']), evidence('1.2.3', ['b']));

        input.available.manifestBytes = undefined;

        expect(classifyVerifiedPair(input).meaningful).toBeNull();
    });

    test('rejects incompatible platform evidence', () => {
        const input = pair();

        input.available.identity.architecture = 'arm64';

        expect(classifyVerifiedPair(input).classification).toBe('unverified');
    });

    test('rejects mutable references', () => {
        const input = pair();

        input.availableReference = 'latest';

        expect(classifyVerifiedPair(input).meaningful).toBeNull();
    });

    test('classifies verified increasing application releases', () => {
        const input = pair();

        input.releases = releases(input, '1.2.3', '1.2.4');

        expect(classifyVerifiedPair(input).classification).toBe(
            'application_update',
        );
    });

    test('supports four-part publisher releases', () => {
        const input = pair();

        input.releases = releases(input, '4.1.12.1121', '4.1.12.1122');

        expect(classifyVerifiedPair(input).classification).toBe(
            'application_update',
        );
    });

    test.each([
        ['1.2.3', '1.2.3'],
        ['1.2.4', '1.2.3'],
        ['latest', '1.2.4'],
    ])(
        'does not infer an application upgrade from %s to %s',
        (before, after) => {
            const input = pair();

            input.releases = releases(input, before, after);

            expect(classifyVerifiedPair(input).meaningful).toBeNull();
        },
    );

    test('rejects release evidence for a previous candidate', () => {
        const input = pair();

        input.releases = releases(input, '1.2.3', '1.2.4');
        input.availableReference = sha('f');

        expect(classifyVerifiedPair(input).meaningful).toBeNull();
    });

    test('classifies verified publisher package changes', () => {
        const input = pair();

        input.packages = packages(input);

        const result = classifyVerifiedPair(input);

        expect(result.classification).toBe('dependency_update');
        expect(result.meaningful).toBe(true);
        expect(result.changes).toHaveLength(1);
    });

    test('combines verified application and dependency evidence', () => {
        const input = pair();

        input.packages = packages(input);
        input.releases = releases(input, '1.2.3', '1.2.4');

        expect(classifyVerifiedPair(input).classification).toBe(
            'application_and_dependency_update',
        );
    });

    test('combines publisher application and package changes', () => {
        const input = pair();

        input.packages = {
            ...packages(input),
            applicationChanged: true,
        };

        expect(classifyVerifiedPair(input).classification).toBe(
            'application_and_dependency_update',
        );
    });

    test('rejects package evidence belonging to another image', () => {
        const input = pair();

        input.packages = {
            ...packages(input),
            available: evidence('9.9.9').identity,
        };

        expect(classifyVerifiedPair(input).meaningful).toBeNull();
    });

    test('does not infer an identical rebuild from unchanged packages', () => {
        const input = pair();

        input.packages = {
            ...packages(input),
            changes: [],
        };

        const result = classifyVerifiedPair(input);

        expect(result.classification).toBe('unverified');
        expect(result.meaningful).toBeNull();
    });

    test('does not infer functional changes from raw version metadata', () => {
        expect(classifyVerifiedPair(pair()).meaningful).toBeNull();
    });
});
