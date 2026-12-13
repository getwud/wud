import { createHash } from 'node:crypto';
import type { VerifiedImageEvidence } from './versionEvidenceRegistry';
import type {
    PackageChange,
    UpdateClassification,
} from './updateClassification';
import { sbomKey } from './updateClassification';
import {
    apkVersion,
    assessAlpineChanges,
    baseMaterial,
    enrichClassification,
    findInheritedBase,
    inheritedPrefix,
    securityPackageIdentity,
    securityPairs,
} from './updateClassificationEnrichment';
import type { SecurityEvidence } from './updateClassificationEnrichment';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const hash = (raw: Buffer) =>
    `sha256:${createHash('sha256').update(raw).digest('hex')}`;

const registry = 'https://ghcr.io/v2';
const baseRepo = 'linuxserver/baseimage-alpine';
const finalRepo = 'linuxserver/example';

function image(
    repository: string,
    compressed: string[],
    uncompressed: string[],
): VerifiedImageEvidence {
    const configBytes = Buffer.from(
        JSON.stringify({
            os: 'linux',
            architecture: 'amd64',
            rootfs: {
                type: 'layers',
                diff_ids: uncompressed,
            },
        }),
    );

    const config = hash(configBytes);

    const manifestBytes = Buffer.from(
        JSON.stringify({
            schemaVersion: 2,
            mediaType: 'application/vnd.oci.image.manifest.v1+json',
            config: { digest: config },
            layers: compressed.map((digest) => ({
                digest,
                mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
                size: 10,
            })),
        }),
    );

    return {
        identity: {
            registry,
            repository,
            os: 'linux',
            architecture: 'amd64',
            manifest: hash(manifestBytes),
            config,
        },
        configBytes,
        manifestBytes,
    };
}

const base = image(baseRepo, [sha('1')], [sha('a')]);

const final = image(finalRepo, [sha('1'), sha('2')], [sha('a'), sha('b')]);

const candidate = image(finalRepo, [sha('3'), sha('4')], [sha('c'), sha('d')]);

const pair = {
    installed: final,
    available: candidate,
    installedReference: final.identity.manifest,
    availableReference: candidate.identity.manifest,
    installedImageId: final.identity.config,
};

const material = {
    uri: 'pkg:docker/ghcr.io/linuxserver/baseimage-alpine@latest?platform=linux%2Famd64',
    digest: {
        sha256: base.identity.manifest.slice(7),
    },
};

const expected = `ghcr.io/${baseRepo}`;

const signal = new AbortController().signal;

describe('Inherited runtime base proof', () => {
    test('normalizes an immutable publisher material', () => {
        expect(baseMaterial(material)).toEqual({
            repository: expected,
            reference: base.identity.manifest,
        });
    });

    test('rejects incompatible platforms', () => {
        expect(
            baseMaterial({
                ...material,
                uri: material.uri.replace('amd64', 'arm64'),
            }),
        ).toBeUndefined();
    });

    test('rejects mutable-only materials', () => {
        expect(
            baseMaterial({
                ...material,
                digest: {},
            }),
        ).toBeUndefined();
    });

    test('requires a strict nonempty inherited prefix', () => {
        expect(inheritedPrefix([sha('1')], [sha('1'), sha('2')])).toBe(true);

        expect(inheritedPrefix([sha('1')], [sha('1')])).toBe(false);

        expect(inheritedPrefix([], [sha('1')])).toBe(false);
    });

    test('verifies both compressed and uncompressed layers', async () => {
        const lookup = jest.fn(async () => base);

        expect(
            await findInheritedBase(
                final,
                [material],
                expected,
                lookup,
                signal,
            ),
        ).toEqual({
            manifest: base.identity.manifest,
            diffIds: [sha('a')],
        });

        expect(lookup).toHaveBeenCalledWith(
            registry,
            baseRepo,
            base.identity.manifest,
            signal,
        );
    });

    test('rejects mismatched uncompressed prefix', async () => {
        const wrong = image(baseRepo, [sha('1')], [sha('f')]);

        await expect(
            findInheritedBase(
                final,
                [material],
                expected,
                async () => wrong,
                signal,
            ),
        ).rejects.toThrow();
    });

    test('rejects unrelated base repository', async () => {
        await expect(
            findInheritedBase(
                final,
                [material],
                expected,
                async () => ({
                    ...base,
                    identity: {
                        ...base.identity,
                        repository: 'other/base',
                    },
                }),
                signal,
            ),
        ).rejects.toThrow();
    });

    test('rejects tampered base config', async () => {
        await expect(
            findInheritedBase(
                final,
                [material],
                expected,
                async () => ({
                    ...base,
                    configBytes: Buffer.from('{}'),
                }),
                signal,
            ),
        ).rejects.toThrow();
    });

    test('rejects ambiguous matching base inputs', async () => {
        await expect(
            findInheritedBase(
                final,
                [
                    material,
                    {
                        ...material,
                        digest: { sha256: 'f'.repeat(64) },
                    },
                ],
                expected,
                async () => base,
                signal,
            ),
        ).rejects.toThrow();
    });
});

