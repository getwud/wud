import type { Container, ContainerImage } from '../model/container';
import type { VerifiedImageEvidence } from '../registries/versionEvidenceRegistry';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import {
    classificationTarget,
    resolveClassificationTarget,
    UpdateClassificationCache,
} from './updateClassification';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const image: ContainerImage = {
    id: sha('a'),
    registry: {
        name: 'ghcr.public',
        url: 'https://ghcr.io/v2',
    },
    name: 'example/application',
    os: 'linux',
    architecture: 'amd64',
    tag: { value: 'latest', semver: false },
    digest: {
        watch: true,
        value: sha('1'),
    },
    version: '1.2.3',
};

function container(digest = sha('2'), id = 'test-container'): Container {
    return {
        id,
        image: structuredClone(image),
        updateAvailable: true,
        updateKind: {
            kind: 'digest',
            localValue: sha('1'),
            remoteValue: digest,
        },
        result: {
            tag: 'latest',
            digest,
            version: '1.2.4',
        },
    } as Container;
}

const known: EnrichedClassification = {
    classification: 'dependency_update',
    meaningful: true,
    reason: 'Verified package change',
    applicationChanged: false,
    changes: [
        {
            package: 'example',
            type: 'apk',
            before: '1.0.0-r0',
            after: '1.0.1-r0',
        },
    ],
};

const unknown: EnrichedClassification = {
    classification: 'unverified',
    meaningful: null,
    reason: 'Insufficient evidence',
    applicationChanged: null,
    changes: [],
};

function fixture(
    manifest = sha('1'),
    config = sha('a'),
): VerifiedImageEvidence {
    return {
        identity: {
            registry: image.registry.url,
            repository: image.name,
            os: image.os,
            architecture: image.architecture,
            manifest,
            config,
        },
        configBytes: Buffer.alloc(0),
    };
}

function transport() {
    return {
        image: jest.fn(async () => fixture()),
        raw: jest.fn(async (): Promise<Buffer> => {
            throw new Error('Unexpected raw lookup');
        }),
        inventory: jest.fn(async (): Promise<Buffer> => {
            throw new Error('Unexpected inventory lookup');
        }),
        publisher: jest.fn(async () => undefined),
        base: jest.fn(async () => fixture()),
        security: jest.fn(async () => undefined),
        releases: jest.fn(async () => undefined),
    };
}

describe('Classification target identity', () => {
    test('captures exact immutable candidate', () => {
        const target = classificationTarget(container());

        expect(target?.installedReference).toBe(sha('1'));
        expect(target?.availableReference).toBe(sha('2'));
        expect(target?.candidateTag).toBe('latest');
    });

    test('changes cache key when candidate changes', () => {
        expect(classificationTarget(container())?.key).not.toBe(
            classificationTarget(container(sha('3')))?.key,
        );
    });

    test('changes cache key when observed versions change', () => {
        const current = container();
        const previous = classificationTarget(current);

        current.result!.version = '1.2.5';

        expect(classificationTarget(current)?.key).not.toBe(previous?.key);
    });

    test('rejects stale digest update kind', () => {
        const current = container();

        current.updateKind!.remoteValue = sha('3');

        expect(classificationTarget(current)).toBeUndefined();
    });

    test('rejects a different candidate channel', () => {
        const current = container();

        current.result!.tag = 'next';

        expect(classificationTarget(current)).toBeUndefined();
    });

    test('rejects a tag-based update', () => {
        const current = container();

        current.updateKind!.kind = 'tag';

        expect(classificationTarget(current)).toBeUndefined();
    });

    test('rejects unsupported registry', () => {
        const current = container();

        current.image.registry.url = 'https://registry.example/v2';

        expect(classificationTarget(current)).toBeUndefined();
    });

    test('rejects mutable installed identity', () => {
        const current = container();

        current.image.id = 'latest';

        expect(classificationTarget(current)).toBeUndefined();
    });

    test('does not retain mutable image object', () => {
        const current = container();

        const target = classificationTarget(current);

        current.image.version = 'changed';

        expect(target?.image.version).toBe('1.2.3');
    });
});

describe('Evidence coordinator', () => {
    test('identical images skip all publisher providers', async () => {
        const network = transport();

        const result = await resolveClassificationTarget(
            classificationTarget(container())!,
            network,
        );

        expect(result?.classification).toBe('identical_platform_image');

        expect(network.raw).not.toHaveBeenCalled();
        expect(network.inventory).not.toHaveBeenCalled();
        expect(network.publisher).not.toHaveBeenCalled();
        expect(network.base).not.toHaveBeenCalled();
        expect(network.security).not.toHaveBeenCalled();
        expect(network.releases).not.toHaveBeenCalled();
    });

    test('keeps unsupported publisher changes unverified', async () => {
        const network = transport();

        network.image
            .mockResolvedValueOnce(fixture())
            .mockResolvedValueOnce(fixture(sha('2'), sha('b')));

        const result = await resolveClassificationTarget(
            classificationTarget(container())!,
            network,
        );

        expect(result?.meaningful).toBeNull();

        expect(network.inventory).not.toHaveBeenCalled();
        expect(network.publisher).not.toHaveBeenCalled();
        expect(network.security).not.toHaveBeenCalled();
    });

    test('registry failures do not escape the coordinator', async () => {
        const network = transport();

        network.image.mockRejectedValueOnce(new Error('Offline'));

        expect(
            await resolveClassificationTarget(
                classificationTarget(container())!,
                network,
            ),
        ).toBeUndefined();
    });

    test('optional release failures preserve unknown fallback', async () => {
        const network = transport();

        network.image
            .mockResolvedValueOnce(fixture())
            .mockResolvedValueOnce(fixture(sha('2'), sha('b')));

        network.releases.mockRejectedValueOnce(new Error('Rate limited'));

        expect(
            (
                await resolveClassificationTarget(
                    classificationTarget(container())!,
                    network,
                )
            )?.meaningful,
        ).toBeNull();
    });
});

