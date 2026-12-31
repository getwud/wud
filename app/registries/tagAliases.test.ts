import { aliasWindow, TagAliasCache } from './tagAliases';
import { HttpError, httpRequest } from '../http/client';
import type { ContainerImage } from '../model/container';
import Registry, { RegistryManifest } from './Registry';

jest.mock('../http/client', () => {
    const actual = jest.requireActual('../http/client');
    return { ...actual, httpRequest: jest.fn() };
});
jest.mock('../prometheus/registry', () => ({
    getSummaryTags: () => ({ observe: jest.fn() }),
}));

const request = jest.mocked(httpRequest);
const image: ContainerImage = {
    id: 'example',
    name: 'owner/app',
    registry: { name: 'hub', url: 'https://registry.example/v2' },
    os: 'linux',
    architecture: 'amd64',
    tag: { value: 'stable', semver: false },
    digest: { watch: true },
};
const repository = image.registry.url + '/' + image.name;
const installed = 'sha256:' + 'a'.repeat(64);
const candidate = 'sha256:' + 'b'.repeat(64);
const index = 'sha256:' + 'c'.repeat(64);
function manifest(digest: string): RegistryManifest {
    return {
        version: 2,
        digest,
        versionTarget: {
            config: {
                digest: installed,
                mediaType: 'application/vnd.oci.image.config.v1+json',
            },
        },
    };
}
function list(tags: string[], link?: string) {
    request.mockResolvedValueOnce({
        status: 200,
        data: { name: image.name, tags },
        headers: { link },
    });
}
function head(digest: string) {
    request.mockResolvedValueOnce({
        status: 200,
        headers: { 'docker-content-digest': digest },
    });
}
let registry: Registry;
const resolve = (target = image) =>
    registry.getTagVersions(target, [manifest(installed), manifest(candidate)]);
beforeEach(() => {
    jest.restoreAllMocks();
    request.mockReset();
    registry = new Registry();
});

test('take the six highest stable versions numerically and include every listed spelling once', () => {
    const tags = Array.from({ length: 11 }, (_, i) => '1.0.' + i);
    expect(aliasWindow([...tags, 'v1.0.10', 'v1.0.10', 'v1.0.4'])).toEqual([
        '1.0.10',
        'v1.0.10',
        '1.0.9',
        '1.0.8',
        '1.0.7',
        '1.0.6',
        '1.0.5',
    ]);
});

test('exclude channels, prereleases, variants and non-canonical versions', () => {
    expect(
        aliasWindow([
            'edge',
            '1',
            '2.3',
            '3.0.4-rc1',
            '2.3.1-alpine',
            '1.2.3.4',
            '1.02.3',
            '1.0.0+meta',
            'V1.2.3',
            '1.2.3 ',
            '9999999999999999999.0.1',
        ]),
    ).toEqual([]);
});

test('a missing platform cannot reuse a known digest or initiate a scan', async () => {
    list(['1.2.0']);
    head(candidate);
    expect(await resolve()).toEqual([undefined, '1.2.0']);
    expect(await resolve({ ...image, architecture: '' })).toEqual([
        undefined,
        undefined,
    ]);
    expect(request).toHaveBeenCalledTimes(2);
});

test('honor the configured page throttle before reading the next alias page', async () => {
    jest.useFakeTimers();
    try {
        registry.configuration.pagethrottle = 500;
        list(['stable'], '<?last=stable>; rel="next"');
        list(['v1.2.0']);
        head(candidate);
        const pending = resolve();
        await jest.advanceTimersByTimeAsync(499);
        expect(request).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(await pending).toEqual([undefined, '1.2.0']);
        expect(request).toHaveBeenCalledTimes(3);
    } finally {
        jest.useRealTimers();
    }
});

test('start at page one despite the update cache, check all spellings and coalesce scans', async () => {
    const getTags = jest.spyOn(registry, 'getTags');
    list(['stable'], '<?n=4&last=stable>; rel="next"');
    list(['1.2.0', 'v1.2.0', '1.1.0']);
    head(candidate);
    head(candidate);
    head(installed);
    const pair = ['1.1.0', '1.2.0'];
    expect(await Promise.all([resolve(), resolve()])).toEqual([pair, pair]);
    expect(getTags).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(5);
    expect(request.mock.calls).toEqual(
        [
            ['GET', repository + '/tags/list?n=1000'],
            ['GET', repository + '/tags/list?n=4&last=stable'],
            ['HEAD', repository + '/manifests/1.2.0'],
            ['HEAD', repository + '/manifests/v1.2.0'],
            ['HEAD', repository + '/manifests/1.1.0'],
        ].map(([method, url]) => [
            expect.objectContaining({ method, url, redirect: 'manual' }),
        ]),
    );
});

test('scan past a match, leave only the ambiguous side unresolved and stop at 12 HEADs', async () => {
    list(Array.from({ length: 8 }, (_, i) => ['1.0.' + i, 'v1.0.' + i]).flat());
    for (let i = 0; i < 12; i++) head(i < 2 ? candidate : installed);
    expect(await resolve()).toEqual([undefined, '1.0.7']);
    expect(request).toHaveBeenCalledTimes(13);
});

