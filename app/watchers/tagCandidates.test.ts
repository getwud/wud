import type { Container } from '../model/container';
import { getTagCandidates } from './tagCandidates';

function makeContainer(overrides: Partial<Container> = {}): Container {
    return {
        id: 'test-container',
        name: 'app',
        watcher: 'local',
        image: {
            id: 'sha256:123',
            registry: {
                name: 'hub.public',
                url: 'https://registry-1.docker.io/v2',
            },
            name: 'library/nginx',
            tag: { value: '1.2.3', semver: true },
            digest: { watch: false, repo: undefined },
            architecture: 'amd64',
            os: 'linux',
        },
        ...overrides,
    } as Container;
}

describe('getTagCandidates', () => {
    test('filters sha/sig/empty tags, preserves channel/flavor/segments, and sorts semver descending', () => {
        const log = { warn: jest.fn(), debug: jest.fn() };
        const container = makeContainer();
        const tags = [
            '',
            '   ',
            'sha256-abcdef',
            '1.2.4.sig',
            '1.2.2',
            '1.2.3',
            '1.2.4',
            '1.3.0',
            '1.3.0-rc1',
            '1.2.5-alpine',
            'v1.2.6',
            '1.4',
        ];

        expect(getTagCandidates(container, tags, log)).toEqual([
            '1.3.0',
            '1.2.4',
        ]);
        expect(log.warn).not.toHaveBeenCalled();
    });

    test('matches existing prefix and flavor when includeTags is not set', () => {
        const log = { warn: jest.fn() };
        const container = makeContainer({
            image: {
                ...makeContainer().image,
                tag: { value: 'v1.2.3-alpine', semver: true },
            },
        });
        const tags = [
            'v1.2.4-alpine',
            'v1.2.5-debian',
            '1.2.6-alpine',
            'v1.3.0-alpine',
        ];

        expect(getTagCandidates(container, tags, log)).toEqual([
            'v1.3.0-alpine',
            'v1.2.4-alpine',
        ]);
    });

    test('supports dynamic includeTags and excludeTags interpolation', () => {
        const log = { warn: jest.fn() };
        const container = makeContainer({
            image: {
                ...makeContainer().image,
                tag: { value: '1.2.3-alpine', semver: true },
            },
            includeTags: '^${major}\\.${minor}\\.\\d+-${flavor}$',
            excludeTags: '.*-rc.*',
        });
        const tags = [
            '1.2.4-alpine',
            '1.2.4-alpine-rc1',
            '1.3.0-alpine',
            '1.2.4-bookworm',
        ];

        expect(getTagCandidates(container, tags, log)).toEqual([
            '1.2.4-alpine',
        ]);
    });

    test('warns on invalid includeTags and excludeTags regex without throwing', () => {
        const log = { warn: jest.fn() };
        const container = makeContainer({
            includeTags: '[invalid',
            excludeTags: '[also-invalid',
        });

        expect(getTagCandidates(container, ['1.2.4'], log)).toEqual(['1.2.4']);
        expect(log.warn).toHaveBeenCalledTimes(2);
    });

    test('returns empty array for non-semver tags', () => {
        const log = { warn: jest.fn() };
        const container = makeContainer({
            image: {
                ...makeContainer().image,
                tag: { value: 'latest', semver: false },
            },
        });

        expect(getTagCandidates(container, ['1.0.0', '2.0.0'], log)).toEqual(
            [],
        );
    });

    test('respects warnOnEmpty=false when no candidates remain', () => {
        const log = { warn: jest.fn() };
        const container = makeContainer();

        expect(getTagCandidates(container, [], log, false)).toEqual([]);
        expect(log.warn).not.toHaveBeenCalled();
    });
});