describe('Bounded classification cache', () => {
    test('caches exact candidate and isolates returned values', async () => {
        const resolve = jest.fn(async () => known);

        const cache = new UpdateClassificationCache(resolve, () => 0);

        const current = container();

        await cache.request(current);

        const result = cache.read(current)!;

        expect(result).toEqual(known);

        result.changes[0].package = 'modified';

        expect(cache.read(current)?.changes[0].package).toBe('example');

        expect(cache.request(current)).toBeUndefined();
        expect(resolve).toHaveBeenCalledTimes(1);

        expect(cache.read(container(sha('3')))).toBeUndefined();
    });

    test('single-flight execution replaces stale pending candidate', async () => {
        let now = 0;

        let complete: (value: EnrichedClassification) => void = () => undefined;

        const first = new Promise<EnrichedClassification>((resolve) => {
            complete = resolve;
        });

        const resolve = jest
            .fn(async () => known)
            .mockImplementationOnce(() => first);

        const cache = new UpdateClassificationCache(resolve, () => now);

        const old = container();
        const intermediate = container(sha('3'));
        const newest = container(sha('4'));

        const job = cache.request(old);

        expect(cache.request(intermediate)).toBeUndefined();

        expect(cache.request(newest)).toBeUndefined();

        complete(known);
        await job;

        expect(cache.read(newest)).toBeUndefined();

        now = 60000;

        await cache.request(newest);

        expect(resolve).toHaveBeenCalledTimes(2);

        expect(resolve.mock.calls).toHaveLength(2);

        expect(cache.read(intermediate)).toBeUndefined();

        expect(cache.read(newest)).toEqual(known);
    });

    test('deduplicates matching targets across container IDs', async () => {
        const resolve = jest.fn(async () => known);

        const cache = new UpdateClassificationCache(resolve, () => 0);

        await cache.request(container());

        expect(cache.read(container(sha('2'), 'second'))).toEqual(known);

        expect(resolve).toHaveBeenCalledTimes(1);
    });

    test('unknown evidence receives bounded retry TTL', async () => {
        let now = 0;

        const resolve = jest.fn(async () => unknown);

        const cache = new UpdateClassificationCache(resolve, () => now);

        const current = container();

        await cache.request(current);

        now = 14 * 60000;

        expect(cache.read(current)).toEqual(unknown);
        expect(cache.request(current)).toBeUndefined();

        now = 15 * 60000;

        expect(cache.read(current)).toBeUndefined();

        await cache.request(current);

        expect(resolve).toHaveBeenCalledTimes(2);
    });

    test('negative caches failed resolver requests', async () => {
        let now = 0;

        const resolve = jest.fn(async () => {
            throw new Error('Offline');
        });

        const cache = new UpdateClassificationCache(resolve, () => now);

        const current = container();

        await cache.request(current);

        now = 60000;

        expect(cache.request(current)).toBeUndefined();

        now = 15 * 60000;

        await cache.request(current);

        expect(resolve).toHaveBeenCalledTimes(2);
    });

    test('expires verified results after six hours', async () => {
        let now = 0;

        const resolve = jest.fn(async () => known);

        const cache = new UpdateClassificationCache(resolve, () => now);

        const current = container();

        await cache.request(current);

        now = 6 * 3600000 - 1;

        expect(cache.read(current)).toEqual(known);

        now++;

        expect(cache.read(current)).toBeUndefined();
    });

    test('does not expose cached result for removed update', async () => {
        const resolve = jest.fn(async () => known);

        const cache = new UpdateClassificationCache(resolve, () => 0);

        const current = container();

        await cache.request(current);

        current.updateAvailable = false;

        expect(cache.read(current)).toBeUndefined();
    });

    test('bounds completed cache entries', async () => {
        let now = 0;

        const resolve = jest.fn(async () => known);

        const cache = new UpdateClassificationCache(resolve, () => now);

        const first = container();

        await cache.request(first);

        for (let index = 0; index < 128; index++) {
            now += 60000;

            const digest = `sha256:${(index + 100)
                .toString(16)
                .padStart(64, '0')}`;

            await cache.request(container(digest));
        }

        expect(cache.read(first)).toBeUndefined();

        expect(resolve).toHaveBeenCalledTimes(129);
    });
});
