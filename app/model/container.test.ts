// @ts-nocheck
import * as container from './container';

test('model should be validated when compliant', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',

        linkTemplate: 'https://release-${major}.${minor}.${patch}.acme.com',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: '1.0.0',
                semver: true,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '2.0.0',
        },
    });

    expect(containerValidated.resultChanged.name).toEqual(
        'resultChangedFunction',
    );
    delete containerValidated.resultChanged;

    expect(containerValidated).toStrictEqual({
        id: 'container-123456789',
        status: 'unknown',
        image: {
            architecture: 'arch',
            created: '2021-06-12T05:33:38.440Z',
            digest: {
                watch: false,
                repo: undefined,
            },
            id: 'image-123456789',
            name: 'organization/image',
            os: 'os',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            tag: {
                semver: true,
                value: '1.0.0',
            },
        },
        name: 'test',
        displayName: 'test',
        displayIcon: 'mdi:docker',
        isOfficial: false,
        documentationUrl: 'https://release-1.0.0.acme.com',
        changelogUrl: undefined,
        upstreamUrl: undefined,

        linkTemplate: 'https://release-${major}.${minor}.${patch}.acme.com',
        link: 'https://release-1.0.0.acme.com',
        coolingDownUntil: undefined,
        isCoolingDown: false,
        isSnoozed: false,
        updateAvailable: true,
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
            semverDiff: 'major',
        },
        result: {
            link: 'https://release-2.0.0.acme.com',
            tag: '2.0.0',
        },
        watcher: 'test',
    });
});

test('model should not be validated when invalid', async () => {
    expect(() => {
        container.validate({});
    }).toThrow();
});

test('model should validate and preserve stack property', async () => {
    const containerValidated = container.validate({
        id: 'container-stack-1',
        name: 'test-stack',
        watcher: 'test-watcher',
        stack: 'homelab',
        image: {
            id: 'image-1',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'org/image',
            tag: {
                value: '1.0.0',
                semver: true,
            },
            digest: {
                watch: false,
            },
            architecture: 'amd64',
            os: 'linux',
        },
    });
    expect(containerValidated.stack).toBe('homelab');
});

test('model should flag updateAvailable when tag is different', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: 'x',
                semver: false,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: 'y',
        },
    });
    expect(containerValidated.updateAvailable).toBeTruthy();
});

test('model should not flag updateAvailable when tag is equal', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: 'x',
                semver: false,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: 'x',
        },
    });
    expect(containerValidated.updateAvailable).toBeFalsy();
});

test('model should not flag updateAvailable when result tag is not defined or empty (fixes #1007)', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: '1.0.0',
                semver: true,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {},
    });
    expect(containerValidated.updateAvailable).toBeFalsy();
    expect(containerValidated.updateKind.kind).toBe('unknown');
});

test('model should flag updateAvailable when digest is different', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: 'x',
                semver: false,
            },
            digest: {
                watch: true,
                repo: 'x',
                value: 'x',
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: 'x',
            digest: 'y',
        },
    });
    expect(containerValidated.updateAvailable).toBeTruthy();
});

test('model should flag updateAvailable when created is different', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: 'x',
                semver: false,
            },
            digest: {
                watch: true,
                repo: 'x',
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: 'x',
            created: '2021-06-15T05:33:38.440Z',
        },
    });
    const containerEquals = container.validate({
        ...containerValidated,
    });
    const containerDifferent = container.validate({
        ...containerValidated,
    });
    containerDifferent.result.tag = 'y';
    expect(containerValidated.resultChanged(containerEquals)).toBeFalsy();
    expect(containerValidated.resultChanged(containerDifferent)).toBeTruthy();
});

test('model should support transforms for links', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        transformTags: '^(\\d+\\.\\d+)-.*-(\\d+) => $1.$2',

        linkTemplate: 'https://release-${major}.${minor}.${patch}.acme.com',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: '1.2-foo-3',
                semver: true,
            },
            digest: {},
            architecture: 'arch',
            os: 'os',
        },
        result: {
            tag: '1.2-bar-4',
        },
    });

    expect(containerValidated).toMatchObject({
        link: 'https://release-1.2.3.acme.com',
        result: {
            link: 'https://release-1.2.4.acme.com',
        },
    });
});

test('flatten should be flatten the nested properties with underscores when called', async () => {
    const containerValidated = container.validate({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',

        linkTemplate: 'https://release-${major}.${minor}.${patch}.acme.com',
        image: {
            id: 'image-123456789',
            registry: {
                name: 'hub',
                url: 'https://hub',
            },
            name: 'organization/image',
            tag: {
                value: '1.0.0',
                semver: true,
            },
            digest: {
                watch: false,
                repo: undefined,
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '2.0.0',
        },
    });

    expect(container.flatten(containerValidated)).toEqual({
        id: 'container-123456789',
        status: 'unknown',
        image_architecture: 'arch',
        image_created: '2021-06-12T05:33:38.440Z',
        image_digest_repo: undefined,
        image_digest_watch: false,
        image_id: 'image-123456789',
        image_name: 'organization/image',
        image_os: 'os',
        image_registry_name: 'hub',
        image_registry_url: 'https://hub',
        image_tag_semver: true,
        image_tag_value: '1.0.0',
        is_official: false,
        documentation_url: 'https://release-1.0.0.acme.com',
        changelog_url: undefined,
        upstream_url: undefined,
        is_snoozed: false,
        link: 'https://release-1.0.0.acme.com',

        link_template: 'https://release-${major}.${minor}.${patch}.acme.com',
        name: 'test',
        display_name: 'test',
        display_icon: 'mdi:docker',
        result_link: 'https://release-2.0.0.acme.com',
        result_tag: '2.0.0',
        cooling_down_until: undefined,
        is_cooling_down: false,
        update_available: true,
        update_kind_kind: 'tag',
        update_kind_local_value: '1.0.0',
        update_kind_remote_value: '2.0.0',
        update_kind_semver_diff: 'major',
        watcher: 'test',
    });
});

test('fullName should build an id with watcher name & container name when called', async () => {
    expect(
        container.fullName({
            watcher: 'watcher',
            name: 'container_name',
        }),
    ).toEqual('watcher_container_name');
});

test('getLink should render link templates when called', async () => {
    const { testable_getLink: getLink } = container;
    expect(
        getLink(
            {
                linkTemplate:
                    'https://test-${major}.${minor}.${patch}.acme.com',
                image: {
                    tag: {
                        semver: true,
                    },
                },
            },
            '10.5.2',
        ),
    ).toEqual('https://test-10.5.2.acme.com');
});

test('getLink should render undefined when template is missing', async () => {
    const { testable_getLink: getLink } = container;
    expect(getLink(undefined)).toBeUndefined();
});

test('addUpdateKindProperty should detect major update', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        updateAvailable: true,
        image: {
            tag: {
                value: '1.0.0',
                semver: true,
            },
        },
        result: {
            tag: '2.0.0',
        },
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'tag',
        localValue: '1.0.0',
        remoteValue: '2.0.0',
        semverDiff: 'major',
    });
});

test('addUpdateKindProperty should detect minor update', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        updateAvailable: true,
        image: {
            tag: {
                value: '1.0.0',
                semver: true,
            },
        },
        result: {
            tag: '1.1.0',
        },
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'tag',
        localValue: '1.0.0',
        remoteValue: '1.1.0',
        semverDiff: 'minor',
    });
});

test('addUpdateKindProperty should detect patch update', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        updateAvailable: true,
        image: {
            tag: {
                value: '1.0.0',
                semver: true,
            },
        },
        result: {
            tag: '1.0.1',
        },
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'tag',
        localValue: '1.0.0',
        remoteValue: '1.0.1',
        semverDiff: 'patch',
    });
});

test('addUpdateKindProperty should support transforms', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        transformTags: '^(\\d+\\.\\d+)-.*-(\\d+) => $1.$2',
        updateAvailable: true,
        image: {
            tag: {
                value: '1.2-foo-3',
                semver: true,
            },
        },
        result: {
            tag: '1.2-bar-4',
        },
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'tag',
        localValue: '1.2-foo-3',
        remoteValue: '1.2-bar-4',
        semverDiff: 'patch',
    });
});

test('addUpdateKindProperty should detect prerelease semver update', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        updateAvailable: true,
        image: {
            tag: {
                value: '1.0.0-test1',
                semver: true,
            },
        },
        result: {
            tag: '1.0.0-test2',
        },
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'tag',
        localValue: '1.0.0-test1',
        remoteValue: '1.0.0-test2',
        semverDiff: 'prerelease',
    });
});

test('addUpdateKindProperty should detect digest update', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        updateAvailable: true,
        image: {
            tag: {
                value: 'latest',
                semver: false,
            },
            digest: {
                value: 'sha256:123465789',
            },
        },
        result: {
            tag: 'latest',
            digest: 'sha256:987654321',
        },
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'digest',
        localValue: 'sha256:123465789',
        remoteValue: 'sha256:987654321',
    });
});

test('addUpdateKindProperty should compute semverDiff for digest update when versions present', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;

    const cases = [
        { v1: '1.0.0', v2: '2.0.0', expected: 'major' },
        { v1: '1.0.0', v2: '1.2.0', expected: 'minor' },
        { v1: '1.0.0', v2: '1.0.1', expected: 'patch' },
        { v1: '1.0.0-rc.1', v2: '1.0.0-rc.2', expected: 'prerelease' },
        { v1: '1.0.0', v2: '1.0.0', expected: 'rebuild' },
        { v1: 'v1.0.0', v2: '1.0.0', expected: 'rebuild' },
        { v1: '4.0.13.2932', v2: '4.0.13.2932', expected: 'rebuild' },
        { v1: '4.0.13.2932', v2: '4.0.14.2933', expected: 'patch' },
        { v1: '4.0.13.2932', v2: '4.1.13.2933', expected: 'minor' },
        { v1: '4.0.13.2932', v2: '5.0.13.2933', expected: 'major' },
        { v1: '5.1.4_v2.0.11', v2: '5.1.4_v2.0.11', expected: 'rebuild' },
        { v1: '5.1.4_v2.0.11', v2: '5.1.5_v2.0.12', expected: 'patch' },
        { v1: 'nightly', v2: 'nightly', expected: 'unknown' },
        { v1: 'invalid-alpha', v2: 'invalid-beta', expected: 'unknown' },
    ];

    for (const c of cases) {
        const obj: any = {
            updateAvailable: true,
            image: {
                tag: { value: 'latest', semver: false },
                digest: { value: 'sha256:old' },
                version: c.v1,
            },
            result: {
                tag: 'latest',
                digest: 'sha256:new',
                version: c.v2,
            },
        };
        addUpdateKindProperty(obj);
        expect(obj.updateKind.kind).toBe('digest');
        expect(obj.updateKind.semverDiff).toBe(c.expected);
    }

    // Missing version on one side leaves semverDiff undefined
    const missingOne: any = {
        updateAvailable: true,
        image: {
            tag: { value: 'latest', semver: false },
            digest: { value: 'sha256:old' },
            version: '1.0.0',
        },
        result: {
            tag: 'latest',
            digest: 'sha256:new',
        },
    };
    addUpdateKindProperty(missingOne);
    expect(missingOne.updateKind.kind).toBe('digest');
    expect(missingOne.updateKind.semverDiff).toBeUndefined();
});

test('addUpdateKindProperty should return unknown when no image or result', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {};
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'unknown',
    });
});

test('addUpdateKindProperty should return unknown when no update available', async () => {
    const { testable_addUpdateKindProperty: addUpdateKindProperty } = container;
    const containerObject = {
        image: 'image',
        result: {},
        updateAvailable: false,
    };
    addUpdateKindProperty(containerObject);
    expect(containerObject.updateKind).toEqual({
        kind: 'unknown',
    });
});

