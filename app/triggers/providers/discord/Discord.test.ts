import Discord from './Discord';
import { testTriggerProvider } from '../TriggerTestHelper';

// Mock axios
jest.mock('axios', () => jest.fn().mockResolvedValue({ data: {} }));

const validConfiguration = {
    url: 'https://discord.com/api/webhooks/123/abc',
};

describe('Discord Trigger', () => {
    testTriggerProvider(Discord, validConfiguration);

    let discord;

    beforeEach(async () => {
        discord = new Discord();
        jest.clearAllMocks();
    });

    test('should throw error when webhook URL is missing', async () => {
        const config = {};
        expect(() => discord.validateConfiguration(config)).toThrow();
    });

    test('should mask configuration URL', async () => {
        discord.configuration = {
            url: 'https://discord.com/api/webhooks/123/secret',
        };
        const masked = discord.maskConfiguration();
        expect(masked.url).toBe('h*****************************************t');
    });

    test('should send message with custom configuration', async () => {
        const { default: axios } = await import('axios');
        discord.configuration = {
            url: 'https://discord.com/api/webhooks/123/abc',
            botusername: 'CustomBot',
            cardcolor: 16711680,
            cardlabel: 'Updates',
        };

        await discord.sendMessage('Test Title', 'Test Body');
        expect(axios).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://discord.com/api/webhooks/123/abc',
            data: {
                username: 'CustomBot',
                embeds: [
                    {
                        title: 'Test Title',
                        color: 16711680,
                        fields: [
                            {
                                name: 'Updates',
                                value: 'Test Body',
                            },
                        ],
                    },
                ],
            },
        });
    });

    test('should validate configuration with avatar URL', async () => {
        const config = {
            url: 'https://discord.com/api/webhooks/123/abc',
            avatarurl: 'https://example.com/avatar.png',
        };

        expect(() => discord.validateConfiguration(config)).not.toThrow();
    });

    test('should validate configuration with empty avatar URL', async () => {
        const config = {
            url: 'https://discord.com/api/webhooks/123/abc',
            avatarurl: '',
        };

        expect(() => discord.validateConfiguration(config)).not.toThrow();
    });

    test('should validate configuration with no avatar URL', async () => {
        const config = {
            url: 'https://discord.com/api/webhooks/123/abc',
        };

        expect(() => discord.validateConfiguration(config)).not.toThrow();
    });

    test('should apply default avatar URL when not set', async () => {
        const config = {
            url: 'https://discord.com/api/webhooks/123/abc',
        };

        const validated = discord.validateConfiguration(config);
        expect(validated.avatarurl).toBe('');
    });

    test('should reject invalid avatar URL (not HTTPS)', async () => {
        const config = {
            url: 'https://discord.com/api/webhooks/123/abc',
            avatarurl: 'http://example.com/avatar.png',
        };

        expect(() => discord.validateConfiguration(config)).toThrow();
    });

    test('should send message with avatar URL', async () => {
        const { default: axios } = await import('axios');
        discord.configuration = {
            url: 'https://discord.com/api/webhooks/123/abc',
            avatarurl:
                'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/whats-up-docker.png',
        };

        await discord.sendMessage('Test Title', 'Test Body');
        expect(axios).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://discord.com/api/webhooks/123/abc',
            data: {
                avatar_url:
                    'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/whats-up-docker.png',
                embeds: [
                    {
                        title: 'Test Title',
                        fields: [
                            {
                                value: 'Test Body',
                            },
                        ],
                    },
                ],
            },
        });
    });

    test('should send message with empty avatar URL by default', async () => {
        const { default: axios } = await import('axios');
        discord.configuration = {
            url: 'https://discord.com/api/webhooks/123/abc',
            avatarurl: '',
        };

        await discord.sendMessage('Test Title', 'Test Body');
        expect(axios).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://discord.com/api/webhooks/123/abc',
            data: {
                avatar_url: '',
                embeds: [
                    {
                        title: 'Test Title',
                        fields: [
                            {
                                value: 'Test Body',
                            },
                        ],
                    },
                ],
            },
        });
    });

    test('should send message without avatar URL in configuration', async () => {
        const { default: axios } = await import('axios');
        discord.configuration = {
            url: 'https://discord.com/api/webhooks/123/abc',
        };

        await discord.sendMessage('Test Title', 'Test Body');
        expect(axios).toHaveBeenCalledWith({
            method: 'POST',
            url: 'https://discord.com/api/webhooks/123/abc',
            data: {
                embeds: [
                    {
                        title: 'Test Title',
                        fields: [
                            {
                                value: 'Test Body',
                            },
                        ],
                    },
                ],
            },
        });
    });

    test('should include changelog URL in discord message when container has changelogUrl (#1501)', async () => {
        const { default: axios } = await import('axios');
        const { validate: validateContainer } =
            await import('../../../model/container');
        discord.configuration = discord.validateConfiguration({
            url: 'https://discord.com/api/webhooks/123/abc',
        });

        const testContainer = validateContainer({
            id: 'c-1',
            name: 'my-service',
            watcher: 'local',
            image: {
                id: 'img-1',
                name: 'custom/my-service',
                registry: { name: 'hub', url: 'https://hub' },
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            labels: {
                'wud.link.changelog':
                    'https://github.com/my-org/my-service/releases/tag/v${tag}',
            },
            result: {
                tag: '2.0.0',
            },
        });

        await discord.trigger(testContainer);
        expect(axios).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'POST',
                url: 'https://discord.com/api/webhooks/123/abc',
                data: expect.objectContaining({
                    embeds: [
                        expect.objectContaining({
                            fields: [
                                expect.objectContaining({
                                    value: expect.stringContaining(
                                        'https://github.com/my-org/my-service/releases/tag/v2.0.0',
                                    ),
                                }),
                            ],
                        }),
                    ],
                }),
            }),
        );
    });

    test('should split a long batch into fields and messages that Discord accepts', async () => {
        const { default: axios } = await import('axios');
        discord.configuration = discord.validateConfiguration({
            url: 'https://discord.com/api/webhooks/123/abc',
            cardlabel: 'Updates',
        });
        const containers = Array.from({ length: 80 }, (_, index) => ({
            name: `service-${index}`,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '2.0.0',
            },
            result: { link: `https://example.com/service-${index}/changelog` },
        }));

        await discord.triggerBatch(containers);

        const embeds = (axios as unknown as jest.Mock).mock.calls.map(
            ([{ data }]) => data.embeds[0],
        );
        expect(embeds.length).toBeGreaterThan(1);
        embeds.forEach(({ title, fields }) => {
            expect(title).toBe('80 updates available');
            expect(fields[0].name).toBe('Updates');
            fields.forEach(({ value }) =>
                expect(value.length).toBeLessThanOrEqual(1024),
            );
            expect(
                fields.reduce(
                    (total, { name, value }) =>
                        total + name.length + value.length,
                    title.length,
                ),
            ).toBeLessThanOrEqual(6000);
        });
        const lines = embeds
            .flatMap(({ fields }) => fields)
            .flatMap(({ value }) => value.split('\n'))
            .filter((line) => line !== '');
        expect(lines).toEqual(
            discord
                .renderBatchBody(containers)
                .split('\n')
                .filter((line) => line !== ''),
        );
    });

    test('should cut a line that is longer than a field', async () => {
        const { default: axios } = await import('axios');
        discord.configuration = {
            url: 'https://discord.com/api/webhooks/123/abc',
        };

        await discord.sendMessage('Test Title', 'x'.repeat(1500));

        const [{ data }] = (axios as unknown as jest.Mock).mock.calls[0];
        expect(data.embeds[0].fields.map(({ value }) => value.length)).toEqual([
            1024, 476,
        ]);
    });
});
