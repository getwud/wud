import { Container, ContainerResult, validate } from '../model/container';
import {
    Registry,
    RegistryImageConfig,
    RegistryManifest,
    UnsupportedArtifactError,
} from '../registries/Registry';
import { resolveCandidateUpdate } from './candidateResolution';
import * as imageConfig from './imageConfig';
import { closeDatabase, getSqlite, initDatabase } from '../store/db';
import { insertContainer, updateContainer } from '../store/container';

function makeContainer(overrides: Record<string, unknown> = {}): Container {
    return validate({
        id: 'c1',
        name: 'app',
        watcher: 'local',
        image: {
            id: 'img1',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: 'org/app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        ...overrides,
    });
}

function makeRegistry(
    manifests: Record<string, RegistryManifest | Error>,
    configs: Record<string, RegistryImageConfig | Error> = {},
): Registry & {
    getImageManifestDigest: jest.Mock;
    getImageConfig: jest.Mock;
} {
    const getImageManifestDigest = jest.fn(async (image) => {
        const entry = manifests[image.tag.value];
        if (!entry) {
            throw new Error(`Unexpected tag ${image.tag.value}`);
        }
        if (entry instanceof Error) {
            throw entry;
        }
        return entry;
    });
    const getImageConfig = jest.fn(async (_image, manifestDigest: string) => {
        const entry = configs[manifestDigest];
        if (!entry) {
            return {};
        }
        if (entry instanceof Error) {
            throw entry;
        }
        return entry;
    });

    return {
        getImageManifestDigest,
        getImageConfig,
    } as unknown as Registry & {
        getImageManifestDigest: jest.Mock;
        getImageConfig: jest.Mock;
    };
}

const hoursAgo = (hours: number) =>
    new Date(Date.now() - hours * 3600 * 1000).toISOString();
const daysAgo = (days: number) =>
    new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

describe('resolveCandidateUpdate', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('returns empty object when tagsCandidates is empty', async () => {
        const registryProvider = makeRegistry({});
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: [],
            result,
        });

        expect(resolution).toEqual({});
        expect(registryProvider.getImageManifestDigest).not.toHaveBeenCalled();
    });

    test('uses legacy latest fast-path when delayStrategy is latest or unset', async () => {
        const registryProvider = makeRegistry(
            {
                '1.2.0': { digest: 'sha256:aaa', version: 2 },
                '1.1.0': { digest: 'sha256:bbb', version: 2 },
            },
            {
                'sha256:aaa': { created: hoursAgo(1) },
            },
        );
        const container = makeContainer({ delay: '7d' });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.2.0', '1.1.0'],
            result,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(result.tag).toBe('1.2.0');
        expect(result.digest).toBe('sha256:aaa');
        expect(result.candidates).toEqual({ minor: '1.2.0' });
        // Did not pass allowHeadCache on fast path
        expect(registryProvider.getImageManifestDigest).toHaveBeenCalledWith(
            expect.objectContaining({
                tag: expect.objectContaining({ value: '1.2.0' }),
            }),
            undefined,
            false,
        );
    });

    test('uses fast-path when delayStrategy=matured but no positive delay is configured', async () => {
        const registryProvider = makeRegistry(
            {
                '1.2.0': { digest: 'sha256:aaa', version: 2 },
            },
            {
                'sha256:aaa': { created: hoursAgo(1) },
            },
        );
        const container = makeContainer({
            delay: '0s',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.2.0'],
            result,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(resolution.matured).toBeUndefined();
    });

    test('matured strategy skips immature tags and picks newest matured tag', async () => {
        const created120 = daysAgo(10);
        const registryProvider = makeRegistry(
            {
                '1.4.0': { digest: 'sha256:140', version: 2 },
                '1.3.0': { digest: 'sha256:130', version: 2 },
                '1.2.0': { digest: 'sha256:120', version: 2 },
                '1.1.0': { digest: 'sha256:110', version: 2 },
            },
            {
                'sha256:140': { created: daysAgo(1) },
                'sha256:130': { created: daysAgo(3) },
                'sha256:120': { created: created120, version: '1.2.0' },
                'sha256:110': { created: daysAgo(20) },
            },
        );
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.4.0', '1.3.0', '1.2.0', '1.1.0'],
            result,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(resolution.matured).toBe(true);
        expect(result.tag).toBe('1.2.0');
        expect(result.digest).toBe('sha256:120');
        expect(result.created).toBe(created120);
        expect(result.version).toBe('1.2.0');
        expect(result.candidates).toEqual({ minor: '1.2.0' });
        // 1.1.0 was never probed because 1.2.0 matured
        expect(registryProvider.getImageManifestDigest).toHaveBeenCalledTimes(
            3,
        );
        expect(registryProvider.getImageManifestDigest).toHaveBeenCalledWith(
            expect.objectContaining({
                tag: expect.objectContaining({ value: '1.4.0' }),
            }),
            undefined,
            false,
            { allowHeadCache: true },
        );
    });

    test('matured strategy respects per-SemVer delays and short-circuits 0s without getImageConfig', async () => {
        const registryProvider = makeRegistry(
            {
                '2.0.0': { digest: 'sha256:200', version: 2 },
                '1.1.0': { digest: 'sha256:110', version: 2 },
                '1.0.2': { digest: 'sha256:102', version: 2 },
            },
            {
                'sha256:200': { created: daysAgo(2) },
                'sha256:110': { created: daysAgo(2) },
                'sha256:102': { created: hoursAgo(1) },
            },
        );
        const container = makeContainer({
            delayMajor: '7d',
            delayMinor: '1d',
            delayPatch: '0s',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['2.0.0', '1.1.0', '1.0.2'],
            result,
        });

        expect(resolution.tag).toBe('1.1.0');
        expect(resolution.matured).toBe(true);
        // 1.0.2 is resolved as patch candidate and short-circuits because delayPatch=0s
        expect(result.candidates).toEqual({
            minor: '1.1.0',
            patch: '1.0.2',
        });
        // getImageConfig called for 2.0.0 and 1.1.0, NOT for 1.0.2 (0s short-circuit)
        expect(registryProvider.getImageConfig).toHaveBeenCalledTimes(2);
    });

    test('matured strategy skips UnsupportedArtifactError and selects matured tag', async () => {
        const logContainer = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        };
        const registryProvider = makeRegistry(
            {
                '1.3.0': new UnsupportedArtifactError('helm chart'),
                '1.2.0': { digest: 'sha256:120', version: 2 },
                '1.1.0': { digest: 'sha256:110', version: 2 },
            },
            {
                'sha256:120': { created: hoursAgo(2) },
                'sha256:110': { created: daysAgo(5) },
            },
        );
        const container = makeContainer({
            delay: '1d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.3.0', '1.2.0', '1.1.0'],
            result,
            logContainer,
        });

        expect(resolution.tag).toBe('1.1.0');
        expect(resolution.matured).toBe(true);
        expect(logContainer.info).toHaveBeenCalledWith(
            expect.stringContaining('1.3.0'),
        );
    });

    test('matured strategy falls back to firstValid when no tag has matured', async () => {
        const created120 = hoursAgo(2);
        const registryProvider = makeRegistry(
            {
                '1.2.0': { digest: 'sha256:120', version: 2 },
                '1.1.0': { digest: 'sha256:110', version: 2 },
            },
            {
                'sha256:120': { created: created120 },
                'sha256:110': { created: hoursAgo(5) },
            },
        );
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.2.0', '1.1.0'],
            result,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(resolution.matured).toBe(false);
        expect(result.tag).toBe('1.2.0');
        expect(result.created).toBe(created120);
    });

    test('matured strategy honors maxCandidates budget and falls back to firstValid', async () => {
        const logContainer = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        };
        const registryProvider = makeRegistry(
            {
                '1.3.0': { digest: 'sha256:130', version: 2 },
                '1.2.0': { digest: 'sha256:120', version: 2 },
                '1.1.0': { digest: 'sha256:110', version: 2 },
            },
            {
                'sha256:130': { created: hoursAgo(1) },
                'sha256:120': { created: hoursAgo(2) },
                'sha256:110': { created: daysAgo(10) },
            },
        );
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.3.0', '1.2.0', '1.1.0'],
            result,
            logContainer,
            maxCandidates: 2,
        });

        expect(resolution.tag).toBe('1.3.0');
        expect(resolution.matured).toBe(false);
        expect(registryProvider.getImageManifestDigest).toHaveBeenCalledTimes(
            2,
        );
        expect(logContainer.debug).toHaveBeenCalledWith(
            expect.stringContaining('probe limit (2)'),
        );
    });

    test('matured strategy warns and falls back to firstValid on registry error after firstValid', async () => {
        const logContainer = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        };
        const registryProvider = makeRegistry(
            {
                '1.3.0': { digest: 'sha256:130', version: 2 },
                '1.2.0': new Error('HTTP 429 Too Many Requests'),
                '1.1.0': { digest: 'sha256:110', version: 2 },
            },
            {
                'sha256:130': { created: hoursAgo(1) },
            },
        );
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.3.0', '1.2.0', '1.1.0'],
            result,
            logContainer,
        });

        expect(resolution.tag).toBe('1.3.0');
        expect(resolution.matured).toBe(false);
        expect(logContainer.warn).toHaveBeenCalledWith(
            expect.stringContaining('falling back to 1.3.0'),
        );
    });

    test('matured strategy propagates registry error when it happens before firstValid', async () => {
        const registryProvider = makeRegistry({
            '1.3.0': new Error('Network error'),
        });
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        await expect(
            resolveCandidateUpdate({
                registryProvider,
                container,
                tagsCandidates: ['1.3.0'],
                result,
            }),
        ).rejects.toThrow('Network error');
    });

    test('matured strategy falls back to firstValid when getImageConfig fails on first candidate', async () => {
        const logContainer = {
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        };
        const registryProvider = makeRegistry(
            {
                '1.2.0': { digest: 'sha256:120', version: 2 },
            },
            {
                'sha256:120': new Error('Config blob 429'),
            },
        );
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.2.0'],
            result,
            logContainer,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(resolution.matured).toBe(false);
        expect(logContainer.warn).toHaveBeenCalledWith(
            expect.stringContaining('Config blob 429'),
        );
    });

    test('matured strategy calls resolveCandidateConfig when wud.version.source is active and disables allowHeadCache', async () => {
        const resolveCandidateConfigSpy = jest
            .spyOn(imageConfig, 'resolveCandidateConfig')
            .mockResolvedValue();
        const registryProvider = makeRegistry(
            {
                '1.2.0': { digest: 'sha256:120', version: 2 },
            },
            {
                'sha256:120': { created: daysAgo(10) },
            },
        );
        const container = makeContainer({
            delay: '1d',
            delayStrategy: 'matured',
            labels: {
                'wud.version.source': 'label:org.opencontainers.image.version',
            },
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.2.0'],
            result,
            selectVersion: true,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(registryProvider.getImageManifestDigest).toHaveBeenCalledWith(
            expect.anything(),
            undefined,
            true,
            undefined,
        );
        expect(resolveCandidateConfigSpy).toHaveBeenCalledTimes(1);
    });

    test('matured strategy treats missing created date as matured', async () => {
        const registryProvider = makeRegistry(
            {
                '1.2.0': { digest: 'sha256:120', version: 2 },
            },
            {
                'sha256:120': {},
            },
        );
        const container = makeContainer({
            delay: '7d',
            delayStrategy: 'matured',
        });
        const result: ContainerResult = { tag: '1.0.0' };

        const resolution = await resolveCandidateUpdate({
            registryProvider,
            container,
            tagsCandidates: ['1.2.0'],
            result,
        });

        expect(resolution.tag).toBe('1.2.0');
        expect(resolution.matured).toBe(true);
    });
});