describe('multi-arch digest comparison (fixes #1500)', () => {
    const baseContainer = {
        id: 'c-multiarch',
        name: 'immich-server',
        watcher: 'docker',
        image: {
            id: 'img123',
            registry: { name: 'ghcr.public', url: 'https://ghcr.io/v2' },
            name: 'immich-app/immich-server',
            tag: { value: 'release', semver: false },
            architecture: 'amd64',
            os: 'linux',
            created: '2026-10-21T18:18:02.208Z',
        },
    };

    test('updateAvailable should be false when image.digest.value matches result.digest', () => {
        const validated = container.validate({
            ...baseContainer,
            image: {
                ...baseContainer.image,
                digest: {
                    watch: true,
                    repo: 'sha256:index485d546a',
                    value: 'sha256:leaf1ab81816',
                },
            },
            result: {
                tag: 'release',
                digest: 'sha256:leaf1ab81816',
                indexDigest: 'sha256:index485d546a',
            },
        });
        expect(validated.updateAvailable).toBe(false);
        expect(validated.updateKind.kind).toBe('unknown');
    });

    test('updateAvailable should be false when image.digest.repo matches result.indexDigest even if value is index digest', () => {
        const validated = container.validate({
            ...baseContainer,
            image: {
                ...baseContainer.image,
                digest: {
                    watch: true,
                    repo: 'sha256:index485d546a',
                    value: 'sha256:index485d546a',
                },
            },
            result: {
                tag: 'release',
                digest: 'sha256:leaf1ab81816',
                indexDigest: 'sha256:index485d546a',
            },
        });
        expect(validated.updateAvailable).toBe(false);
        expect(validated.updateKind.kind).toBe('unknown');
    });

    test('updateAvailable should be false when image.digest.repo matches result.digest directly', () => {
        const validated = container.validate({
            ...baseContainer,
            image: {
                ...baseContainer.image,
                digest: {
                    watch: true,
                    repo: 'sha256:leaf1ab81816',
                    value: 'sha256:leaf1ab81816',
                },
            },
            result: {
                tag: 'release',
                digest: 'sha256:leaf1ab81816',
            },
        });
        expect(validated.updateAvailable).toBe(false);
        expect(validated.updateKind.kind).toBe('unknown');
    });

    test('updateAvailable should be true when image digest does not match remote digest or indexDigest', () => {
        const validated = container.validate({
            ...baseContainer,
            image: {
                ...baseContainer.image,
                digest: {
                    watch: true,
                    repo: 'sha256:oldIndex',
                    value: 'sha256:oldIndex',
                },
            },
            result: {
                tag: 'release',
                digest: 'sha256:newLeaf',
                indexDigest: 'sha256:newIndex',
            },
        });
        expect(validated.updateAvailable).toBe(true);
        expect(validated.updateKind).toEqual({
            kind: 'digest',
            localValue: 'sha256:oldIndex',
            remoteValue: 'sha256:newLeaf',
        });
    });
});

describe('snooze functionality', () => {
    const baseContainer = {
        id: 'c1',
        name: 'test-app',
        watcher: 'docker',
        image: {
            id: 'img1',
            registry: { name: 'hub', url: 'https://hub' },
            name: 'test-app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        result: {
            tag: '2.0.0',
        },
    };

    test('should mark updateAvailable=false and isSnoozed=true when snoozed indefinitely', () => {
        const validated = container.validate({
            ...baseContainer,
            snoozedVersion: '2.0.0',
        });
        expect(validated.isSnoozed).toBe(true);
        expect(validated.updateAvailable).toBe(false);
    });

    test('should mark updateAvailable=false and isSnoozed=true when snoozed until a future time', () => {
        const validated = container.validate({
            ...baseContainer,
            snoozedVersion: '2.0.0',
            snoozedUntil: Date.now() + 100000,
        });
        expect(validated.isSnoozed).toBe(true);
        expect(validated.updateAvailable).toBe(false);
    });

    test('should mark updateAvailable=true and isSnoozed=false when snooze has expired', () => {
        const validated = container.validate({
            ...baseContainer,
            snoozedVersion: '2.0.0',
            snoozedUntil: Date.now() - 1000,
        });
        expect(validated.isSnoozed).toBe(false);
        expect(validated.updateAvailable).toBe(true);
    });

    test('should mark updateAvailable=true and isSnoozed=false when a newer version appears', () => {
        const validated = container.validate({
            ...baseContainer,
            snoozedVersion: '1.5.0', // older snooze
            result: { tag: '2.0.0' },
        });
        expect(validated.isSnoozed).toBe(false);
        expect(validated.updateAvailable).toBe(true);
    });

    test('should support snoozing by digest', () => {
        const digestContainer = {
            id: 'c2',
            name: 'digest-app',
            watcher: 'docker',
            image: {
                id: 'img2',
                registry: { name: 'hub', url: 'https://hub' },
                name: 'digest-app',
                tag: { value: 'latest', semver: false },
                digest: { watch: true, value: 'sha256:old' },
                architecture: 'amd64',
                os: 'linux',
            },
            result: {
                digest: 'sha256:new',
            },
            snoozedVersion: 'sha256:new',
        };
        const validated = container.validate(digestContainer);
        expect(validated.isSnoozed).toBe(true);
        expect(validated.updateAvailable).toBe(false);
    });
});

describe('parseDurationMs', () => {
    test('should return undefined for undefined, null, or empty string', () => {
        expect(container.parseDurationMs(undefined)).toBeUndefined();
        expect(container.parseDurationMs(null)).toBeUndefined();
        expect(container.parseDurationMs('')).toBeUndefined();
        expect(container.parseDurationMs('   ')).toBeUndefined();
    });

    test('should parse raw milliseconds as number or string', () => {
        expect(container.parseDurationMs(5000)).toBe(5000);
        expect(container.parseDurationMs('5000')).toBe(5000);
        expect(container.parseDurationMs(0)).toBe(0);
        expect(container.parseDurationMs(-10)).toBeUndefined();
    });

    test('should parse seconds', () => {
        expect(container.parseDurationMs('30s')).toBe(30000);
        expect(container.parseDurationMs('10 sec')).toBe(10000);
        expect(container.parseDurationMs('1 second')).toBe(1000);
        expect(container.parseDurationMs('45 seconds')).toBe(45000);
    });

    test('should parse minutes', () => {
        expect(container.parseDurationMs('10m')).toBe(600000);
        expect(container.parseDurationMs('5 min')).toBe(300000);
        expect(container.parseDurationMs('1 minute')).toBe(60000);
        expect(container.parseDurationMs('2 minutes')).toBe(120000);
    });

    test('should parse hours', () => {
        expect(container.parseDurationMs('24h')).toBe(86400000);
        expect(container.parseDurationMs('2 hr')).toBe(7200000);
        expect(container.parseDurationMs('1 hour')).toBe(3600000);
        expect(container.parseDurationMs('3 hours')).toBe(10800000);
    });

    test('should parse days', () => {
        expect(container.parseDurationMs('3d')).toBe(259200000);
        expect(container.parseDurationMs('1 day')).toBe(86400000);
        expect(container.parseDurationMs('5 days')).toBe(432000000);
    });

    test('should parse weeks', () => {
        expect(container.parseDurationMs('1w')).toBe(604800000);
        expect(container.parseDurationMs('2 weeks')).toBe(1209600000);
    });

    test('should parse fractional values', () => {
        expect(container.parseDurationMs('1.5h')).toBe(5400000);
        expect(container.parseDurationMs('0.5d')).toBe(43200000);
    });

    test('should return undefined for invalid strings', () => {
        expect(container.parseDurationMs('invalid')).toBeUndefined();
        expect(container.parseDurationMs('10xyz')).toBeUndefined();
        expect(container.parseDurationMs('abc10m')).toBeUndefined();
    });
});

describe('cool-down delay logic', () => {
    const baseContainer = {
        id: 'container-delay-test',
        name: 'test-delay',
        watcher: 'local',
        image: {
            id: 'img-1',
            registry: { name: 'hub', url: 'https://hub' },
            name: 'app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
            created: '2023-01-01T00:00:00.000Z',
        },
    };

    test('should hold update in cool-down when remote release is within delay window', () => {
        // Released 1 hour ago, delay is 24h -> cooling down until 23h from now
        const releaseTime = new Date(Date.now() - 3600 * 1000).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '24h',
            result: {
                tag: '2.0.0',
                created: releaseTime,
            },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.updateAvailable).toBe(false);
        expect(validated.updateKind.kind).toBe('unknown');
        expect(validated.coolingDownUntil).toBe(
            new Date(releaseTime).getTime() + 24 * 3600 * 1000,
        );
    });

    test('should mark updateAvailable=true when cool-down period has elapsed', () => {
        // Released 2 days ago, delay is 24h -> cool-down finished yesterday
        const releaseTime = new Date(
            Date.now() - 48 * 3600 * 1000,
        ).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '24h',
            result: {
                tag: '2.0.0',
                created: releaseTime,
            },
        });

        expect(validated.isCoolingDown).toBe(false);
        expect(validated.updateAvailable).toBe(true);
        expect(validated.updateKind.kind).toBe('tag');
        expect(validated.updateKind.semverDiff).toBe('major');
    });

    test('should not be cooling down if no candidate update exists', () => {
        // Same tag and same created date -> no update
        const validated = container.validate({
            ...baseContainer,
            delay: '24h',
            result: {
                tag: '1.0.0',
                created: baseContainer.image.created,
            },
        });

        expect(validated.isCoolingDown).toBe(false);
        expect(validated.updateAvailable).toBe(false);
    });

    test('should not be cooling down if container has no delay', () => {
        const releaseTime = new Date().toISOString();
        const validated = container.validate({
            ...baseContainer,
            result: {
                tag: '2.0.0',
                created: releaseTime,
            },
        });

        expect(validated.coolingDownUntil).toBeUndefined();
        expect(validated.isCoolingDown).toBe(false);
        expect(validated.updateAvailable).toBe(true);
    });

    test('should not be cooling down if result has no created date', () => {
        const validated = container.validate({
            ...baseContainer,
            delay: '24h',
            result: {
                tag: '2.0.0',
            },
        });

        expect(validated.coolingDownUntil).toBeUndefined();
        expect(validated.isCoolingDown).toBe(false);
        expect(validated.updateAvailable).toBe(true);
    });

    test('should handle digest updates with cool-down', () => {
        const releaseTime = new Date(Date.now() - 1000).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '1h',
            image: {
                ...baseContainer.image,
                tag: { value: 'latest', semver: false },
                digest: { watch: true, value: 'sha256:old', repo: 'app' },
            },
            result: {
                tag: 'latest',
                digest: 'sha256:new',
                created: releaseTime,
            },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.updateAvailable).toBe(false);
    });

    test('should allow overriding cool-down to make updateAvailable=true and compute updateKind', () => {
        const releaseTime = new Date(Date.now() - 3600 * 1000).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '24h',
            overrideCooldown: true,
            result: {
                tag: '2.0.0',
                created: releaseTime,
            },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.overrideCooldown).toBe(true);
        expect(validated.updateAvailable).toBe(true);
        expect(validated.updateKind.kind).toBe('tag');
        expect(validated.updateKind.semverDiff).toBe('major');
        expect(validated.updateKind.remoteValue).toBe('2.0.0');
    });

    test('should support dynamically overriding cool-down on an existing container instance', () => {
        const releaseTime = new Date(Date.now() - 3600 * 1000).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '24h',
            result: {
                tag: '2.0.0',
                created: releaseTime,
            },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.updateAvailable).toBe(false);
        expect(validated.updateKind.kind).toBe('unknown');

        validated.overrideCooldown = true;
        expect(validated.updateAvailable).toBe(true);
        expect(validated.updateKind.kind).toBe('tag');
        expect(validated.updateKind.semverDiff).toBe('major');
    });
});