test.each([
    '<https://other.example/v2/owner/app/tags/list?n=2>; rel="next"',
    '</v2/other/app/tags/list?last=a>; rel="next"',
    'malformed',
])('reject untrusted pagination %s', async (link) => {
    list(['1.0.0'], link);
    expect(await resolve()).toEqual([undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(1);
});

test('a full page with no continuation cannot prove a complete listing', async () => {
    list(Array.from({ length: 1000 }, (_, i) => '1.0.' + i));
    expect(await resolve()).toEqual([undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(1);
});

test('a lower maxpages limit stops the scan before any HEAD requests', async () => {
    registry.configuration.maxpages = 1;
    list(['1.1.0'], '<?last=1.1.0>; rel="next"');
    expect(await resolve()).toEqual([undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(1);
});

test('authentication failure discards all aliases and never exposes response details', async () => {
    list(['1.1.0', '1.2.0']);
    head(installed);
    request.mockRejectedValueOnce({
        response: { status: 401, data: 'hidden-data' },
    });
    expect(await resolve()).toEqual([undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(3);
});

test('an unseen digest is checked even for the same mutable tag', async () => {
    list(['1.2.0']);
    head(candidate);
    expect(await resolve()).toEqual([undefined, '1.2.0']);
    list(['1.2.1']);
    head(index);
    expect(await registry.getTagVersions(image, [manifest(index)])).toEqual([
        '1.2.1',
    ]);
    expect(request).toHaveBeenCalledTimes(4);
});

test('do not use a truncated listing or any results of an incomplete HEAD scan', async () => {
    list(['1.0.0'], '<?last=1.0.0>; rel="next"');
    list(['1.0.1'], '<?last=1.0.1>; rel="next"');
    expect(await resolve()).toEqual([undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(2);
    list(['1.0.0', '1.0.1']);
    head(candidate);
    head('sha256:short');
    expect(await resolve({ ...image, architecture: 'arm64' })).toEqual([
        undefined,
        undefined,
    ]);
    expect(request).toHaveBeenCalledTimes(5);
});

test('do not retry a 429 or use a partial result, defer new identities through Retry-After', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
    list(['1.2.0', '1.3.0']);
    head(candidate);
    request.mockRejectedValueOnce({
        response: { status: 429, headers: { 'retry-after': '7200' } },
    });
    expect(await resolve()).toEqual([undefined, undefined]);
    clock.mockReturnValue(60 * 60 * 1000);
    expect(await resolve()).toEqual([undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(3);
    clock.mockReturnValue(7200000);
    list(['1.3.0']);
    head(candidate);
    expect(await resolve()).toEqual([undefined, '1.3.0']);
});

test.each([{}, { 'retry-after': '2' }])(
    'throttle new digests after 429 with %p without dropping verified hits',
    async (headers) => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
        list(['1.2.0']);
        head(candidate);
        expect(
            await registry.getTagVersions(image, [manifest(candidate)]),
        ).toEqual(['1.2.0']);
        request.mockRejectedValueOnce(
            new HttpError({
                status: 429,
                statusText: 'Too Many Requests',
                headers: new Headers(headers),
                data: undefined,
                url: repository + '/tags/list',
            }),
        );
        expect(await resolve()).toEqual([undefined, '1.2.0']);
        clock.mockReturnValue(29 * 60 * 1000);
        expect(await registry.getTagVersions(image, [manifest(index)])).toEqual(
            [undefined],
        );
        expect(request).toHaveBeenCalledTimes(3);
        clock.mockReturnValue(30 * 60 * 1000);
        list(['1.3.0']);
        head(index);
        expect(await registry.getTagVersions(image, [manifest(index)])).toEqual(
            ['1.3.0'],
        );
    },
);

test('evicting old results keeps an active Retry-After deadline', async () => {
    const cache = new TagAliasCache();
    const scan = jest
        .fn()
        .mockRejectedValueOnce({ response: { status: 429 } })
        .mockResolvedValue([]);
    const resolveDigest = (name: string, digest: string) =>
        cache.resolve(
            { ...image, name },
            [manifest(digest)],
            scan,
            () => 7200000,
        );
    await resolveDigest(image.name, installed);
    for (let i = 0; i < 1025; i++) await resolveDigest('other/' + i, candidate);
    await resolveDigest(image.name, candidate);
    expect(scan).toHaveBeenCalledTimes(1026);
});

test('cache misses for 30 minutes and hits for six hours, scoped to platform and repository', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
    list(['1.2.0']);
    head(candidate);
    expect(await resolve()).toEqual([undefined, '1.2.0']);
    clock.mockReturnValue(29 * 60 * 1000);
    expect(await resolve()).toEqual([undefined, '1.2.0']);
    expect(request).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(30 * 60 * 1000);
    list(['1.1.0']);
    head(installed);
    expect(await resolve()).toEqual(['1.1.0', '1.2.0']);
    list([]);
    list([]);
    await resolve({ ...image, variant: 'v8' });
    await resolve({ ...image, name: 'other/app' });
    expect(request).toHaveBeenCalledTimes(6);
    clock.mockReturnValue(6 * 60 * 60 * 1000);
    list(['1.3.0']);
    head(candidate);
    expect(await resolve()).toEqual(['1.1.0', '1.3.0']);
});

test('only match the same proven index or its exact selected platform manifest', async () => {
    const target = {
        child: {
            digest: candidate,
            mediaType: 'application/vnd.oci.image.manifest.v1+json',
        },
    };
    const remote = {
        version: 2,
        digest: candidate,
        indexDigest: index,
        versionTarget: target,
    };
    list(['1.2.0']);
    head(index);
    expect(
        await registry.getTagVersions(image, [remote, manifest(candidate)]),
    ).toEqual(['1.2.0', undefined]);
    expect(
        await registry.getTagVersions(image, [
            { ...remote, versionTarget: { ...target, createdOnly: true } },
            { digest: candidate },
            { ...remote, version: 1 },
        ]),
    ).toEqual([undefined, undefined, undefined]);
    expect(request).toHaveBeenCalledTimes(2);
});
