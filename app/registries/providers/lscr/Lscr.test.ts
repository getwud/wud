import { Container, ContainerImage } from '../../../model/container';
import { ComponentConfiguration } from '../../../registry/Component';
import { getTagCandidates } from '../../../watchers/providers/docker/Docker';
import Lscr from './Lscr';
import { testRegistryProvider } from '../RegistryTestHelper';

const validConfig = {
    username: 'user',
    token: 'token',
};

const lscr = new Lscr();
lscr.configuration = validConfig;

test('validatedConfiguration should throw error when configuration is missing', async () => {
    expect(() => {
        lscr.validateConfiguration({});
    }).toThrow('"value" does not match any of the allowed types');
});

describe('Lscr semvercursor configuration and tag retrieval', () => {
    let provider: Lscr;

    beforeEach(async () => {
        provider = new Lscr();
        await provider.register('registry', 'lscr', 'test', validConfig);
        provider.clearTagCache();
    });

    test('should validate semvercursor configuration for authenticated and anonymous setups', () => {
        const authenticatedDefault =
            provider.validateConfiguration(validConfig);
        expect(authenticatedDefault.semvercursor).toBe(true);

        const authenticatedEnabled = provider.validateConfiguration({
            ...validConfig,
            semvercursor: true,
        });
        expect(authenticatedEnabled.semvercursor).toBe(true);

        const authenticatedDisabled = provider.validateConfiguration({
            ...validConfig,
            semvercursor: false,
        });
        expect(authenticatedDisabled.semvercursor).toBe(false);

        const anonymousDisabled = provider.validateConfiguration({
            semvercursor: false,
        });
        expect(anonymousDisabled.semvercursor).toBe(false);

        const anonymousEnabled = provider.validateConfiguration({
            semvercursor: true,
        });
        expect(anonymousEnabled.semvercursor).toBe(true);

        const emptyStringConfig = provider.validateConfiguration(
            '' as unknown as ComponentConfiguration,
        );
        expect(emptyStringConfig).toEqual({ concurrency: 2 });

        expect(() =>
            provider.validateConfiguration({
                username: 'user',
            }),
        ).toThrow();

        expect(() =>
            provider.validateConfiguration({
                username: 'user',
                semvercursor: false,
            }),
        ).toThrow();

        expect(() =>
            provider.validateConfiguration({
                ...validConfig,
                semvercursor: 'invalid' as unknown as boolean,
            }),
        ).toThrow();
    });

    test('should include currentTag when post-cursor tags exist and avoid false regex warnings (issue #1614)', async () => {
        const radarrImage = {
            name: 'linuxserver/radarr',
            registry: { url: 'https://lscr.io/v2' },
            tag: { value: '7.0.3.10918-ls328', semver: true },
        } as ContainerImage;

        jest.spyOn(provider, 'getTagsPage').mockResolvedValueOnce({
            data: {
                tags: [
                    '7.0.3',
                    'amd64-7.0.3.10918-ls328',
                    'develop-7.0.3',
                    'latest',
                    'nightly-7.0.3',
                ],
            },
            headers: {},
        } as any);

        const tags = await provider.getTags(radarrImage);
        expect(tags).toContain('7.0.3.10918-ls328');

        const logMock = { warn: jest.fn(), debug: jest.fn() };
        const container = {
            image: radarrImage,
            includeTags: '^[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+-ls[0-9]+$',
        } as Container;

        const candidates = getTagCandidates(container, tags, logMock);
        expect(candidates).toEqual([]);
        expect(logMock.warn).not.toHaveBeenCalled();
    });

    test('should still warn when includeTags regex matches neither currentTag nor post-cursor tags', async () => {
        const radarrImage = {
            name: 'linuxserver/radarr',
            registry: { url: 'https://lscr.io/v2' },
            tag: { value: '7.0.3.10918-ls328', semver: true },
        } as ContainerImage;

        jest.spyOn(provider, 'getTagsPage').mockResolvedValueOnce({
            data: {
                tags: ['develop-7.0.3', 'latest', 'nightly-7.0.3'],
            },
            headers: {},
        } as any);

        const tags = await provider.getTags(radarrImage);
        const logMock = { warn: jest.fn(), debug: jest.fn() };
        const container = {
            image: radarrImage,
            includeTags: '^nonexistent-pattern-[0-9]+$',
        } as Container;

        const candidates = getTagCandidates(container, tags, logMock);
        expect(candidates).toEqual([]);
        expect(logMock.warn).toHaveBeenCalledWith(
            'No tags found after filtering; check your regex filters',
        );
    });

    test('should avoid false channel warning when no includeTags and post-cursor tags are on different channels', async () => {
        const radarrImage = {
            name: 'linuxserver/radarr',
            registry: { url: 'https://lscr.io/v2' },
            tag: { value: '7.0.3.10918-ls328', semver: true },
        } as ContainerImage;

        jest.spyOn(provider, 'getTagsPage').mockResolvedValueOnce({
            data: {
                tags: ['develop-7.0.4', 'latest', 'nightly-7.0.4'],
            },
            headers: {},
        } as any);

        const tags = await provider.getTags(radarrImage);
        const logMock = { warn: jest.fn(), debug: jest.fn() };
        const container = {
            image: radarrImage,
        } as Container;

        const candidates = getTagCandidates(container, tags, logMock);
        expect(candidates).toEqual([]);
        expect(logMock.warn).not.toHaveBeenCalled();
    });

    test('should detect newer matching tag pushed after cursor without proposing currentTag', async () => {
        const radarrImage = {
            name: 'linuxserver/radarr',
            registry: { url: 'https://lscr.io/v2' },
            tag: { value: '7.0.3.10918-ls328', semver: true },
        } as ContainerImage;

        jest.spyOn(provider, 'getTagsPage').mockResolvedValueOnce({
            data: {
                tags: [
                    '7.0.4.10920-ls329',
                    'develop-7.0.4',
                    'latest',
                    'nightly-7.0.4',
                ],
            },
            headers: {},
        } as any);

        const tags = await provider.getTags(radarrImage);
        const logMock = { warn: jest.fn(), debug: jest.fn() };
        const container = {
            image: radarrImage,
            includeTags: '^[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+-ls[0-9]+$',
        } as Container;

        const candidates = getTagCandidates(container, tags, logMock);
        expect(candidates).toEqual(['7.0.4.10920-ls329']);
        expect(logMock.warn).not.toHaveBeenCalled();
    });

    test('should allow disabling semvercursor on Lscr to force full tag scan', async () => {
        const anonymousNoCursor = new Lscr();
        await anonymousNoCursor.register('registry', 'lscr', 'public', {
            semvercursor: false,
        });
        const radarrImage = {
            name: 'linuxserver/radarr',
            registry: { url: 'https://lscr.io/v2' },
            tag: { value: '7.0.3.10918-ls328', semver: true },
        } as ContainerImage;

        const getTagsPageSpy = jest
            .spyOn(anonymousNoCursor, 'getTagsPage')
            .mockResolvedValueOnce({
                data: {
                    tags: ['7.0.3.10918-ls328', '7.0.4.10920-ls329'],
                },
                headers: {},
            } as any);

        const tags = await anonymousNoCursor.getTags(radarrImage);
        expect(tags).toEqual(['7.0.4.10920-ls329', '7.0.3.10918-ls328']);
        expect(getTagsPageSpy).toHaveBeenCalledWith(
            radarrImage,
            undefined,
            undefined,
        );
    });
});

testRegistryProvider(Lscr, validConfig, {
    matchingUrls: ['lscr.io'],
    nonMatchingUrls: [
        'wrong.io',
        'evillscr.io',
        'evil-lscr.io',
        'lscrXio',
        '.lscr.io',
    ],
    sampleImage: {
        input: {
            name: 'test/image',
            registry: {
                url: 'lscr.io/test/image',
            },
        },
        expected: {
            name: 'test/image',
            registry: {
                url: 'https://lscr.io/test/image/v2',
            },
        },
    },
    maskConfig: {
        input: validConfig,
        expected: {
            username: 'user',
            token: 't***n',
        },
    },
    authPullConfig: {
        input: validConfig,
        expected: {
            username: 'user',
            password: 'token',
        },
    },
});
