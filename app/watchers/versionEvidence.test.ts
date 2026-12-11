import type { Container } from '../model/container';
import type {
    ResolvedVersions,
    ResolvedVersion,
} from '../registries/versionEvidenceProviders';
import { VersionEvidenceCache, withVersionEvidence } from './versionEvidence';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const initialTime = 1_800_000_000_000;

function fixture(): Container {
    return {
        id: 'container-id',
        name: 'example',
        watcher: 'example-watcher',
        image: {
            id: sha('b'),
            registry: {
                name: 'hub.example',
                url: 'https://registry-1.docker.io/v2',
            },
            name: 'louislam/uptime-kuma',
            os: 'linux',
            architecture: 'amd64',
            tag: {
                value: '2',
                semver: false,
            },
            digest: {
                watch: true,
                value: sha('a'),
            },
        },
        updateAvailable: false,
    } as Container;
}

function evidence(): ResolvedVersions {
    const installed: ResolvedVersion = {
        kind: 'release_alias',
        version: '2.5.13',
        releaseTag: '2.5.13',
        imageTag: '2.5.13',
        reference: sha('a'),
        identity: {
            registry: 'https://registry-1.docker.io/v2',
            repository: 'louislam/uptime-kuma',
            os: 'linux',
            architecture: 'amd64',
            manifest: sha('a'),
            config: sha('b'),
        },
        verifiedAt: initialTime,
    };

    return { installed };
}

describe('Bounded native version evidence cache', () => {
    let now: number;

    beforeEach(() => {
        now = initialTime;
    });

    test('returns cached evidence without a repeated lookup', async () => {
        const resolver = jest.fn(async () => evidence());
        const cache = new VersionEvidenceCache(resolver, () => now);

        const container = fixture();

        await cache.request(container);

        expect(cache.read(container)).toEqual(evidence());

        now += 60_000;

        expect(cache.request(container)).toBeUndefined();
        expect(resolver).toHaveBeenCalledTimes(1);
    });

    test('deduplicates identical images across watchers', async () => {
        const resolver = jest.fn(async () => evidence());
        const cache = new VersionEvidenceCache(resolver, () => now);

        const container = fixture();

        await cache.request(container);

        expect(
            cache.read({
                ...container,
                id: 'other-container',
                watcher: 'other-watcher',
            }),
        ).toEqual(evidence());
    });

    test('never exposes evidence for changed image identity', async () => {
        const cache = new VersionEvidenceCache(
            async () => evidence(),
            () => now,
        );

        const container = fixture();

        await cache.request(container);

        expect(
            cache.read({
                ...container,
                image: {
                    ...container.image,
                    id: sha('c'),
                },
            }),
        ).toBeUndefined();
    });

    test('isolates different registry instances', async () => {
        const cache = new VersionEvidenceCache(
            async () => evidence(),
            () => now,
        );

        const container = fixture();

        await cache.request(container);

        expect(
            cache.read({
                ...container,
                image: {
                    ...container.image,
                    registry: {
                        ...container.image.registry,
                        name: 'hub.other',
                    },
                },
            }),
        ).toBeUndefined();
    });

    test('expires old evidence after seven days', async () => {
        const cache = new VersionEvidenceCache(
            async () => evidence(),
            () => now,
        );

        const container = fixture();

        await cache.request(container);

        now += 7 * 86400_000;

        expect(cache.read(container)).toBeUndefined();
    });

    test('limits optional resolution to one active job', async () => {
        let release: (value: ResolvedVersions) => void = () => undefined;

        const resolver = jest.fn(
            () =>
                new Promise<ResolvedVersions>((resolve) => {
                    release = resolve;
                }),
        );

        const cache = new VersionEvidenceCache(resolver, () => now);

        const first = cache.request(fixture());

        await Promise.resolve();

        now += 60_000;

        expect(cache.request(fixture())).toBeUndefined();

        release(evidence());

        await first;

        expect(resolver).toHaveBeenCalledTimes(1);
    });

    test('limits new jobs to one per minute', async () => {
        const resolver = jest.fn(async () => evidence());

        const cache = new VersionEvidenceCache(resolver, () => now);

        await cache.request(fixture());

        const other = fixture();
        other.image.id = sha('f');

        expect(cache.request(other)).toBeUndefined();

        now += 60_000;

        await cache.request(other);

        expect(resolver).toHaveBeenCalledTimes(2);
    });

    test('backs off failed lookups and returns no evidence', async () => {
        const resolver = jest.fn(async () => {
            throw new Error('Unavailable');
        });

        const cache = new VersionEvidenceCache(resolver, () => now);

        const container = fixture();

        await cache.request(container);

        expect(cache.read(container)).toBeUndefined();

        now += 60_000;

        expect(cache.request(container)).toBeUndefined();

        now += 15 * 60_000;

        await cache.request(container);

        expect(resolver).toHaveBeenCalledTimes(2);
    });

    test('does not query unsupported repositories', () => {
        const resolver = jest.fn(async () => evidence());

        const cache = new VersionEvidenceCache(resolver);

        const container = fixture();

        container.image.name = 'example/unsupported';

        expect(cache.request(container)).toBeUndefined();
        expect(resolver).not.toHaveBeenCalled();
    });

    test('disabled feature preserves the original API object', () => {
        const container = fixture();

        expect(withVersionEvidence(container)).toBe(container);
    });
});