const oldVersion = '3.5.9-r1';
const newVersion = '3.5.10-r0';
const cve = 'CVE-2026-12345';
const advisory = `ALPINE-${cve}`;

const qualifiers = 'arch=x86_64&distro=alpine-3.24.1&upstream=openssl';

const key = sbomKey('apk', 'alpine/libssl3', qualifiers, '');

const before = new Map([[key, new Set([oldVersion])]]);

const after = new Map([[key, new Set([newVersion])]]);

const changes: PackageChange[] = [
    {
        package: 'libssl3',
        type: 'apk',
        before: oldVersion,
        after: newVersion,
    },
];

function securityLookup(
    options: {
        stillAffected?: boolean;
        officialMissing?: boolean;
        wrongEcosystem?: boolean;
        wrongFixedVersion?: boolean;
        wrongBranch?: boolean;
        repeatedPage?: boolean;
        offline?: boolean;
    } = {},
) {
    return jest.fn(
        async (url: string, body: Record<string, unknown> | undefined) => {
            if (options.offline) {
                throw new Error('Offline');
            }

            if (url.startsWith('https://secdb.alpinelinux.org/')) {
                return {
                    distroversion: options.wrongBranch ? 'v3.23' : 'v3.24',
                    packages: [
                        {
                            pkg: {
                                name: 'openssl',
                                secfixes: {
                                    [newVersion]: options.officialMissing
                                        ? []
                                        : [cve],
                                },
                            },
                        },
                    ],
                };
            }

            if (options.repeatedPage) {
                return {
                    vulns: [],
                    next_page_token: 'repeated',
                };
            }

            if (body?.version === newVersion && !options.stillAffected) {
                return {};
            }

            return {
                vulns: [
                    {
                        id: advisory,
                        aliases: [cve],
                        affected: [
                            {
                                package: {
                                    name: 'openssl',
                                    ecosystem: options.wrongEcosystem
                                        ? 'Alpine:v3.23'
                                        : 'Alpine:v3.24',
                                },
                                ranges: [
                                    {
                                        type: 'ECOSYSTEM',
                                        events: [
                                            { introduced: '0' },
                                            {
                                                fixed: options.wrongFixedVersion
                                                    ? '3.5.11-r0'
                                                    : newVersion,
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                ],
            };
        },
    );
}

describe('Exact Alpine security evidence', () => {
    test('parses restricted native APK versions', () => {
        expect(apkVersion(newVersion)).toEqual([3, 5, 10, 0]);
    });

    test.each(['03.5.10-r0', '3.5.10_rc1-r0', '3.5.10', '3.5-r0', '3x5x10-r0'])(
        'rejects unsupported APK format %s',
        (value) => {
            expect(apkVersion(value)).toBeUndefined();
        },
    );

    test('binds architecture, distro and upstream origin', () => {
        expect(securityPackageIdentity(key)).toEqual({
            branch: 'v3.24',
            origin: 'openssl',
            binary: 'libssl3',
        });
    });

    test('rejects wrong package architecture', () => {
        expect(
            securityPackageIdentity(key.replace('x86_64', 'aarch64')),
        ).toBeUndefined();
    });

    test('rejects ambiguous package versions', () => {
        const ambiguous = new Map([[key, new Set([oldVersion, newVersion])]]);

        expect(securityPairs(changes, ambiguous, after).pairs).toEqual([]);
    });

    test('deduplicates binary packages by source origin', () => {
        const extraKey = sbomKey('apk', 'alpine/libcrypto3', qualifiers, '');

        const result = securityPairs(
            [
                ...changes,
                {
                    ...changes[0],
                    package: 'libcrypto3',
                },
            ],
            new Map([...before, [extraKey, new Set([oldVersion])]]),
            new Map([...after, [extraKey, new Set([newVersion])]]),
        );

        expect(result.pairs).toHaveLength(1);

        expect(result.pairs[0].binaries.size).toBe(2);
    });

    test('corroborates exact fixed versions and CVE identities', async () => {
        const lookup = securityLookup();

        const result = await assessAlpineChanges(
            changes,
            before,
            after,
            lookup,
        );

        expect(result.status).toBe('confirmed');
        expect(result.count).toBe(1);
        expect(result.assessed).toBe(1);

        expect(result.fixes[0]).toEqual({
            cve,
            package: 'openssl',
            binaryPackages: ['libssl3'],
            ecosystem: 'Alpine:v3.24',
            before: oldVersion,
            after: newVersion,
            fixed: newVersion,
            advisory,
            url: `https://osv.dev/vulnerability/${advisory}`,
        });

        expect(lookup).toHaveBeenCalledTimes(4);
    });

    test.each([
        { stillAffected: true },
        { officialMissing: true },
        { wrongEcosystem: true },
        { wrongFixedVersion: true },
    ])('does not claim uncorroborated fixes %j', async (options) => {
        const result = await assessAlpineChanges(
            changes,
            before,
            after,
            securityLookup(options),
        );

        expect(result.count).toBe(0);
        expect(result.status).toBe('no_matches');
    });

    test.each([
        { wrongBranch: true },
        { repeatedPage: true },
        { offline: true },
    ])('retains incomplete security assessment %j', async (options) => {
        const result = await assessAlpineChanges(
            changes,
            before,
            after,
            securityLookup(options),
        );

        expect(result.count).toBe(0);
        expect(result.status).toBe('incomplete');
    });

    test('skips unsupported changes without requests', async () => {
        const lookup = securityLookup();

        const result = await assessAlpineChanges(
            [
                {
                    ...changes[0],
                    before: 'unsupported-version',
                },
            ],
            before,
            after,
            lookup,
        );

        expect(result.status).toBe('incomplete');
        expect(lookup).not.toHaveBeenCalled();
    });
});

describe('Classification enrichment', () => {
    const primary: UpdateClassification = {
        classification: 'dependency_update',
        meaningful: true,
        reason: 'Verified package changes',
        applicationChanged: false,
        changes,
    };

    test('keeps base-only changes unverified', () => {
        const result = enrichClassification(
            pair,
            {
                ...primary,
                classification: 'unverified',
                meaningful: null,
                changes: [],
            },
            {
                installed: final.identity,
                available: candidate.identity,
                repository: expected,
                installedManifest: base.identity.manifest,
                availableManifest: sha('f'),
                installedInheritedLayers: 1,
                availableInheritedLayers: 1,
                changed: true,
            },
        );

        expect(result.meaningful).toBeNull();
        expect(result.baseEvidence?.changed).toBe(true);
        expect(result.classification).toBe('unverified');
    });

    test('preserves primary package evidence with confirmed security fixes', async () => {
        const assessment = await assessAlpineChanges(
            changes,
            before,
            after,
            securityLookup(),
        );

        const security: SecurityEvidence = {
            ...assessment,
            installed: final.identity,
            available: candidate.identity,
        };

        const result = enrichClassification(pair, primary, undefined, security);

        expect(result.classification).toBe('security_update');

        expect(result.primaryClassification).toBe('dependency_update');

        expect(result.changes).toEqual(changes);
        expect(result.securityEvidence?.count).toBe(1);
    });

    test('retains primary classification after failed security lookup', async () => {
        const assessment = await assessAlpineChanges(
            changes,
            before,
            after,
            securityLookup({ offline: true }),
        );

        const result = enrichClassification(pair, primary, undefined, {
            ...assessment,
            installed: final.identity,
            available: candidate.identity,
        });

        expect(result.classification).toBe('dependency_update');

        expect(result.securityEvidence?.status).toBe('incomplete');
    });

    test('rejects stale security evidence', async () => {
        const assessment = await assessAlpineChanges(
            changes,
            before,
            after,
            securityLookup(),
        );

        const result = enrichClassification(pair, primary, undefined, {
            ...assessment,
            installed: final.identity,
            available: {
                ...candidate.identity,
                manifest: sha('f'),
            },
        });

        expect(result.classification).toBe('dependency_update');

        expect(result.securityEvidence).toBeUndefined();
    });
});

describe('Failed Alpine database regression', () => {
    test.each(['main', 'community'])(
        'does not repeatedly request a failed %s database within an assessment',
        async (repository) => {
            const secondKey = key
                .replace('libssl3', 'libffi')
                .replace('openssl', 'libffi');

            expect(securityPackageIdentity(secondKey)).toEqual({
                branch: 'v3.24',
                origin: 'libffi',
                binary: 'libffi',
            });

            const combinedChanges = [
                ...changes,
                {
                    ...changes[0],
                    package: 'libffi',
                },
            ];

            const combinedBefore = new Map([
                ...before,
                [secondKey, new Set([oldVersion])],
            ]);

            const combinedAfter = new Map([
                ...after,
                [secondKey, new Set([newVersion])],
            ]);

            expect(
                securityPairs(combinedChanges, combinedBefore, combinedAfter)
                    .pairs,
            ).toHaveLength(2);

            const healthyLookup = securityLookup();

            type Lookup = Parameters<typeof assessAlpineChanges>[3];

            const lookup = jest.fn(async (...args: Parameters<Lookup>) => {
                if (args[0].endsWith(`/${repository}.json`)) {
                    throw new Error('Simulated database outage');
                }

                return healthyLookup(args[0], args[1]);
            });

            const assess = () =>
                assessAlpineChanges(
                    combinedChanges,
                    combinedBefore,
                    combinedAfter,
                    lookup,
                );

            const result = await assess();

            expect(result).toEqual({
                status: 'incomplete',
                fixes: [],
                count: 0,
                assessed: 0,
                incomplete: 2,
            });

            const requestsPerAssessment = repository === 'main' ? 1 : 2;

            expect(lookup).toHaveBeenCalledTimes(requestsPerAssessment);

            expect(
                lookup.mock.calls.every(([url]) =>
                    url.startsWith('https://secdb.alpinelinux.org/'),
                ),
            ).toBe(true);

            // A future assessment must retry the database.
            // The failure is not a permanent negative cache.
            expect(await assess()).toEqual(result);

            expect(lookup).toHaveBeenCalledTimes(requestsPerAssessment * 2);
        },
    );
});