describe('cool-down start point (delayFrom)', () => {
    const baseContainer = {
        id: 'container-delay-from-test',
        name: 'test-delay-from',
        watcher: 'local',
        image: {
            id: 'img-1',
            registry: { name: 'hub', url: 'https://hub' },
            name: 'app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
            created: '2023-01-01T00:00:00.000Z',
        },
    };
    const yearAgo = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString();

    test('should count the delay from detection, not from an old image creation date', () => {
        const detectedAt = new Date(
            Date.now() - 24 * 3600 * 1000,
        ).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '7d',
            delayFrom: 'detected',
            result: { tag: '2.0.0', created: yearAgo, detectedAt },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.updateAvailable).toBe(false);
        expect(validated.coolingDownUntil).toBe(
            new Date(detectedAt).getTime() + 7 * 24 * 3600 * 1000,
        );
    });

    test('should release the update once the delay since detection has elapsed', () => {
        const detectedAt = new Date(
            Date.now() - 8 * 24 * 3600 * 1000,
        ).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '7d',
            delayFrom: 'detected',
            result: { tag: '2.0.0', created: yearAgo, detectedAt },
        });

        expect(validated.isCoolingDown).toBe(false);
        expect(validated.updateAvailable).toBe(true);
    });

    test('should cool down an image without creation date when counting from detection', () => {
        const detectedAt = new Date(Date.now() - 3600 * 1000).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '7d',
            delayFrom: 'detected',
            result: { tag: '2.0.0', detectedAt },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.updateAvailable).toBe(false);
    });

    test('should treat a result not yet detected as detected now', () => {
        const before = Date.now();
        const validated = container.validate({
            ...baseContainer,
            delay: '7d',
            delayFrom: 'detected',
            result: { tag: '2.0.0', created: yearAgo },
        });

        expect(validated.isCoolingDown).toBe(true);
        expect(validated.updateAvailable).toBe(false);
        expect(validated.coolingDownUntil).toBeGreaterThanOrEqual(
            before + 7 * 24 * 3600 * 1000,
        );
    });

    test('should keep counting from the creation date by default', () => {
        const detectedAt = new Date(Date.now() - 3600 * 1000).toISOString();
        const validated = container.validate({
            ...baseContainer,
            delay: '7d',
            result: { tag: '2.0.0', created: yearAgo, detectedAt },
        });

        expect(validated.isCoolingDown).toBe(false);
        expect(validated.updateAvailable).toBe(true);
    });

    test('should reject an unknown delayFrom value', () => {
        expect(() =>
            container.validate({
                ...baseContainer,
                delay: '7d',
                delayFrom: 'published',
                result: { tag: '2.0.0' },
            }),
        ).toThrow();
    });
});