describe('resolveCandidateUpdate with delayStrategy=matured and delayFrom=detected', () => {
    const DAY = 24 * 3600 * 1000;
    const START = Date.parse('2026-01-01T00:00:00.000Z');
    const digestOf = (char: string) => `sha256:${char.repeat(64)}`;
    const manifest = (char: string): RegistryManifest => ({
        digest: digestOf(char),
        version: 2,
        // Forged creation date: must never shorten the cool-down
        created: '2020-01-01T00:00:00.000Z',
    });

    beforeEach(() => {
        closeDatabase();
        initDatabase(':memory:');
        jest.useFakeTimers({ now: START });
    });

    afterEach(() => {
        jest.useRealTimers();
        closeDatabase();
    });

    const detectedContainer = (overrides: Record<string, unknown> = {}) =>
        makeContainer({
            delay: '7d',
            delayFrom: 'detected',
            delayStrategy: 'matured',
            ...overrides,
        });

    async function scan(
        day: number,
        tags: Record<string, RegistryManifest | Error>,
        container = detectedContainer(),
    ) {
        jest.setSystemTime(START + day * DAY);
        const result: ContainerResult = { tag: '1.0.0' };
        const resolution = await resolveCandidateUpdate({
            registryProvider: makeRegistry(tags),
            container,
            tagsCandidates: Object.keys(tags),
            result,
        });
        return { result, resolution };
    }

    test('a newer release does not restart the cool-down of the previous one', async () => {
        const first = await scan(0, { '1.0.1': manifest('a') });
        expect(first.resolution.matured).toBe(false);

        const second = await scan(5, {
            '1.0.2': manifest('b'),
            '1.0.1': manifest('a'),
        });
        expect(second.resolution).toMatchObject({
            tag: '1.0.2',
            matured: false,
        });

        const third = await scan(7, {
            '1.0.2': manifest('b'),
            '1.0.1': manifest('a'),
        });
        expect(third.resolution).toMatchObject({ tag: '1.0.1', matured: true });
        expect(third.result).toMatchObject({
            tag: '1.0.1',
            digest: digestOf('a'),
            detectedAt: new Date(START).toISOString(),
        });
    });

    test('a tag moved to another digest starts a new cool-down', async () => {
        await scan(0, { '1.0.1': manifest('a') });
        const moved = await scan(7, { '1.0.1': manifest('b') });
        expect(moved.resolution.matured).toBe(false);
        expect(moved.result.detectedAt).toBe(
            new Date(START + 7 * DAY).toISOString(),
        );
        const matured = await scan(14, { '1.0.1': manifest('b') });
        expect(matured.resolution.matured).toBe(true);
    });

    test('a withdrawn tag is never offered, even when it had matured', async () => {
        await scan(0, { '1.0.1': manifest('a') });
        const withdrawn = await scan(8, { '1.0.2': manifest('b') });
        expect(withdrawn.resolution).toMatchObject({
            tag: '1.0.2',
            matured: false,
        });
    });

    test('a recreated container keeps the detection times of its image', async () => {
        await scan(0, { '1.0.1': manifest('a') });
        const recreated = await scan(
            7,
            { '1.0.1': manifest('a') },
            detectedContainer({ id: 'c2' }),
        );
        expect(recreated.resolution.matured).toBe(true);
    });

    test('detection times are not shared between images', async () => {
        await scan(0, { '1.0.1': manifest('a') });
        const container = detectedContainer();
        container.image.name = 'org/other';
        const other = await scan(7, { '1.0.1': manifest('a') }, container);
        expect(other.resolution.matured).toBe(false);
    });

    test('keeps the running cool-down when the strategy is switched to matured', async () => {
        const container = detectedContainer({
            result: {
                tag: '1.0.1',
                digest: digestOf('a'),
                detectedAt: new Date(START).toISOString(),
            },
        });
        const switched = await scan(7, { '1.0.1': manifest('a') }, container);
        expect(switched.resolution.matured).toBe(true);
    });

    test('tracks tags when the registry provider cannot resolve digests', async () => {
        const run = async (day: number) => {
            jest.setSystemTime(START + day * DAY);
            return resolveCandidateUpdate({
                registryProvider: {} as Registry,
                container: detectedContainer(),
                tagsCandidates: ['1.0.1'],
                result: { tag: '1.0.0' },
            });
        };
        expect((await run(0)).matured).toBe(false);
        expect((await run(7)).matured).toBe(true);
    });

    test('honors per-SemVer delays', async () => {
        const container = detectedContainer({
            delayPatch: '2d',
            delayMinor: '14d',
        });
        const tags = { '1.1.0': manifest('b'), '1.0.1': manifest('a') };
        await scan(0, tags, container);
        const patch = await scan(2, tags, container);
        expect(patch.resolution).toMatchObject({ tag: '1.0.1', matured: true });
        const minor = await scan(14, tags, container);
        expect(minor.resolution).toMatchObject({ tag: '1.1.0', matured: true });
    });

    test('holds the candidate when the detection store is unavailable', async () => {
        closeDatabase();
        const { resolution, result } = await scan(0, {
            '1.0.1': manifest('a'),
        });
        expect(resolution).toMatchObject({ tag: '1.0.1', matured: false });
        expect(result.detectedAt).toBe(new Date(START).toISOString());
    });

    test('the stored container is released with the detection time of the selected tag', async () => {
        const container = detectedContainer();
        insertContainer(container);
        for (const [day, tags] of [
            [0, { '1.0.1': manifest('a') }],
            [5, { '1.0.2': manifest('b'), '1.0.1': manifest('a') }],
        ] as [number, Record<string, RegistryManifest>][]) {
            const { result } = await scan(day, tags, container);
            const stored = updateContainer({ ...container, result });
            expect(stored.updateAvailable).toBe(false);
            expect(stored.isCoolingDown).toBe(true);
        }

        // Switching back to 1.0.1 inserts a new history row: it must keep day 0
        const { result } = await scan(
            7,
            { '1.0.2': manifest('b'), '1.0.1': manifest('a') },
            container,
        );
        const released = updateContainer({ ...container, result });
        expect(released.result?.tag).toBe('1.0.1');
        expect(released.result?.detectedAt).toBe(new Date(START).toISOString());
        expect(released.updateAvailable).toBe(true);
    });

    test('drops detections not seen for a year and keeps recent ones', async () => {
        await scan(0, { '1.0.1': manifest('a') });
        await scan(300, { '1.0.2': manifest('b') });
        await scan(366, { '1.0.3': manifest('c') });
        const tags = getSqlite()
            .prepare('SELECT tag FROM candidate_detections ORDER BY tag')
            .all();
        expect(tags).toEqual([{ tag: '1.0.2' }, { tag: '1.0.3' }]);
    });
});