describe('Independent evidence lifecycle', () => {
    let now: number;

    type Resolver = ConstructorParameters<typeof VersionEvidenceCache>[0];

    type Target = Parameters<Resolver>[0];

    beforeEach(() => {
        now = initialTime;
    });

    function candidateContainer(reference = sha('c')): Container {
        return {
            ...fixture(),
            updateAvailable: true,
            updateKind: {
                kind: 'digest',
                localValue: sha('a'),
                remoteValue: reference,
            },
            result: {
                tag: '2',
                digest: reference,
            },
        };
    }

    function availableProof(reference: string): ResolvedVersion {
        const installed = evidence().installed!;

        return {
            ...installed,
            reference,
            identity: {
                ...installed.identity,
                manifest: reference,
                config: sha('d'),
            },
        };
    }

    function resolveProofs(target: Target): ResolvedVersions {
        return {
            ...(target.installedReference ? evidence() : {}),
            ...(target.availableReference
                ? {
                      available: availableProof(target.availableReference),
                  }
                : {}),
        };
    }

    test('preserves installed evidence when candidate digest changes', async () => {
        const cache = new VersionEvidenceCache(
            async (target) => resolveProofs(target),
            () => now,
        );

        await cache.request(candidateContainer());

        expect(cache.read(candidateContainer())?.available).toBeDefined();

        const changed = candidateContainer(sha('f'));

        expect(cache.read(changed)?.installed).toEqual(evidence().installed);

        expect(cache.read(changed)?.available).toBeUndefined();
    });

    test('only resolves the missing candidate after a digest change', async () => {
        const resolver = jest.fn(async (target: Target) =>
            resolveProofs(target),
        );

        const cache = new VersionEvidenceCache(resolver, () => now);

        await cache.request(candidateContainer());

        now += 60_000;

        const changed = candidateContainer(sha('f'));

        await cache.request(changed);

        expect(resolver).toHaveBeenCalledTimes(2);

        expect(resolver.mock.calls[1][0]).toMatchObject({
            installedReference: undefined,
            availableReference: sha('f'),
        });

        expect(cache.read(changed)?.available).toMatchObject({
            reference: sha('f'),
        });

        expect(cache.read(changed)?.installed).toEqual(evidence().installed);
    });

    test('preserves installed evidence while candidate is snoozed', async () => {
        const cache = new VersionEvidenceCache(
            async (target) => resolveProofs(target),
            () => now,
        );

        const container = candidateContainer();

        await cache.request(container);

        const snoozed = {
            ...container,
            isSnoozed: true,
        };

        expect(cache.read(snoozed)?.installed).toBeDefined();

        expect(cache.read(snoozed)?.available).toBeUndefined();
    });

    test('preserves installed evidence when a pending update disappears', async () => {
        const cache = new VersionEvidenceCache(
            async (target) => resolveProofs(target),
            () => now,
        );

        await cache.request(candidateContainer());

        expect(cache.read(fixture())).toEqual(evidence());
    });

    test('backs off only the missing candidate proof', async () => {
        const resolver = jest.fn(
            async (target: Target): Promise<ResolvedVersions> =>
                target.installedReference ? evidence() : {},
        );

        const cache = new VersionEvidenceCache(resolver, () => now);

        const container = candidateContainer();

        await cache.request(container);

        now += 60_000;

        expect(cache.request(container)).toBeUndefined();

        expect(cache.read(container)?.installed).toBeDefined();

        now += 15 * 60_000;

        await cache.request(container);

        expect(resolver).toHaveBeenCalledTimes(2);

        expect(resolver.mock.calls[1][0]).toMatchObject({
            installedReference: undefined,
            availableReference: sha('c'),
        });

        expect(cache.read(container)?.installed).toBeDefined();
    });

    test('services queued identities before repeatedly failing ones', async () => {
        const resolver = jest.fn(
            async (target: Target): Promise<ResolvedVersions> => {
                void target;
                return {};
            },
        );

        const cache = new VersionEvidenceCache(resolver, () => now);

        const first = fixture();

        const second = fixture();
        second.image.id = sha('e');

        const third = fixture();
        third.image.id = sha('f');

        await cache.request(first);

        expect(cache.request(second)).toBeUndefined();
        expect(cache.request(third)).toBeUndefined();

        now += 15 * 60_000;

        await cache.request(first);

        expect(resolver.mock.calls[1][0]).toMatchObject({
            image: { id: sha('e') },
        });

        now += 60_000;

        await cache.request(first);

        expect(resolver.mock.calls[2][0]).toMatchObject({
            image: { id: sha('f') },
        });
    });

    test('uses the most recent queued candidate reference', async () => {
        const resolver = jest.fn(
            async (target: Target): Promise<ResolvedVersions> => {
                void target;
                return {};
            },
        );

        const cache = new VersionEvidenceCache(resolver, () => now);

        const first = fixture();
        first.image.id = sha('e');

        await cache.request(first);

        cache.request(candidateContainer(sha('c')));
        cache.request(candidateContainer(sha('f')));

        now += 60_000;

        await cache.request(first);

        expect(resolver.mock.calls[1][0]).toMatchObject({
            availableReference: sha('f'),
        });
    });

    test('expires development evidence after six hours', async () => {
        const resolver = jest.fn(async (target: Target) =>
            resolveProofs(target),
        );

        const cache = new VersionEvidenceCache(resolver, () => now);

        const container = fixture();

        container.image.name = 'qmcgaw/gluetun';
        container.image.tag.value = 'latest';

        await cache.request(container);

        expect(cache.read(container)).toBeDefined();

        now += 6 * 3600_000;

        expect(cache.read(container)).toBeUndefined();
    });
});