describe('rich container metadata', () => {
    describe('isDockerOfficialImage', () => {
        test('should return false for a locally built image tracking an upstream image (#664)', () => {
            expect(
                container.isDockerOfficialImage({
                    name: 'caddy-porkbun',
                    registry: { name: 'hub', url: 'https://hub' },
                    upstream: {
                        ref: 'caddy',
                        source: 'label',
                        name: 'library/caddy',
                        registry: { name: 'hub', url: 'https://hub' },
                        tag: '2.9.1-alpine',
                    },
                } as any),
            ).toBe(false);
        });

        test('should return true for official docker images', () => {
            expect(
                container.isDockerOfficialImage({
                    name: 'postgres',
                    registry: { name: 'hub', url: 'https://hub' },
                } as any),
            ).toBe(true);

            expect(
                container.isDockerOfficialImage({
                    name: 'library/redis',
                    registry: { name: 'hub', url: 'https://hub' },
                } as any),
            ).toBe(true);

            expect(
                container.isDockerOfficialImage({
                    name: 'nginx',
                    registry: {
                        name: 'docker.io',
                        url: 'https://registry-1.docker.io/v2',
                    },
                } as any),
            ).toBe(true);
        });

        test('should return false for community and third-party registry images', () => {
            expect(
                container.isDockerOfficialImage({
                    name: 'linuxserver/plex',
                    registry: { name: 'hub', url: 'https://hub' },
                } as any),
            ).toBe(false);

            expect(
                container.isDockerOfficialImage({
                    name: 'app',
                    registry: { name: 'custom', url: 'http://myreg:5000' },
                } as any),
            ).toBe(false);

            expect(
                container.isDockerOfficialImage({
                    name: 'org/repo',
                    registry: { name: 'ghcr', url: 'https://ghcr.io' },
                } as any),
            ).toBe(false);
        });

        test('should safely handle missing or malformed image data', () => {
            expect(container.isDockerOfficialImage(undefined as any)).toBe(
                false,
            );
            expect(container.isDockerOfficialImage({} as any)).toBe(false);
            expect(
                container.isDockerOfficialImage({
                    name: '',
                    registry: { name: 'hub', url: 'https://hub' },
                } as any),
            ).toBe(false);
            expect(
                container.isDockerOfficialImage({
                    name: 'library/',
                    registry: { name: 'hub', url: 'https://hub' },
                } as any),
            ).toBe(false);
            expect(
                container.isDockerOfficialImage({
                    name: 'library/nested/repo',
                    registry: { name: 'hub', url: 'https://hub' },
                } as any),
            ).toBe(false);
        });
    });

    describe('resolveContainerMetadata & precedence', () => {
        const createBase = () => ({
            id: 'c-1',
            name: 'my-app',
            watcher: 'w',
            image: {
                id: 'img-1',
                name: 'library/redis',
                registry: { name: 'hub', url: 'https://hub' },
                tag: { value: '7.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
        });

        test('should resolve default documentationUrl for official images when no labels or remote metadata exist', () => {
            const raw = createBase();
            const validated = container.validate(raw);

            expect(validated.isOfficial).toBe(true);
            expect(validated.documentationUrl).toBe(
                'https://hub.docker.com/_/redis',
            );
            expect(validated.changelogUrl).toBeUndefined();
            expect(validated.upstreamUrl).toBeUndefined();
            // Backward-compatibility: link points to documentationUrl
            expect(validated.link).toBe('https://hub.docker.com/_/redis');
        });

        test('should prioritize explicit container labels over defaults', () => {
            const raw = {
                ...createBase(),
                labels: {
                    'wud.link.changelog':
                        'https://github.com/redis/redis/releases',
                    'wud.link.upstream': 'https://github.com/redis/redis',
                    'wud.link.doc': 'https://redis.io/docs/',
                },
            };

            const resolved = container.resolveContainerMetadata(raw as any);

            expect(resolved.changelogUrl).toBe(
                'https://github.com/redis/redis/releases',
            );
            expect(resolved.upstreamUrl).toBe('https://github.com/redis/redis');
            expect(resolved.documentationUrl).toBe('https://redis.io/docs/');
            expect(resolved.link).toBe('https://redis.io/docs/');
            expect(resolved.isOfficial).toBe(true);
        });

        test('should support canonical getwud.app/ and alias label prefixes', () => {
            const raw = {
                ...createBase(),
                labels: {
                    'getwud.app/link.changelog':
                        'https://canonical.com/changelog',
                    'wud/link.upstream': 'https://alias.com/upstream',
                    'wud.getwud.io/link.doc': 'https://legacy.com/doc',
                },
            };

            const resolved = container.resolveContainerMetadata(raw as any);

            expect(resolved.changelogUrl).toBe(
                'https://canonical.com/changelog',
            );
            expect(resolved.upstreamUrl).toBe('https://alias.com/upstream');
            expect(resolved.documentationUrl).toBe('https://legacy.com/doc');
            expect(resolved.link).toBe('https://legacy.com/doc');
        });

        test('should interpolate variables in templated link labels', () => {
            const raw = {
                ...createBase(),
                labels: {
                    'wud.link.changelog':
                        'https://github.com/redis/redis/releases/tag/${major}.${minor}',
                    'wud.link.doc': 'https://docs.my-app.org/v/${major}',
                },
            };

            const resolved = container.resolveContainerMetadata(raw as any);

            expect(resolved.changelogUrl).toBe(
                'https://github.com/redis/redis/releases/tag/7.0',
            );
            expect(resolved.documentationUrl).toBe(
                'https://docs.my-app.org/v/7',
            );
        });

        test('should fall back to upstreamUrl when documentationUrl is not set', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    name: 'my-org/custom-app',
                },
                labels: {
                    'wud.link.upstream': 'https://github.com/my-org/custom-app',
                },
            };

            const resolved = container.resolveContainerMetadata(raw as any);

            expect(resolved.isOfficial).toBe(false);
            expect(resolved.documentationUrl).toBeUndefined();
            expect(resolved.upstreamUrl).toBe(
                'https://github.com/my-org/custom-app',
            );
            expect(resolved.link).toBe('https://github.com/my-org/custom-app');
        });

        test('should preserve existing container.link if documentationUrl and upstreamUrl are absent', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    name: 'my-org/custom-app',
                },
                link: 'https://legacy-link.com',
            };

            const resolved = container.resolveContainerMetadata(raw as any);

            expect(resolved.link).toBe('https://legacy-link.com');
        });

        test('should ignore invalid documentationUrl and not fail validation when documentationUrl is not a valid URI', () => {
            const raw = {
                ...createBase(),
                documentationUrl: 'not-a-valid-uri',
            };

            const validated = container.validate(raw);
            expect(validated.documentationUrl).toBeUndefined();
        });

        test('should allow re-validating a container with linkTemplate multiple times without throwing', () => {
            const raw = {
                ...createBase(),
                linkTemplate: 'https://example.com/${container.name}',
                result: { tag: '2.0.0' },
            };

            const validated1 = container.validate(raw);
            expect(validated1.link).toBe('https://example.com/my-app');

            // Re-validate the already validated container object (simulating store update)
            expect(() => container.validate(validated1)).not.toThrow();
            expect(validated1.link).toBe('https://example.com/my-app');
        });

        test('should resolve container.result.changelogUrl dynamically against container.result.tag', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    tag: { value: '1.0.0', semver: true },
                },
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases/tag/v${major}.${minor}.${patch}',
                },
                result: {
                    tag: '2.3.4',
                },
            };

            const resolved = container.resolveContainerMetadata(raw as any);

            expect(resolved.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v1.0.0',
            );
            expect(resolved.result?.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v2.3.4',
            );
        });

        test('should resolve container.result.changelogUrl properly in two-phase lifecycle (normalize without result, then update with result)', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    tag: { value: '1.0.0', semver: true },
                },
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases/tag/v${major}.${minor}.${patch}',
                    'wud.link.upstream':
                        'https://github.com/org/repo/tree/v${original}',
                    'wud.link.doc': 'https://docs.org.com/v${major}.${minor}',
                },
            };

            // Phase 1: normalization during initial discovery (no result)
            const normalized = container.validate(raw as any);
            expect(normalized.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v1.0.0',
            );
            expect(normalized.upstreamUrl).toBe(
                'https://github.com/org/repo/tree/v1.0.0',
            );
            expect(normalized.documentationUrl).toBe(
                'https://docs.org.com/v1.0',
            );

            // Phase 2: watcher checks update and attaches result
            normalized.result = { tag: '2.3.4' };
            const updated = container.validate(normalized);

            expect(updated.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v1.0.0',
            );
            expect(updated.result?.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v2.3.4',
            );
            expect(updated.upstreamUrl).toBe(
                'https://github.com/org/repo/tree/v1.0.0',
            );
            expect(updated.documentationUrl).toBe('https://docs.org.com/v1.0');
        });

        test('should resolve changelogUrl and result.changelogUrl when template contains ${result.tag}', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    tag: { value: '1.0.0', semver: true },
                },
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases/tag/v${result.tag}',
                },
            };

            // Phase 1: normalization without result
            const normalized = container.validate(raw as any);
            expect(normalized.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v1.0.0',
            );

            // Phase 2: update with result
            normalized.result = { tag: '2.3.4' };
            const updated = container.validate(normalized);
            expect(updated.result?.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v2.3.4',
            );
        });

        test('should preserve raw template when changelogUrl is provided directly without labels', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    tag: { value: '1.0.0', semver: true },
                },
                changelogUrl:
                    'https://github.com/org/repo/releases/tag/v${major}.${minor}.${patch}',
                upstreamUrl: 'https://github.com/org/repo/tree/v${original}',
                documentationUrl: 'https://docs.org.com/v${major}.${minor}',
            };

            // Phase 1: normalization
            const normalized = container.validate(raw as any);
            expect(normalized.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v1.0.0',
            );
            expect(normalized.upstreamUrl).toBe(
                'https://github.com/org/repo/tree/v1.0.0',
            );
            expect(normalized.documentationUrl).toBe(
                'https://docs.org.com/v1.0',
            );

            // Phase 2: update with result
            normalized.result = { tag: '2.5.0' };
            const updated = container.validate(normalized);
            expect(updated.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v1.0.0',
            );
            expect(updated.result?.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v2.5.0',
            );
            expect(updated.upstreamUrl).toBe(
                'https://github.com/org/repo/tree/v1.0.0',
            );
            expect(updated.documentationUrl).toBe('https://docs.org.com/v1.0');
        });

        test('should ignore invalid candidate changelog URL and leave it undefined', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    tag: { value: '1.0.0', semver: true },
                },
                labels: {
                    'wud.link.changelog': 'not-a-valid-uri-${raw}',
                },
                result: {
                    tag: '2.0.0',
                },
            };

            const resolved = container.resolveContainerMetadata(raw as any);
            expect(resolved.changelogUrl).toBeUndefined();
            expect(resolved.result?.changelogUrl).toBeUndefined();
        });

        test('should populate container.result.link with changelogUrl when linkTemplate is not defined (#1501)', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    tag: { value: '1.0.0', semver: true },
                },
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases/tag/v${tag}',
                },
                result: {
                    tag: '2.0.0',
                },
            };

            const validated = container.validate(raw);
            expect(validated.result?.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v2.0.0',
            );
            expect(validated.result?.link).toBe(
                'https://github.com/org/repo/releases/tag/v2.0.0',
            );
        });

        test('should fall back to container.changelogUrl for result.link when result.changelogUrl is absent (#1501)', () => {
            const raw = {
                ...createBase(),
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases',
                },
                result: {
                    digest: 'sha256:1234567890abcdef',
                },
            };

            const validated = container.validate(raw);
            expect(validated.changelogUrl).toBe(
                'https://github.com/org/repo/releases',
            );
            expect(validated.result?.link).toBe(
                'https://github.com/org/repo/releases',
            );
        });

        test('should prioritize linkTemplate over changelogUrl for container.result.link', () => {
            const raw = {
                ...createBase(),
                linkTemplate: 'https://example.com/custom/${result.tag}',
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases/tag/v${tag}',
                },
                result: {
                    tag: '3.0.0',
                },
            };

            const validated = container.validate(raw);
            expect(validated.result?.link).toBe(
                'https://example.com/custom/3.0.0',
            );
            expect(validated.result?.changelogUrl).toBe(
                'https://github.com/org/repo/releases/tag/v3.0.0',
            );
        });

        test('should fall back to changelogUrl when linkTemplate evaluates to empty', () => {
            const raw = {
                ...createBase(),
                linkTemplate: '   ',
                labels: {
                    'wud.link.changelog':
                        'https://github.com/org/repo/releases',
                },
                result: {
                    tag: '2.0.0',
                },
            };

            const validated = container.validate(raw);
            expect(validated.result?.link).toBe(
                'https://github.com/org/repo/releases',
            );
        });

        test('should preserve raw container.result.link when linkTemplate and changelogUrl are absent', () => {
            const raw = {
                ...createBase(),
                result: {
                    tag: '2.0.0',
                    link: 'https://explicit-result-link.com',
                },
            };

            const validated = container.validate(raw);
            expect(validated.result?.link).toBe(
                'https://explicit-result-link.com',
            );
        });

        test('should fall back container.link to changelogUrl when documentationUrl and upstreamUrl are absent (#1501)', () => {
            const raw = {
                ...createBase(),
                image: {
                    ...createBase().image,
                    name: 'custom/image',
                },
                labels: {
                    'wud.link.changelog':
                        'https://github.com/custom/image/releases',
                },
            };

            const validated = container.validate(raw);
            expect(validated.link).toBe(
                'https://github.com/custom/image/releases',
            );
        });
    });

    describe('hasTransitionedOutOfCooldown (#1445)', () => {
        test('should return true when container was checked during cooldown and watcher runs after cooldown expired (real dynamic getters)', () => {
            const now = Date.now();
            // result was created 3 days ago, delay is 2 days => coolingDownUntil was 1 day ago
            const resultCreated = new Date(
                now - 3 * 24 * 3600 * 1000,
            ).toISOString();
            // Container was last checked 2.5 days ago (during cooldown)
            const lastChecked = new Date(
                now - 2.5 * 24 * 3600 * 1000,
            ).toISOString();

            const containerInDb = container.validate({
                id: 'c1',
                name: 'test',
                watcher: 'docker',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
                checkedAt: lastChecked,
            });

            // Verify real dynamic getters evaluate against present time
            expect(containerInDb.isCoolingDown).toBe(false);
            expect(containerInDb.updateAvailable).toBe(true);

            const containerWithResult = container.validate({
                id: 'c1',
                name: 'test',
                watcher: 'docker',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
            });

            expect(containerWithResult.isCoolingDown).toBe(false);
            expect(containerWithResult.updateAvailable).toBe(true);

            expect(
                container.hasTransitionedOutOfCooldown(
                    containerInDb,
                    containerWithResult,
                ),
            ).toBe(true);
        });

        test('should return false on subsequent runs after cooldown has already expired (real dynamic getters)', () => {
            const now = Date.now();
            const resultCreated = new Date(
                now - 3 * 24 * 3600 * 1000,
            ).toISOString();
            // Container was checked 0.5 days ago (after cooldown already expired at now - 1 day)
            const lastChecked = new Date(
                now - 0.5 * 24 * 3600 * 1000,
            ).toISOString();

            const containerInDb = container.validate({
                id: 'c1',
                name: 'test',
                watcher: 'docker',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
                checkedAt: lastChecked,
                persistedUpdateAvailable: true,
            });

            const containerWithResult = container.validate({
                id: 'c1',
                name: 'test',
                watcher: 'docker',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
            });

            expect(
                container.hasTransitionedOutOfCooldown(
                    containerInDb,
                    containerWithResult,
                ),
            ).toBe(false);
        });

        test('should return false when update is still in cooldown on containerWithResult', () => {
            const now = Date.now();
            // result was created 1 hour ago, delay is 2 days => still cooling down
            const resultCreated = new Date(now - 3600 * 1000).toISOString();

            const containerInDb = container.validate({
                id: 'c1',
                name: 'test',
                watcher: 'docker',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
                checkedAt: new Date(now - 1800 * 1000).toISOString(),
            });

            const containerWithResult = container.validate({
                id: 'c1',
                name: 'test',
                watcher: 'docker',
                delay: '2d',
                image: {
                    id: 'img1',
                    name: 'test',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    created: resultCreated,
                },
            });

            expect(containerWithResult.isCoolingDown).toBe(true);
            expect(containerWithResult.updateAvailable).toBe(false);

            expect(
                container.hasTransitionedOutOfCooldown(
                    containerInDb,
                    containerWithResult,
                ),
            ).toBe(false);
        });

        test('should return true with explicit mock properties', () => {
            const containerInDb = {
                id: 'c1',
                isCoolingDown: true,
                updateAvailable: false,
            };
            const containerWithResult = {
                id: 'c1',
                isCoolingDown: false,
                updateAvailable: true,
            };
            expect(
                container.hasTransitionedOutOfCooldown(
                    containerInDb as any,
                    containerWithResult as any,
                ),
            ).toBe(true);
        });

        test('should return false with explicit mock properties when update was already available', () => {
            const containerInDb = {
                id: 'c1',
                isCoolingDown: false,
                updateAvailable: true,
            };
            const containerWithResult = {
                id: 'c1',
                isCoolingDown: false,
                updateAvailable: true,
            };
            expect(
                container.hasTransitionedOutOfCooldown(
                    containerInDb as any,
                    containerWithResult as any,
                ),
            ).toBe(false);
        });
    });

    describe('safeInterpolate and template injection security (GHSA-rrhg-3h69-4fvf)', () => {
        const dummyContext = {
            major: '1',
            minor: '2',
            patch: '3',
            prerelease: 'beta.1',
            version: '1.2.3',
            original: 'v1.2.3-beta.1',
            raw: 'v1.2.3-beta.1',
            transformed: '1.2.3-beta.1',
            image: {
                name: 'my-org/my-app',
                registry: {
                    name: 'hub',
                    url: 'https://hub.docker.com',
                },
                tag: {
                    value: '1.2.3',
                    semver: true,
                },
            },
            container: {
                name: 'my-container',
                watcher: 'docker',
            },
            result: {
                tag: '2.0.0',
            },
        };

        describe('safeInterpolate unit tests', () => {
            test('should interpolate standard variables correctly', () => {
                expect(
                    container.safeInterpolate(
                        'https://github.com/my-org/my-app/releases/tag/v${major}.${minor}.${patch}',
                        dummyContext,
                    ),
                ).toBe('https://github.com/my-org/my-app/releases/tag/v1.2.3');

                expect(
                    container.safeInterpolate(
                        'https://example.com/${image.name}/${version}',
                        dummyContext,
                    ),
                ).toBe('https://example.com/my-org/my-app/1.2.3');

                expect(
                    container.safeInterpolate(
                        'https://hub.docker.com/r/${image.name}/tags?name=${result.tag}',
                        dummyContext,
                    ),
                ).toBe(
                    'https://hub.docker.com/r/my-org/my-app/tags?name=2.0.0',
                );

                expect(
                    container.safeInterpolate(
                        'https://example.com/${container.name}/${container.watcher}',
                        dummyContext,
                    ),
                ).toBe('https://example.com/my-container/docker');
            });

            test('should support padStart and padEnd string modifiers (#1551)', () => {
                expect(
                    container.safeInterpolate(
                        'https://example.com/v${major}.${minor.padStart(2, "0")}.${patch}',
                        dummyContext,
                    ),
                ).toBe('https://example.com/v1.02.3');

                expect(
                    container.safeInterpolate(
                        "https://example.com/v${major}.${minor.padStart(2, '0')}.${patch}",
                        dummyContext,
                    ),
                ).toBe('https://example.com/v1.02.3');

                // Already 2 digits
                expect(
                    container.safeInterpolate('${minor.padStart(2, "0")}', {
                        ...dummyContext,
                        minor: '04',
                    }),
                ).toBe('04');

                // padStart with length 4
                expect(
                    container.safeInterpolate(
                        '${minor.padStart(4, "0")}',
                        dummyContext,
                    ),
                ).toBe('0002');

                // padStart without fill character defaults to space
                expect(
                    container.safeInterpolate(
                        '${minor.padStart(3)}',
                        dummyContext,
                    ),
                ).toBe('  2');

                // padEnd with fill character
                expect(
                    container.safeInterpolate(
                        '${minor.padEnd(3, "0")}',
                        dummyContext,
                    ),
                ).toBe('200');

                // padEnd without fill character
                expect(
                    container.safeInterpolate(
                        '${minor.padEnd(3)}',
                        dummyContext,
                    ),
                ).toBe('2  ');
            });

            test('should reject unauthorized methods or malformed arguments in safeInterpolate (#1551)', () => {
                // Unauthorized method
                expect(() =>
                    container.safeInterpolate(
                        '${minor.slice(0, 1)}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Unauthorized method toString
                expect(() =>
                    container.safeInterpolate(
                        '${minor.toString()}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Excessively large pad length (> 99)
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart(100, "0")}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Excessively long fill string (> 10 chars)
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart(2, "0123456789extra")}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Missing required length argument
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart()}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Negative length
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart(-1)}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Unquoted fill argument
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart(2, 0)}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Too many arguments
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart(2, "0", "extra")}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Chained method calls
                expect(() =>
                    container.safeInterpolate(
                        '${minor.padStart(2, "0").padEnd(3, "0")}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);
            });

            test('should resolve null, undefined, objects and functions to empty string', () => {
                const contextWithComplex = {
                    ...dummyContext,
                    image: {
                        ...dummyContext.image,
                        nullProp: null,
                        undefinedProp: undefined,
                        funcProp: () => 'malicious',
                    },
                };

                // Non-primitive: image itself or nested object resolves to ''
                expect(
                    container.safeInterpolate(
                        'https://example.com/${image}',
                        contextWithComplex,
                    ),
                ).toBe('https://example.com/');

                // Null property resolves to ''
                expect(
                    container.safeInterpolate(
                        'https://example.com/${image.nullProp}',
                        contextWithComplex,
                    ),
                ).toBe('https://example.com/');

                // Undefined property resolves to ''
                expect(
                    container.safeInterpolate(
                        'https://example.com/${image.undefinedProp}',
                        contextWithComplex,
                    ),
                ).toBe('https://example.com/');

                // Non-existent property resolves to ''
                expect(
                    container.safeInterpolate(
                        'https://example.com/${image.nonExistent}',
                        contextWithComplex,
                    ),
                ).toBe('https://example.com/');

                // Function property resolves to ''
                expect(
                    container.safeInterpolate(
                        'https://example.com/${image.funcProp}',
                        contextWithComplex,
                    ),
                ).toBe('https://example.com/');
            });

            test('should throw on syntax errors in template expressions', () => {
                // Function call / IIFE
                expect(() =>
                    container.safeInterpolate(
                        '${(() => { return 1; })()}',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Arithmetic expression
                expect(() =>
                    container.safeInterpolate('${1+1}', dummyContext),
                ).toThrow(/Syntax violation/);

                // Invalid characters / spaces / quotes
                expect(() =>
                    container.safeInterpolate(
                        "${process.mainModule.require('child_process')}",
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);

                // Empty expression
                expect(() =>
                    container.safeInterpolate('https://${}.com', dummyContext),
                ).toThrow(/Syntax violation/);

                // Unclosed expression
                expect(() =>
                    container.safeInterpolate(
                        'https://example.com/${major',
                        dummyContext,
                    ),
                ).toThrow(/Syntax violation/);
            });

            test('should throw on forbidden property access (prototype pollution)', () => {
                expect(() =>
                    container.safeInterpolate('${__proto__}', dummyContext),
                ).toThrow();

                expect(() =>
                    container.safeInterpolate(
                        '${container.__proto__.polluted}',
                        dummyContext,
                    ),
                ).toThrow(/Forbidden property access/);

                expect(() =>
                    container.safeInterpolate(
                        '${image.constructor.name}',
                        dummyContext,
                    ),
                ).toThrow(/Forbidden property access/);

                expect(() =>
                    container.safeInterpolate(
                        '${result.prototype.foo}',
                        dummyContext,
                    ),
                ).toThrow(/Forbidden property access/);
            });

            test('should throw on unauthorized root variables', () => {
                expect(() =>
                    container.safeInterpolate(
                        '${process.env.SECRET}',
                        dummyContext,
                    ),
                ).toThrow(/Unauthorized root variable: 'process'/);

                expect(() =>
                    container.safeInterpolate(
                        '${global.process}',
                        dummyContext,
                    ),
                ).toThrow(/Unauthorized root variable: 'global'/);

                expect(() =>
                    container.safeInterpolate('${require}', dummyContext),
                ).toThrow(/Unauthorized root variable: 'require'/);

                expect(() =>
                    container.safeInterpolate('${dummyVar}', dummyContext),
                ).toThrow(/Unauthorized root variable: 'dummyVar'/);
            });
        });

        describe('renderLinkTemplate with malicious payloads', () => {
            const testContainer = {
                id: 'c-security-test',
                name: 'sec-app',
                watcher: 'local',
                image: {
                    id: 'img-sec',
                    name: 'org/sec-app',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: { value: '1.2.3', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                },
            } as any;

            test('should not execute code and safely fall back to template string on RCE payload', () => {
                const maliciousTemplates = [
                    '${process.mainModule.require("child_process").execSync("id")}',
                    '${(() => { process.exit(1); })()}',
                    '${1+1}',
                    'https://example.com/${process.env.PATH}',
                    '${global.console.log("hacked")}',
                ];

                for (const payload of maliciousTemplates) {
                    const rendered = container.renderLinkTemplate(
                        payload,
                        testContainer,
                    );
                    expect(rendered).toBe(payload);
                }
            });

            test('should not pollute prototype and safely fall back to template string', () => {
                const payload = "${__proto__.polluted = 'yes'}";
                const rendered = container.renderLinkTemplate(
                    payload,
                    testContainer,
                );
                expect(rendered).toBe(payload);
                expect((Object.prototype as any).polluted).toBeUndefined();
            });

            test('should render valid semver and container variables in renderLinkTemplate', () => {
                const template =
                    'https://release-${version}.acme.com/${image.name}';
                const rendered = container.renderLinkTemplate(
                    template,
                    testContainer,
                );
                expect(rendered).toBe(
                    'https://release-1.2.3.acme.com/org/sec-app',
                );
            });

            test('should preserve leading zeros for CalVer tags in renderLinkTemplate (#1551)', () => {
                const calverContainer = {
                    ...testContainer,
                    image: {
                        ...testContainer.image,
                        tag: {
                            value: '26.04.5.1.1',
                            semver: true,
                        },
                    },
                };

                const template =
                    'https://www.collaboraonline.com/code-${major}-${minor}-release-notes/';
                const rendered = container.renderLinkTemplate(
                    template,
                    calverContainer,
                );
                expect(rendered).toBe(
                    'https://www.collaboraonline.com/code-26-04-release-notes/',
                );
            });

            test('should support padStart in renderLinkTemplate (#1551)', () => {
                const calverContainer = {
                    ...testContainer,
                    image: {
                        ...testContainer.image,
                        tag: {
                            value: '26.4.5',
                            semver: true,
                        },
                    },
                };

                const template =
                    'https://www.collaboraonline.com/code-${major}-${minor.padStart(2, "0")}-release-notes/';
                const rendered = container.renderLinkTemplate(
                    template,
                    calverContainer,
                );
                expect(rendered).toBe(
                    'https://www.collaboraonline.com/code-26-04-release-notes/',
                );
            });

            test('should safely fall back to template string when method call is unauthorized (#1551)', () => {
                const payload = 'https://example.com/${minor.slice(0, 1)}';
                const rendered = container.renderLinkTemplate(
                    payload,
                    testContainer,
                );
                expect(rendered).toBe(payload);
            });
        });
    });
});

describe('upstream image tracking (#664)', () => {
    const baseImage = {
        id: 'image-123456789',
        registry: { name: 'hub', url: 'https://hub' },
        name: 'library/caddy-porkbun',
        tag: { value: '2.9.1', semver: true },
        digest: { watch: false },
        architecture: 'amd64',
        os: 'linux',
    };
    const upstream = {
        ref: 'caddy',
        source: 'label',
        name: 'library/caddy',
        registry: { name: 'hub', url: 'https://hub' },
        tag: '2.9.1',
    };

    test('model should validate and preserve the upstream declaration', () => {
        const containerValidated = container.validate({
            id: 'container-123456789',
            name: 'caddy',
            watcher: 'test',
            image: { ...baseImage, upstream },
            result: { tag: '2.9.2' },
        });
        expect(containerValidated.image.upstream).toEqual(upstream);
        expect(containerValidated.image.name).toBe('library/caddy-porkbun');
        expect(containerValidated.updateAvailable).toBe(true);
        expect(containerValidated.updateKind).toEqual({
            kind: 'tag',
            localValue: '2.9.1',
            remoteValue: '2.9.2',
            semverDiff: 'patch',
        });
    });

    test('model should reject an upstream declaration with an unknown source', () => {
        expect(() =>
            container.validate({
                id: 'container-123456789',
                name: 'caddy',
                watcher: 'test',
                image: {
                    ...baseImage,
                    upstream: { ...upstream, source: 'guess' },
                },
            }),
        ).toThrow();
    });

    test('semver diff should be measured from the upstream baseline tag', () => {
        const containerValidated = container.validate({
            id: 'container-123456789',
            name: 'caddy',
            watcher: 'test',
            image: {
                ...baseImage,
                tag: { value: 'custom', semver: true },
                upstream: { ...upstream, tag: '2.9.1' },
            },
            result: { tag: '2.10.0' },
        });
        expect(containerValidated.updateAvailable).toBe(true);
        expect(containerValidated.updateKind.kind).toBe('tag');
        expect(containerValidated.updateKind.localValue).toBe('custom');
        expect(containerValidated.updateKind.semverDiff).toBe('minor');
    });
});

describe('upstream image tracking (#664)', () => {
    const upstreamContainer = (overrides: any = {}) =>
        container.validate({
            id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
            name: 'caddy',
            watcher: 'test',
            image: {
                id: 'image-123456789',
                registry: { name: 'hub', url: 'https://hub' },
                name: 'library/caddy-porkbun',
                tag: { value: 'custom', semver: true },
                digest: { watch: false, repo: undefined },
                architecture: 'arch',
                os: 'os',
                upstream: {
                    ref: 'caddy:2.9.1-alpine',
                    source: 'label',
                    name: 'library/caddy',
                    registry: { name: 'hub', url: 'https://hub' },
                    tag: '2.9.1-alpine',
                },
            },
            ...overrides,
        });

    test('getBaselineTag returns the upstream tag when tracked', () => {
        expect(container.getBaselineTag(upstreamContainer())).toBe(
            '2.9.1-alpine',
        );
        expect(
            container.getBaselineTag(
                container.validate({
                    id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
                    name: 'nginx',
                    watcher: 'test',
                    image: {
                        id: 'image-123456789',
                        registry: { name: 'hub', url: 'https://hub' },
                        name: 'library/nginx',
                        tag: { value: '1.2.3', semver: true },
                        digest: { watch: false, repo: undefined },
                        architecture: 'arch',
                        os: 'os',
                    },
                }),
            ),
        ).toBe('1.2.3');
    });

    test('no update when the result tag equals the upstream baseline (local tag differs)', () => {
        const validated = upstreamContainer({
            result: { tag: '2.9.1-alpine' },
        });
        expect(validated.updateAvailable).toBe(false);
        expect(validated.updateKind.kind).toBe('unknown');
    });

    test('update kind is measured from the upstream baseline, not the local tag', () => {
        const validated = upstreamContainer({
            result: { tag: '2.9.2-alpine' },
        });
        expect(validated.updateAvailable).toBe(true);
        expect(validated.updateKind.kind).toBe('tag');
        expect(validated.updateKind.semverDiff).toBe('patch');
        expect(validated.updateKind.localValue).toBe('custom');
        expect(validated.updateKind.remoteValue).toBe('2.9.2-alpine');
    });
});

describe('sanitizeHttpUrl', () => {
    test('accepts valid http and https URLs and trims surrounding whitespace', () => {
        expect(
            container.sanitizeHttpUrl('  https://github.com/getwud/wud  '),
        ).toBe('https://github.com/getwud/wud');
        expect(
            container.sanitizeHttpUrl(
                'http://gitea.local:3000/org/repo?tab=readme#top',
            ),
        ).toBe('http://gitea.local:3000/org/repo?tab=readme#top');
    });

    test('rejects non-strings, empty strings, and whitespace-only strings', () => {
        expect(container.sanitizeHttpUrl(undefined)).toBeUndefined();
        expect(container.sanitizeHttpUrl(null)).toBeUndefined();
        expect(container.sanitizeHttpUrl(123)).toBeUndefined();
        expect(container.sanitizeHttpUrl({})).toBeUndefined();
        expect(container.sanitizeHttpUrl('')).toBeUndefined();
        expect(container.sanitizeHttpUrl('   \t  ')).toBeUndefined();
    });

    test('rejects strings containing ASCII control characters', () => {
        expect(
            container.sanitizeHttpUrl('https://github.com/org/repo\x00'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('https://github.com/org/\nrepo'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('https://github.com/org/\rrepo'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('https://github.com/org/\x1frepo'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('https://github.com/org/\x7frepo'),
        ).toBeUndefined();
    });

    test('rejects unsafe or non-HTTP(S) schemes and unparseable URLs', () => {
        expect(
            container.sanitizeHttpUrl('javascript:alert(1)'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl(
                'data:text/html,<script>alert(1)</script>',
            ),
        ).toBeUndefined();
        expect(container.sanitizeHttpUrl('file:///etc/passwd')).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('ssh://git@github.com/org/repo.git'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('git://github.com/org/repo.git'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('ftp://example.com/repo'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('git@github.com:org/repo.git'),
        ).toBeUndefined();
        expect(container.sanitizeHttpUrl('not-a-url')).toBeUndefined();
        expect(container.sanitizeHttpUrl('http://')).toBeUndefined();
    });

    test('rejects URLs with embedded credentials', () => {
        expect(
            container.sanitizeHttpUrl('https://user:pass@github.com/org/repo'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('https://token@github.com/org/repo'),
        ).toBeUndefined();
        expect(
            container.sanitizeHttpUrl('https://:secret@github.com/org/repo'),
        ).toBeUndefined();
    });

    test('strips trailing .git suffix only when stripGitSuffix is true and not a bare /.git path', () => {
        expect(
            container.sanitizeHttpUrl('https://github.com/org/repo.git', {
                stripGitSuffix: true,
            }),
        ).toBe('https://github.com/org/repo');
        expect(
            container.sanitizeHttpUrl('https://github.com/org/repo.git/', {
                stripGitSuffix: true,
            }),
        ).toBe('https://github.com/org/repo');
        expect(
            container.sanitizeHttpUrl(
                'https://github.com/org/repo.GIT?ref=main#readme',
                { stripGitSuffix: true },
            ),
        ).toBe('https://github.com/org/repo?ref=main#readme');
        expect(
            container.sanitizeHttpUrl('https://example.com/.git', {
                stripGitSuffix: true,
            }),
        ).toBe('https://example.com/.git');
        expect(
            container.sanitizeHttpUrl('https://example.com/.git/', {
                stripGitSuffix: true,
            }),
        ).toBe('https://example.com/.git/');
        expect(
            container.sanitizeHttpUrl('https://example.com/sub/.git', {
                stripGitSuffix: true,
            }),
        ).toBe('https://example.com/sub/.git');
        // Without stripGitSuffix, .git is preserved
        expect(
            container.sanitizeHttpUrl('https://github.com/org/repo.git'),
        ).toBe('https://github.com/org/repo.git');
    });
});

describe('OCI and legacy image label link auto-discovery (#1620)', () => {
    const createCommunityBase = (overrides: Record<string, any> = {}) => ({
        id: 'c-oci-1',
        name: 'my-service',
        watcher: 'docker',
        image: {
            id: 'img-oci-1',
            name: 'org/my-service',
            registry: { name: 'ghcr', url: 'https://ghcr.io/v2' },
            tag: { value: '1.2.3', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        ...overrides,
    });

    const createOfficialBase = (overrides: Record<string, any> = {}) => ({
        id: 'c-oci-official',
        name: 'nginx',
        watcher: 'docker',
        image: {
            id: 'img-oci-official',
            name: 'library/nginx',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            tag: { value: '1.27.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        ...overrides,
    });

    test('discovers upstreamUrl from org.opencontainers.image.source and strips trailing .git', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'https://github.com/getwud/wud.git',
                },
            }),
        );

        expect(validated.upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(validated.documentationUrl).toBeUndefined();
        expect(validated.link).toBe('https://github.com/getwud/wud');
    });

    test('falls back to org.label-schema.vcs-url when org.opencontainers.image.source is absent or invalid', () => {
        const fromLegacy = container.validate(
            createCommunityBase({
                labels: {
                    [container.LEGACY_VCS_URL_LABEL]:
                        'https://gitlab.com/org/repo.git/',
                },
            }),
        );
        expect(fromLegacy.upstreamUrl).toBe('https://gitlab.com/org/repo');

        const afterInvalidOci = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'ssh://git@github.com/org/repo.git',
                    [container.LEGACY_VCS_URL_LABEL]:
                        'https://github.com/org/repo.git',
                },
            }),
        );
        expect(afterInvalidOci.upstreamUrl).toBe('https://github.com/org/repo');
    });

    test('prefers org.opencontainers.image.source over org.label-schema.vcs-url', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]: 'https://github.com/org/new',
                    [container.LEGACY_VCS_URL_LABEL]:
                        'https://github.com/org/legacy',
                },
            }),
        );
        expect(validated.upstreamUrl).toBe('https://github.com/org/new');
    });

    test('explicit wud.link.upstream overrides OCI source label and invalid explicit label does NOT silently fall back', () => {
        const overridden = container.validate(
            createCommunityBase({
                labels: {
                    'wud.link.upstream': 'https://codeberg.org/org/custom',
                    [container.OCI_SOURCE_LABEL]: 'https://github.com/org/oci',
                },
            }),
        );
        expect(overridden.upstreamUrl).toBe('https://codeberg.org/org/custom');

        const invalidExplicit = container.validate(
            createCommunityBase({
                labels: {
                    'wud.link.upstream': 'not-a-valid-uri',
                    [container.OCI_SOURCE_LABEL]: 'https://github.com/org/oci',
                },
            }),
        );
        expect(invalidExplicit.upstreamUrl).toBeUndefined();
    });

    test('whitespace-only container.upstreamUrl falls through to OCI source label', () => {
        const validated = container.validate(
            createCommunityBase({
                upstreamUrl: '   ',
                labels: {
                    [container.OCI_SOURCE_LABEL]: 'https://github.com/org/repo',
                },
            }),
        );
        expect(validated.upstreamUrl).toBe('https://github.com/org/repo');
    });

    test('never runs renderLinkTemplate on OCI or legacy label values', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'https://github.com/org/repo?ref=${major}.${minor}',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://docs.example.com/?v=${tag}',
                },
            }),
        );
        // Either rejected by strict URI validation or kept literal without interpolating 1.2 / 1.2.3
        if (validated.upstreamUrl) {
            expect(validated.upstreamUrl).not.toContain('1.2');
        }
        if (validated.documentationUrl) {
            expect(validated.documentationUrl).not.toContain('1.2.3');
        }
    });

    test('discovers documentationUrl from org.opencontainers.image.documentation without deduplicating against upstreamUrl', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]: 'https://github.com/org/repo',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://github.com/org/repo',
                },
            }),
        );
        expect(validated.upstreamUrl).toBe('https://github.com/org/repo');
        expect(validated.documentationUrl).toBe('https://github.com/org/repo');
    });

    test('discovers documentationUrl from org.opencontainers.image.url when distinct from upstreamUrl', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]: 'https://github.com/org/repo',
                    [container.OCI_URL_LABEL]: 'https://project.example.com/',
                },
            }),
        );
        expect(validated.upstreamUrl).toBe('https://github.com/org/repo');
        expect(validated.documentationUrl).toBe('https://project.example.com/');
    });

    test('deduplicates org.opencontainers.image.url when equivalent to upstreamUrl (trailing slash, .git, case-insensitive host)', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'https://github.com/org/repo.git',
                    [container.OCI_URL_LABEL]: 'https://GITHUB.COM/org/repo/',
                },
            }),
        );
        expect(validated.upstreamUrl).toBe('https://github.com/org/repo');
        expect(validated.documentationUrl).toBeUndefined();
    });

    test('falls through from invalid org.opencontainers.image.documentation to valid org.opencontainers.image.url', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_DOCUMENTATION_LABEL]: 'javascript:alert(1)',
                    [container.OCI_URL_LABEL]: 'https://docs.example.com',
                },
            }),
        );
        expect(validated.documentationUrl).toBe('https://docs.example.com/');
    });

    test('explicit wud.link.doc and wud.link.template override OCI doc/url and invalid explicit doc does NOT fall back', () => {
        const explicitDoc = container.validate(
            createCommunityBase({
                labels: {
                    'wud.link.doc': 'https://custom-docs.example.com',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://oci-docs.example.com',
                },
            }),
        );
        expect(explicitDoc.documentationUrl).toBe(
            'https://custom-docs.example.com',
        );

        const explicitTemplate = container.validate(
            createCommunityBase({
                labels: {
                    'wud.link.template':
                        'https://tpl.example.com/v${major}.${minor}',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://oci-docs.example.com',
                },
            }),
        );
        expect(explicitTemplate.documentationUrl).toBe(
            'https://tpl.example.com/v1.2',
        );

        const invalidExplicitDoc = container.validate(
            createOfficialBase({
                labels: {
                    'wud.link.doc': 'not-a-valid-uri',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://nginx.org/en/docs/',
                },
            }),
        );
        expect(invalidExplicitDoc.documentationUrl).toBeUndefined();
    });

    test('official Docker Hub image precedence: OCI doc/url wins when distinct, deduplicated OCI url falls back to Docker Hub', () => {
        const withOciDoc = container.validate(
            createOfficialBase({
                labels: {
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://nginx.org/en/docs/',
                },
            }),
        );
        expect(withOciDoc.documentationUrl).toBe('https://nginx.org/en/docs/');

        const withDistinctUrl = container.validate(
            createOfficialBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'https://github.com/nginxinc/docker-nginx',
                    [container.OCI_URL_LABEL]: 'https://nginx.org/',
                },
            }),
        );
        expect(withDistinctUrl.upstreamUrl).toBe(
            'https://github.com/nginxinc/docker-nginx',
        );
        expect(withDistinctUrl.documentationUrl).toBe('https://nginx.org/');

        const withDuplicateUrl = container.validate(
            createOfficialBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'https://github.com/nginxinc/docker-nginx.git',
                    [container.OCI_URL_LABEL]:
                        'https://github.com/nginxinc/docker-nginx/',
                },
            }),
        );
        expect(withDuplicateUrl.upstreamUrl).toBe(
            'https://github.com/nginxinc/docker-nginx',
        );
        expect(withDuplicateUrl.documentationUrl).toBe(
            'https://hub.docker.com/_/nginx',
        );
    });

    test('rejects unsafe OCI URLs (javascript:, credentials, control chars) leaving metadata undefined', () => {
        const validated = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]: 'javascript:alert(1)',
                    [container.LEGACY_VCS_URL_LABEL]:
                        'https://user:pass@github.com/org/repo',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'data:text/html,<h1>x</h1>',
                    [container.OCI_URL_LABEL]: 'https://example.com/a\nb',
                },
            }),
        );
        expect(validated.upstreamUrl).toBeUndefined();
        expect(validated.documentationUrl).toBeUndefined();
    });

    test('resolveContainerMetadata and validate are idempotent on OCI-discovered links', () => {
        const first = container.validate(
            createCommunityBase({
                labels: {
                    [container.OCI_SOURCE_LABEL]:
                        'https://github.com/getwud/wud.git',
                    [container.OCI_DOCUMENTATION_LABEL]:
                        'https://getwud.github.io/wud/',
                },
            }),
        );
        const second = container.validate(first);

        expect(second.upstreamUrl).toBe('https://github.com/getwud/wud');
        expect(second.documentationUrl).toBe('https://getwud.github.io/wud/');
        expect(second.link).toBe('https://getwud.github.io/wud/');
    });
});

