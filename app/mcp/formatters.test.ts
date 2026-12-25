import { Container } from '../model/container';
import {
    buildCompareUrl,
    buildUpdateSummary,
    formatCompactContainer,
    normalizeHistoryRows,
} from './formatters';

function makeContainer(overrides: Partial<Container> = {}): Container {
    return {
        id: 'local_app',
        name: 'app',
        displayName: 'app',
        displayIcon: 'mdi:docker',
        status: 'running',
        watcher: 'local',
        stack: 'core',
        updateAvailable: false,
        updateKind: { kind: 'unknown' },
        image: {
            id: 'sha256:123',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: 'org/app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        labels: { 'wud.watch': 'true', secret: 'val' },
        ...overrides,
    };
}

describe('MCP formatters', () => {
    describe('buildCompareUrl', () => {
        test('builds compare URL for GitHub, GitLab (with subgroups), and Codeberg', () => {
            const gh = makeContainer({
                upstreamUrl: 'https://github.com/org/repo',
                image: {
                    ...makeContainer().image,
                    revision: 'abcdef1',
                },
                result: { revision: '1234567890abcdef' },
            });
            expect(buildCompareUrl(gh)).toBe(
                'https://github.com/org/repo/compare/abcdef1...1234567890abcdef',
            );

            const gl = makeContainer({
                upstreamUrl: 'https://gitlab.com/group/sub/repo',
                image: {
                    ...makeContainer().image,
                    revision: 'aaaaaaa',
                },
                result: { revision: 'bbbbbbb' },
            });
            expect(buildCompareUrl(gl)).toBe(
                'https://gitlab.com/group/sub/repo/-/compare/aaaaaaa...bbbbbbb',
            );

            const cb = makeContainer({
                upstreamUrl: 'https://codeberg.org/owner/proj',
                image: {
                    ...makeContainer().image,
                    revision: '1111111',
                },
                result: { revision: '2222222' },
            });
            expect(buildCompareUrl(cb)).toBe(
                'https://codeberg.org/owner/proj/compare/1111111...2222222',
            );
        });

        test('returns undefined when revisions are equal, missing, non-hex, or URL unsupported', () => {
            expect(
                buildCompareUrl(
                    makeContainer({
                        upstreamUrl: 'https://github.com/org/repo',
                        image: {
                            ...makeContainer().image,
                            revision: 'abcdef1',
                        },
                        result: { revision: 'ABCDEF1' },
                    }),
                ),
            ).toBeUndefined();

            expect(
                buildCompareUrl(
                    makeContainer({
                        upstreamUrl: 'https://github.com/org/repo',
                        image: {
                            ...makeContainer().image,
                            revision: 'not-a-sha',
                        },
                        result: { revision: '1234567' },
                    }),
                ),
            ).toBeUndefined();

            expect(
                buildCompareUrl(
                    makeContainer({
                        upstreamUrl: 'https://example.com/org/repo',
                        image: {
                            ...makeContainer().image,
                            revision: 'abcdef1',
                        },
                        result: { revision: '1234567' },
                    }),
                ),
            ).toBeUndefined();

            expect(buildCompareUrl(makeContainer())).toBeUndefined();
        });
    });

    describe('formatCompactContainer', () => {
        test('omits labels by default and includes them when includeLabels is true', () => {
            const container = makeContainer({
                upstreamUrl: 'https://github.com/org/repo',
                image: { ...makeContainer().image, revision: 'aaaaaaa' },
                result: { tag: '1.1.0', revision: 'bbbbbbb' },
            });

            const compact = formatCompactContainer(container);
            expect(compact.labels).toBeUndefined();
            expect(compact.compareUrl).toBe(
                'https://github.com/org/repo/compare/aaaaaaa...bbbbbbb',
            );

            const withLabels = formatCompactContainer(container, {
                includeLabels: true,
            });
            expect(withLabels.labels).toEqual({
                'wud.watch': 'true',
                secret: 'val',
            });
        });
    });

    describe('buildUpdateSummary', () => {
        test('aggregates counts across watchers, stacks, semverDiff, snooze, cooldown, and errors', () => {
            const containers: Container[] = [
                makeContainer({
                    id: '1',
                    watcher: 'local',
                    stack: 'media',
                    updateAvailable: true,
                    updateKind: { kind: 'tag', semverDiff: 'major' },
                }),
                makeContainer({
                    id: '2',
                    watcher: 'local',
                    stack: 'media',
                    updateAvailable: true,
                    updateKind: { kind: 'tag', semverDiff: 'patch' },
                }),
                makeContainer({
                    id: '3',
                    watcher: 'remote',
                    stack: undefined,
                    updateAvailable: true,
                    updateKind: { kind: 'digest', semverDiff: 'rebuild' },
                }),
                makeContainer({
                    id: '4',
                    watcher: 'remote',
                    stack: 'infra',
                    updateAvailable: false,
                    isSnoozed: true,
                    isCoolingDown: true,
                }),
                makeContainer({
                    id: '5',
                    watcher: 'remote',
                    stack: 'infra',
                    updateAvailable: false,
                    error: { message: '429 Too Many Requests' },
                }),
            ];

            const summary = buildUpdateSummary(containers);
            expect(summary).toEqual({
                totalContainers: 5,
                updatesAvailable: 3,
                upToDate: 1,
                snoozed: 1,
                coolingDown: 1,
                errors: 1,
                bySemverDiff: {
                    major: 1,
                    minor: 0,
                    patch: 1,
                    prerelease: 0,
                    rebuild: 1,
                    unknown: 0,
                },
                byWatcher: {
                    local: { total: 2, updatesAvailable: 2, errors: 0 },
                    remote: { total: 3, updatesAvailable: 1, errors: 1 },
                },
                byStack: {
                    media: { total: 2, updatesAvailable: 2, errors: 0 },
                    infra: { total: 2, updatesAvailable: 0, errors: 1 },
                },
            });
        });
    });

    describe('normalizeHistoryRows', () => {
        test('normalizes raw DB history rows', () => {
            const entries = normalizeHistoryRows([
                {
                    id: 10,
                    containerId: 'local_app',
                    tag: '1.2.0',
                    digest: 'sha256:abc',
                    created: '2026-01-01T00:00:00.000Z',
                    detectedAt: '2026-01-02 00:00:00',
                    version: '1.2.0',
                    revision: 'abcdef1',
                    link: null,
                    candidates: { minor: '1.2.0' },
                    preloaded: true,
                    updateAvailable: true,
                    updateKind: 'tag',
                    localValue: '1.1.0',
                    remoteValue: '1.2.0',
                    semverDiff: 'minor',
                    errorMessage: null,
                    checkedAt: '2026-01-02 01:00:00',
                },
            ]);
            expect(entries).toEqual([
                {
                    id: 10,
                    containerId: 'local_app',
                    tag: '1.2.0',
                    digest: 'sha256:abc',
                    created: '2026-01-01T00:00:00.000Z',
                    detectedAt: '2026-01-02T00:00:00.000Z',
                    version: '1.2.0',
                    revision: 'abcdef1',
                    link: undefined,
                    candidates: { minor: '1.2.0' },
                    preloaded: true,
                    updateAvailable: true,
                    updateKind: 'tag',
                    localValue: '1.1.0',
                    remoteValue: '1.2.0',
                    semverDiff: 'minor',
                    errorMessage: undefined,
                    checkedAt: '2026-01-02T01:00:00.000Z',
                },
            ]);
        });
    });
});