describe('HTTP(S) URI scheme restriction across container links', () => {
    const unsafeUris = [
        'javascript:alert(1)',
        'JAVASCRIPT:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'file:///etc/passwd',
        'https://user:pass@example.com/path',
        'http://user@example.com/path',
        'https://example.com/a\nb',
        'https://example.com/a\rb',
        'https://example.com/a\x00b',
        'https://example.com/a\x7fb',
        'ftp://example.com/file',
        '',
        '   ',
    ];

    test.each(unsafeUris)(
        'isValidUri rejects unsafe or non-http(s) URI: %j',
        (uri) => {
            expect(container.isValidUri(uri)).toBe(false);
        },
    );

    test.each([
        'http://example.com',
        'https://example.com',
        'https://release-1.0.0.acme.com',
        'https://github.com/getwud/wud/releases/tag/1.0.0',
        '  https://example.com/trimmed  ',
    ])('isValidUri accepts valid HTTP(S) URI: %j', (uri) => {
        expect(container.isValidUri(uri)).toBe(true);
    });

    test('isValidUri and sanitizeHttpUrl preserve trimmed vs normalized href semantics', () => {
        expect(container.isValidUri(undefined)).toBe(false);
        expect(container.isValidUri(null)).toBe(false);
        expect(container.isValidUri('https://example.com/foo bar')).toBe(false);
        expect(container.sanitizeHttpUrl('https://example.com/foo bar')).toBe(
            'https://example.com/foo%20bar',
        );
        expect(container.isValidUri('https://example.com')).toBe(true);
        expect(container.sanitizeHttpUrl('https://example.com')).toBe(
            'https://example.com/',
        );
    });

    test.each([
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'file:///etc/passwd',
        'https://user:pass@example.com/docs',
        'https://example.com/a\nb',
    ])(
        'rejects unsafe URI %j across all wud.link.* labels and link/result fields',
        (unsafeUri) => {
            const validated = container.validate({
                id: '123',
                name: 'test-container',
                watcher: 'local',
                link: unsafeUri,
                documentationUrl: unsafeUri,
                changelogUrl: unsafeUri,
                upstreamUrl: unsafeUri,
                labels: {
                    'wud.link.doc': unsafeUri,
                    'wud.link.changelog': unsafeUri,
                    'wud.link.upstream': unsafeUri,
                    'wud.link.template': unsafeUri,
                },
                image: {
                    id: 'img-1',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io',
                    },
                    name: 'org/app',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                result: {
                    tag: '2.0.0',
                    link: unsafeUri,
                    changelogUrl: unsafeUri,
                },
            });

            expect(validated.documentationUrl).toBeUndefined();
            expect(validated.changelogUrl).toBeUndefined();
            expect(validated.upstreamUrl).toBeUndefined();
            expect(validated.link).toBeUndefined();
            expect(validated.result?.link).toBeUndefined();
            expect(validated.result?.changelogUrl).toBeUndefined();
            expect(
                container.testable_getLink(validated, '1.0.0'),
            ).toBeUndefined();
        },
    );

    test('validates rendered linkTemplate output and preserves templates without trailing slashes', () => {
        const validated = container.validate({
            id: '123',
            name: 'test-container',
            watcher: 'local',
            linkTemplate: 'https://release-${raw}.acme.com',
            image: {
                id: 'img-1',
                registry: { name: 'hub', url: 'https://registry-1.docker.io' },
                name: 'org/app',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            result: {
                tag: '2.0.0',
            },
        });

        expect(validated.documentationUrl).toBe(
            'https://release-1.0.0.acme.com',
        );
        expect(validated.link).toBe('https://release-1.0.0.acme.com');
        expect(validated.result?.link).toBe('https://release-2.0.0.acme.com');
    });

    test('getLink returns undefined when rendered linkTemplate produces a non-http(s) scheme', () => {
        const validated = container.validate({
            id: '123',
            name: 'test-container',
            watcher: 'local',
            linkTemplate: '${raw}:alert(1)',
            image: {
                id: 'img-1',
                registry: { name: 'hub', url: 'https://registry-1.docker.io' },
                name: 'org/app',
                tag: { value: 'javascript', semver: false },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            result: {
                tag: 'javascript',
            },
        });

        expect(
            container.testable_getLink(validated, 'javascript'),
        ).toBeUndefined();
        expect(validated.link).toBeUndefined();
        expect(validated.result?.link).toBeUndefined();
    });

    describe('Per-SemVer-kind cool-down delays (#1667)', () => {
        const makeContainer = (overrides: Record<string, any> = {}) => {
            const {
                image: imageOverrides,
                result: resultOverrides,
                ...rest
            } = overrides;
            return container.validate({
                id: 'semver-delay-1',
                name: 'app',
                watcher: 'local',
                image: {
                    id: 'img-1',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io',
                    },
                    name: 'org/app',
                    tag: { value: '1.2.3', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                    ...imageOverrides,
                },
                result: {
                    tag: '1.2.4',
                    created: new Date(
                        Date.now() - 2 * 24 * 3600 * 1000,
                    ).toISOString(), // 2 days ago
                    ...resultOverrides,
                },
                ...rest,
            });
        };

        test('applies delayPatch, delayMinor, and delayMajor according to SemVer diff', () => {
            const now = Date.now();
            const twoDaysAgo = new Date(
                now - 2 * 24 * 3600 * 1000,
            ).toISOString();
            const delays = {
                delay: '12h',
                delayPatch: '1d',
                delayMinor: '3d',
                delayMajor: '7d',
            };

            // Patch (1.2.3 -> 1.2.4): 1d delay, created 2d ago => expired
            const patchC = makeContainer({
                ...delays,
                result: { tag: '1.2.4', created: twoDaysAgo },
            });
            expect(container.resolveEffectiveDelayMs(patchC)).toBe(
                24 * 3600 * 1000,
            );
            expect(patchC.isCoolingDown).toBe(false);
            expect(patchC.updateAvailable).toBe(true);
            expect(patchC.updateKind.semverDiff).toBe('patch');

            // Minor (1.2.3 -> 1.3.0): 3d delay, created 2d ago => still cooling down
            const minorC = makeContainer({
                ...delays,
                result: { tag: '1.3.0', created: twoDaysAgo },
            });
            expect(container.resolveEffectiveDelayMs(minorC)).toBe(
                3 * 24 * 3600 * 1000,
            );
            expect(minorC.isCoolingDown).toBe(true);
            expect(minorC.updateAvailable).toBe(false);
            // updateKind must remain unknown while cooling down (no infinite recursion)
            expect(minorC.updateKind).toEqual({
                kind: 'unknown',
                localValue: undefined,
                remoteValue: undefined,
                semverDiff: undefined,
            });

            // Major (1.2.3 -> 2.0.0): 7d delay, created 2d ago => still cooling down
            const majorC = makeContainer({
                ...delays,
                result: { tag: '2.0.0', created: twoDaysAgo },
            });
            expect(container.resolveEffectiveDelayMs(majorC)).toBe(
                7 * 24 * 3600 * 1000,
            );
            expect(majorC.isCoolingDown).toBe(true);
            expect(majorC.updateAvailable).toBe(false);
            expect(majorC.coolingDownUntil).toBe(
                new Date(twoDaysAgo).getTime() + 7 * 24 * 3600 * 1000,
            );
        });

        test('maps prepatch/preminor/premajor to patch/minor/major and falls back to delay for prerelease', () => {
            const delays = {
                delay: '12h',
                delayPatch: '1d',
                delayMinor: '3d',
                delayMajor: '7d',
            };

            const prepatch = makeContainer({
                ...delays,
                result: { tag: '1.2.4-rc.1' },
            });
            expect(container.resolveEffectiveDelayMs(prepatch)).toBe(
                24 * 3600 * 1000,
            );

            const preminor = makeContainer({
                ...delays,
                result: { tag: '1.3.0-rc.1' },
            });
            expect(container.resolveEffectiveDelayMs(preminor)).toBe(
                3 * 24 * 3600 * 1000,
            );

            const premajor = makeContainer({
                ...delays,
                result: { tag: '2.0.0-alpha.1' },
            });
            expect(container.resolveEffectiveDelayMs(premajor)).toBe(
                7 * 24 * 3600 * 1000,
            );

            const prerelease = makeContainer({
                ...delays,
                image: { tag: { value: '1.2.3-rc.1', semver: true } },
                result: { tag: '1.2.3-rc.2' },
            });
            expect(container.resolveEffectiveDelayMs(prerelease)).toBe(
                12 * 3600 * 1000,
            );
        });

        test('falls back to generic delay when specific per-kind delay is unset', () => {
            const c = makeContainer({
                delay: '3d',
                delayMajor: '7d',
                result: { tag: '1.2.4' }, // patch, delayPatch unset
            });
            expect(container.resolveEffectiveDelayMs(c)).toBe(
                3 * 24 * 3600 * 1000,
            );
            expect(c.isCoolingDown).toBe(true);
            expect(c.updateAvailable).toBe(false);
        });

        test('works without generic delay when only per-kind delay is set', () => {
            const c = makeContainer({
                delayMajor: '7d',
                result: { tag: '2.0.0' },
            });
            expect(container.resolveEffectiveDelayMs(c)).toBe(
                7 * 24 * 3600 * 1000,
            );
            expect(c.isCoolingDown).toBe(true);
            expect(c.updateAvailable).toBe(false);

            const patchNoDelay = makeContainer({
                delayMajor: '7d',
                result: { tag: '1.2.4' },
            });
            expect(
                container.resolveEffectiveDelayMs(patchNoDelay),
            ).toBeUndefined();
            expect(patchNoDelay.isCoolingDown).toBe(false);
            expect(patchNoDelay.updateAvailable).toBe(true);
        });

        test('explicit 0s disables cooldown and does NOT fall back to generic delay (including delayFrom=detected)', () => {
            const justNow = new Date().toISOString();
            const c = makeContainer({
                delay: '7d',
                delayPatch: '0s',
                delayFrom: 'detected',
                result: {
                    tag: '1.2.4',
                    created: justNow,
                    detectedAt: justNow,
                },
            });
            expect(container.resolveEffectiveDelayMs(c)).toBe(0);
            expect(c.coolingDownUntil).toBeUndefined();
            expect(c.isCoolingDown).toBe(false);
            expect(c.updateAvailable).toBe(true);
            expect(c.updateKind.semverDiff).toBe('patch');
        });

        test('falls back to generic delay for non-SemVer tags and digest updates without OCI version', () => {
            const nonSemver = makeContainer({
                delay: '5d',
                delayPatch: '1h',
                image: { tag: { value: 'latest', semver: false } },
                result: { tag: 'stable' },
            });
            expect(container.resolveEffectiveDelayMs(nonSemver)).toBe(
                5 * 24 * 3600 * 1000,
            );

            const digestNoVersion = makeContainer({
                delay: '5d',
                delayPatch: '1h',
                image: {
                    tag: { value: 'latest', semver: false },
                    digest: { watch: true, value: 'sha256:aaa' },
                },
                result: { tag: 'latest', digest: 'sha256:bbb' },
            });
            expect(container.resolveEffectiveDelayMs(digestNoVersion)).toBe(
                5 * 24 * 3600 * 1000,
            );
        });

        test.each([
            ['4.0.13.2932', '4.0.13.2933'],
            ['v4.0.13.2932-ls274', 'v4.0.13.2933-ls275'],
            ['4.0.13', '4.0.13.0'],
            ['4.0.13.2932', '4.0.13'],
            ['5.1.4_v2.0.11', '5.1.4_v2.0.12'],
            ['5.1.4', '5.1.4_2.0'],
            ['5.1.4_2.0', '5.1.4'],
        ])(
            'digest version %s to %s stays unknown without applying a patch delay',
            (local, remote) => {
                const candidate = makeContainer({
                    delayPatch: '7d',
                    image: {
                        tag: { value: 'stable', semver: false },
                        digest: { watch: true, value: 'sha256:aaa' },
                        version: local,
                    },
                    result: {
                        tag: 'stable',
                        digest: 'sha256:bbb',
                        version: remote,
                    },
                });
                expect(candidate.updateAvailable).toBe(true);
                expect(candidate.updateKind).toMatchObject({
                    kind: 'digest',
                    semverDiff: 'unknown',
                });
                expect(
                    container.resolveEffectiveDelayMs(candidate),
                ).toBeUndefined();
            },
        );

        test('uses per-kind delay for digest updates with OCI SemVer versions and falls back on rebuild', () => {
            const digestPatch = makeContainer({
                delay: '5d',
                delayPatch: '6h',
                delayMajor: '14d',
                image: {
                    tag: { value: 'latest', semver: false },
                    digest: { watch: true, value: 'sha256:aaa' },
                    version: '1.2.3',
                },
                result: {
                    tag: 'latest',
                    digest: 'sha256:bbb',
                    version: '1.2.4',
                },
            });
            expect(container.resolveEffectiveDelayMs(digestPatch)).toBe(
                6 * 3600 * 1000,
            );

            const digestRebuild = makeContainer({
                delay: '5d',
                delayPatch: '6h',
                image: {
                    tag: { value: 'latest', semver: false },
                    digest: { watch: true, value: 'sha256:aaa' },
                    version: '1.2.3',
                },
                result: {
                    tag: 'latest',
                    digest: 'sha256:bbb',
                    version: '1.2.3',
                },
            });
            expect(container.resolveEffectiveDelayMs(digestRebuild)).toBe(
                5 * 24 * 3600 * 1000,
            );
        });

        test('supports delayFrom=detected, overrideCooldown, and hasTransitionedOutOfCooldown', () => {
            const now = Date.now();
            const detected12hAgo = new Date(
                now - 12 * 3600 * 1000,
            ).toISOString();
            const created10dAgo = new Date(
                now - 10 * 24 * 3600 * 1000,
            ).toISOString();

            const cooling = makeContainer({
                delayMajor: '2d',
                delayFrom: 'detected',
                result: {
                    tag: '2.0.0',
                    created: created10dAgo,
                    detectedAt: detected12hAgo,
                },
            });
            expect(cooling.isCoolingDown).toBe(true);
            expect(cooling.updateAvailable).toBe(false);

            const overridden = makeContainer({
                delayMajor: '2d',
                delayFrom: 'detected',
                overrideCooldown: true,
                result: {
                    tag: '2.0.0',
                    created: created10dAgo,
                    detectedAt: detected12hAgo,
                },
            });
            expect(overridden.isCoolingDown).toBe(true);
            expect(overridden.updateAvailable).toBe(true);

            // Transition out of cooldown
            const created3dAgo = new Date(
                now - 3 * 24 * 3600 * 1000,
            ).toISOString();
            const checked2dAgo = new Date(
                now - 2 * 24 * 3600 * 1000,
            ).toISOString();
            const inDb = makeContainer({
                delayMinor: '2d',
                result: { tag: '1.3.0', created: created3dAgo },
                checkedAt: checked2dAgo,
            });
            const fresh = makeContainer({
                delayMinor: '2d',
                result: { tag: '1.3.0', created: created3dAgo },
            });
            expect(container.hasTransitionedOutOfCooldown(inDb, fresh)).toBe(
                true,
            );
        });
    });

    describe('delayStrategy, hasAnyPositiveDelay, and resolveDelayMsForTag (#1685)', () => {
        const makeContainer = (overrides: Record<string, any> = {}) =>
            container.validate({
                id: 'c1',
                name: 'app',
                watcher: 'local',
                image: {
                    id: 'img1',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'org/app',
                    tag: { value: '1.2.3', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                ...overrides,
            });

        test('parseDelayStrategy normalizes valid values and rejects unknown ones', () => {
            expect(container.parseDelayStrategy('latest')).toBe('latest');
            expect(container.parseDelayStrategy('  MATURED  ')).toBe('matured');
            expect(container.parseDelayStrategy('unknown')).toBeUndefined();
            expect(container.parseDelayStrategy('')).toBeUndefined();
            expect(container.parseDelayStrategy(undefined)).toBeUndefined();
        });

        test('validate accepts valid delayStrategy values and rejects invalid ones', () => {
            expect(
                makeContainer({ delayStrategy: 'MATURED' }).delayStrategy,
            ).toBe('matured');
            expect(
                makeContainer({ delayStrategy: 'latest' }).delayStrategy,
            ).toBe('latest');
            expect(
                makeContainer({ delayStrategy: null }).delayStrategy,
            ).toBeNull();
            expect(() => makeContainer({ delayStrategy: 'invalid' })).toThrow();
        });

        test('hasAnyPositiveDelay detects whether any delay is strictly positive', () => {
            expect(container.hasAnyPositiveDelay(makeContainer())).toBe(false);
            expect(
                container.hasAnyPositiveDelay(
                    makeContainer({
                        delay: '0s',
                        delayPatch: '0s',
                        delayMinor: '0s',
                        delayMajor: '0s',
                    }),
                ),
            ).toBe(false);
            expect(
                container.hasAnyPositiveDelay(makeContainer({ delay: '1h' })),
            ).toBe(true);
            expect(
                container.hasAnyPositiveDelay(
                    makeContainer({ delayPatch: '30m' }),
                ),
            ).toBe(true);
            expect(
                container.hasAnyPositiveDelay(
                    makeContainer({ delayMinor: '1d' }),
                ),
            ).toBe(true);
            expect(
                container.hasAnyPositiveDelay(
                    makeContainer({ delayMajor: '7d' }),
                ),
            ).toBe(true);
        });

        test('resolveDelayMsForTag resolves per-SemVer delays, respects 0s without fallback, and applies transformTags', () => {
            const c = makeContainer({
                delay: '24h',
                delayPatch: '0s',
                delayMinor: '3d',
                delayMajor: '7d',
            });

            expect(container.resolveDelayMsForTag(c, '1.2.4')).toBe(0);
            expect(container.resolveDelayMsForTag(c, '1.3.0')).toBe(
                3 * 24 * 3600 * 1000,
            );
            expect(container.resolveDelayMsForTag(c, '2.0.0')).toBe(
                7 * 24 * 3600 * 1000,
            );
            expect(container.resolveDelayMsForTag(c, '1.2.4-rc.1')).toBe(0);

            // With transformTags
            const transformed = makeContainer({
                delay: '24h',
                delayMinor: '2d',
                transformTags: '^v(\\d+\\.\\d+\\.\\d+)$ => $1',
                image: {
                    id: 'img1',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'org/app',
                    tag: { value: 'v1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            });
            expect(container.resolveDelayMsForTag(transformed, 'v1.1.0')).toBe(
                2 * 24 * 3600 * 1000,
            );

            // Non-semver falls back to generic delay
            const nonSemver = makeContainer({
                delay: '12h',
                delayMajor: '7d',
                image: {
                    id: 'img1',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'org/app',
                    tag: { value: 'stable', semver: false },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            });
            expect(container.resolveDelayMsForTag(nonSemver, 'next')).toBe(
                12 * 3600 * 1000,
            );
        });
    });

    describe('OCI metadata enrichment (revision, forge info, changelogUrl fallback)', () => {
        test('sanitizeOciRevision accepts valid revisions and rejects invalid/oversized/control-char values', () => {
            expect(container.sanitizeOciRevision('  abc1234  ')).toBe(
                'abc1234',
            );
            expect(container.sanitizeOciRevision('')).toBeUndefined();
            expect(container.sanitizeOciRevision('   ')).toBeUndefined();
            expect(container.sanitizeOciRevision(null)).toBeUndefined();
            expect(container.sanitizeOciRevision(12345)).toBeUndefined();
            expect(container.sanitizeOciRevision('abc\ndef')).toBeUndefined();
            expect(
                container.sanitizeOciRevision('a'.repeat(129)),
            ).toBeUndefined();
            expect(container.sanitizeOciRevision('a'.repeat(128))).toBe(
                'a'.repeat(128),
            );
        });

        test('deriveForgeInfo supports clean GitHub, GitLab (with subgroups), and Codeberg repo roots only', () => {
            const gh = container.deriveForgeInfo(
                'https://github.com/getwud/wud.git',
            );
            expect(gh?.provider).toBe('github');
            expect(gh?.repoUrl).toBe('https://github.com/getwud/wud');
            expect(gh?.releasesUrl).toBe(
                'https://github.com/getwud/wud/releases',
            );
            expect(gh?.compareUrlTemplate('aaaaaaa', 'bbbbbbb')).toBe(
                'https://github.com/getwud/wud/compare/aaaaaaa...bbbbbbb',
            );

            const gl = container.deriveForgeInfo(
                'https://gitlab.com/group/subgroup/repo/',
            );
            expect(gl?.provider).toBe('gitlab');
            expect(gl?.releasesUrl).toBe(
                'https://gitlab.com/group/subgroup/repo/-/releases',
            );
            expect(gl?.compareUrlTemplate('1111111', '2222222')).toBe(
                'https://gitlab.com/group/subgroup/repo/-/compare/1111111...2222222',
            );

            const cb = container.deriveForgeInfo(
                'https://codeberg.org/owner/app',
            );
            expect(cb?.provider).toBe('codeberg');
            expect(cb?.releasesUrl).toBe(
                'https://codeberg.org/owner/app/releases',
            );

            // Non-root or non-forge URLs are rejected
            expect(
                container.deriveForgeInfo(
                    'https://github.com/getwud/wud/releases',
                ),
            ).toBeUndefined();
            expect(
                container.deriveForgeInfo(
                    'https://gitlab.com/group/repo/-/blob/main/README.md',
                ),
            ).toBeUndefined();
            expect(
                container.deriveForgeInfo(
                    'https://github.com/getwud/wud?tab=readme',
                ),
            ).toBeUndefined();
            expect(
                container.deriveForgeInfo('https://example.com/org/repo'),
            ).toBeUndefined();
        });

        test('resolveContainerMetadata falls back org.opencontainers.image.url to upstreamUrl only for clean forge roots and derives changelogUrl', () => {
            const fromOciUrl = container.validate({
                id: 'c-oci-url',
                name: 'app',
                watcher: 'local',
                labels: {
                    'org.opencontainers.image.url':
                        'https://github.com/getwud/wud',
                },
                image: {
                    id: 'img1',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'getwud/wud',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                    revision: 'abcdef123456',
                },
                result: {
                    tag: '1.1.0',
                    revision: 'fedcba654321',
                },
            });

            expect(fromOciUrl.upstreamUrl).toBe(
                'https://github.com/getwud/wud',
            );
            expect(fromOciUrl.changelogUrl).toBe(
                'https://github.com/getwud/wud/releases',
            );
            expect(fromOciUrl.image.revision).toBe('abcdef123456');
            expect(fromOciUrl.result?.revision).toBe('fedcba654321');

            // Non-forge org.opencontainers.image.url stays in documentationUrl, not upstreamUrl
            const nonForge = container.validate({
                id: 'c-non-forge',
                name: 'app2',
                watcher: 'local',
                labels: {
                    'org.opencontainers.image.url': 'https://getwud.app/docs',
                },
                image: {
                    id: 'img2',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'getwud/wud',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            });
            expect(nonForge.upstreamUrl).toBeUndefined();
            expect(nonForge.changelogUrl).toBeUndefined();
            expect(nonForge.documentationUrl).toBe('https://getwud.app/docs');

            // Explicit wud.link.changelog takes precedence over forge fallback
            const explicitChangelog = container.validate({
                id: 'c-explicit-cl',
                name: 'app3',
                watcher: 'local',
                labels: {
                    'org.opencontainers.image.source':
                        'https://github.com/getwud/wud',
                    'wud.link.changelog': 'https://getwud.app/changelog',
                },
                image: {
                    id: 'img3',
                    registry: {
                        name: 'hub',
                        url: 'https://registry-1.docker.io/v2',
                    },
                    name: 'getwud/wud',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
            });
            expect(explicitChangelog.changelogUrl).toBe(
                'https://getwud.app/changelog',
            );
        });
    });
});
