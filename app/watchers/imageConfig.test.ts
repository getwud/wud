import {
    resolveAndCacheImageConfig,
    resolveCandidateConfig,
    resolveDigestConfig,
} from './imageConfig';
import * as storeContainer from '../store/container';

jest.mock('../store/container');

describe('imageConfig watcher helper', () => {
    let mockRegistry: any;
    let mockContainer: any;
    let mockLog: any;

    beforeEach(() => {
        jest.clearAllMocks();
        mockRegistry = {
            getImageConfig: jest.fn(),
        };
        mockContainer = {
            id: 'c1',
            image: {
                name: 'test/app',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false, value: 'sha256:current' },
            },
        };
        mockLog = {
            debug: jest.fn(),
        };
        (storeContainer.getContainer as jest.Mock).mockReturnValue(undefined);
    });

    describe('explicit image version source', () => {
        const source = 'env:APP_VERSION';
        const digest = 'sha256:' + 'a'.repeat(64);
        const local = 'sha256:' + 'b'.repeat(64);
        const target = {
            config: {
                digest: local,
                mediaType: 'application/vnd.oci.image.config.v1+json',
            },
        };
        const remote = { digest, version: 2, versionTarget: target };
        const candidate = async () => {
            const result: { version?: string; created?: string } = {};
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: 'next',
                candidateRemoteDigest: remote,
                result,
            });
            return result;
        };
        beforeEach(() => {
            mockContainer.labels = { 'wud.version.source': source };
            Object.assign(mockContainer.image, {
                os: 'linux',
                architecture: 'amd64',
                registry: { name: 'hub', url: 'https://registry.example/v2' },
            });
            mockRegistry.getImageConfig.mockResolvedValue({ version: '2.0' });
        });

        test.each([
            ['same selection', {}, source, digest, false],
            ['different source', {}, 'label:build', digest, true],
            ['same tag, different digest', {}, source, local, true],
            ['tag only', {}, source, undefined, true],
            ['another repository', { name: 'other' }, source, digest, true],
            [
                'another registry',
                { registry: { name: 'hub', url: 'https://other.example' } },
                source,
                digest,
                true,
            ],
            [
                'another architecture',
                { architecture: 'arm64' },
                source,
                digest,
                true,
            ],
            ['another variant', { variant: 'v8' }, source, digest, true],
        ] as const)(
            'cache key includes image identity: %s',
            async (_, changes, previousSource, previousDigest, refetch) => {
                (storeContainer.getContainer as jest.Mock).mockReturnValue({
                    labels: { 'wud.version.source': previousSource },
                    image: { ...mockContainer.image, ...changes },
                    result: {
                        tag: 'next',
                        digest: previousDigest,
                        version: '1.0',
                        created: '2026-01-01',
                    },
                });
                expect((await candidate()).version).toBe(
                    refetch ? '2.0' : '1.0',
                );
                expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(
                    refetch ? 1 : 0,
                );
            },
        );

        test('a build date alone does not prove a missing key after a failed lookup', async () => {
            const previous = {
                ...mockContainer,
                result: { tag: 'next', digest, created: '2026-01-01' },
            };
            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                previous,
            );
            mockRegistry.getImageConfig.mockResolvedValueOnce({});
            expect(await candidate()).toEqual({ created: '2026-01-01' });
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(1);
            delete mockContainer.labels;
            mockRegistry.getImageConfig.mockRejectedValueOnce(
                new Error('timeout'),
            );
            expect(await candidate()).toEqual({ created: '2026-01-01' });
            expect((await candidate()).version).toBe('2.0');
        });

        test('combine tag and digest lookup, resolve a pinned installed image only once', async () => {
            mockContainer.image.digest = {
                watch: true,
                repo: local,
                value: local,
            };
            const result = { tag: 'next', digest };
            await candidate();
            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            mockRegistry.getImageConfig
                .mockResolvedValueOnce({ version: '2.1.0' })
                .mockResolvedValueOnce({ version: '2.0.0' });
            const check = () =>
                resolveDigestConfig({
                    registryProvider: mockRegistry,
                    container: mockContainer,
                    imageToGetDigestFrom: mockContainer.image,
                    remoteDigest: remote,
                    installedDigest: { ...remote, digest: local },
                    result,
                });
            await check();
            expect(result).toHaveProperty('version', '2.1.0');
            expect(mockContainer.image.version).toBe('2.0.0');
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(2);
            (storeContainer.getContainer as jest.Mock).mockReturnValue({
                ...mockContainer,
                result,
            });
            await check();
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(2);
        });

        test('matching Docker config uses local image metadata, same pinned platform needs just one blob', async () => {
            mockContainer.image.digest = {
                watch: true,
                repo: digest,
                value: digest,
            };
            mockContainer.image.id = local;
            mockContainer.image.version = '1.0.0';
            const result = { tag: mockContainer.image.tag.value, digest };
            const options = {
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: remote,
            };
            await resolveDigestConfig({ ...options, result });
            expect(result).toHaveProperty('version', '1.0.0');
            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            await resolveDigestConfig({
                ...options,
                result: { digest },
                installedDigest: remote,
            });
            expect(mockContainer.image.version).toBe('2.0');
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(1);
        });
    });

    describe('resolveAndCacheImageConfig', () => {
        test('should reuse cached created and version without calling registry', async () => {
            (storeContainer.getContainer as jest.Mock).mockReturnValue({
                id: 'c1',
                result: {
                    created: '2026-11-08T10:00:00Z',
                    version: '1.2.0',
                },
            });
            const result: any = {};
            await resolveAndCacheImageConfig(
                mockRegistry,
                mockContainer,
                mockContainer.image,
                'sha256:target',
                'sha256:config',
                result,
                () => true,
                mockLog,
            );

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.created).toBe('2026-11-08T10:00:00Z');
            expect(result.version).toBe('1.2.0');
        });

        test('should do nothing if registry has no getImageConfig function', async () => {
            const registryWithoutConfig: any = {};
            const result: any = {};
            await resolveAndCacheImageConfig(
                registryWithoutConfig,
                mockContainer,
                mockContainer.image,
                'sha256:target',
                undefined,
                result,
                () => false,
                mockLog,
            );

            expect(result.created).toBeUndefined();
            expect(result.version).toBeUndefined();
        });

        test('should catch and log error from getImageConfig gracefully', async () => {
            mockRegistry.getImageConfig.mockRejectedValue(
                new Error('Network timeout'),
            );
            const result: any = {};
            await resolveAndCacheImageConfig(
                mockRegistry,
                mockContainer,
                mockContainer.image,
                'sha256:target',
                'sha256:config',
                result,
                () => false,
                mockLog,
            );

            expect(mockLog.debug).toHaveBeenCalledWith(
                'Cannot get remote image config (Network timeout)',
            );
            expect(result.created).toBeUndefined();
        });
    });

    describe('resolveCandidateConfig', () => {
        test('should do nothing if result.created is already defined', async () => {
            const result: any = { created: '2026-11-08T09:00:00Z' };
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: '1.1.0',
                candidateRemoteDigest: { digest: 'sha256:cand', version: 2 },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.created).toBe('2026-11-08T09:00:00Z');
        });

        test('retains existing tag-only candidate metadata for legacy rows without a digest', async () => {
            const previous = {
                tag: '1.1.0',
                created: '2026-01-01T00:00:00Z',
                version: '1.1.0',
            };
            jest.mocked(storeContainer.getContainer).mockReturnValue({
                result: previous,
            } as ReturnType<typeof storeContainer.getContainer>);
            const result = {};
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: previous.tag,
                candidateRemoteDigest: {
                    version: 2,
                    digest: 'sha256:platform',
                },
                result,
            });
            expect(result).toEqual({
                created: previous.created,
                version: previous.version,
            });
            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
        });

        test('does not reuse metadata from a different direct manifest under the same tag', async () => {
            jest.mocked(storeContainer.getContainer).mockReturnValue({
                result: {
                    tag: '1.1.0',
                    digest: 'sha256:old',
                    created: '2026-01-01T00:00:00Z',
                    version: '1.1.0',
                },
            } as ReturnType<typeof storeContainer.getContainer>);
            mockRegistry.getImageConfig.mockResolvedValue({
                created: '2026-02-01T00:00:00Z',
                version: '1.1.1',
            });
            const result = {};
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: '1.1.0',
                candidateRemoteDigest: {
                    version: 2,
                    digest: 'sha256:new',
                    configDigest: 'sha256:config',
                },
                result,
            });
            expect(result).toEqual({
                created: '2026-02-01T00:00:00Z',
                version: '1.1.1',
            });
        });

        test('should assign candidateRemoteDigest.created if present', async () => {
            const result: any = {};
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: '1.1.0',
                candidateRemoteDigest: {
                    digest: 'sha256:cand',
                    created: '2026-01-01T00:00:00Z',
                    version: 1,
                },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.created).toBe('2026-01-01T00:00:00Z');
        });

        test('should do nothing if candidateRemoteDigest is version 1 or missing digest', async () => {
            const result: any = {};
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: '1.1.0',
                candidateRemoteDigest: { version: 1 },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
            expect(result.created).toBeUndefined();
        });

        test('should fetch and assign image config for v2 candidate tag', async () => {
            mockRegistry.getImageConfig.mockResolvedValue({
                created: '2026-11-08T11:00:00Z',
                version: '1.1.0',
            });
            const result: any = {};
            await resolveCandidateConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                candidateTag: '1.1.0',
                candidateRemoteDigest: {
                    digest: 'sha256:cand',
                    configDigest: 'sha256:cfg',
                    version: 2,
                },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).toHaveBeenCalledWith(
                expect.objectContaining({
                    tag: expect.objectContaining({ value: '1.1.0' }),
                }),
                'sha256:cand',
                'sha256:cfg',
            );
            expect(result.created).toBe('2026-11-08T11:00:00Z');
            expect(result.version).toBe('1.1.0');
        });
    });

    describe('resolveDigestConfig', () => {
        test('should return immediately when remoteDigest is version 1', async () => {
            const result: any = { digest: 'sha256:new' };
            await resolveDigestConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: { version: 1, digest: 'sha256:new' },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
        });

        test('should return immediately when result.digest is undefined', async () => {
            const result: any = {};
            await resolveDigestConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: { version: 2, digest: 'sha256:new' },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
        });

        test('should return immediately when digest has not moved', async () => {
            const result: any = { digest: 'sha256:current' };
            await resolveDigestConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: { version: 2, digest: 'sha256:current' },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
        });

        test('should fetch and assign image config when digest changed', async () => {
            mockRegistry.getImageConfig.mockResolvedValue({
                created: '2026-11-08T11:30:00Z',
                version: '2.0.0',
            });
            const result: any = { digest: 'sha256:new' };
            await resolveDigestConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: {
                    version: 2,
                    digest: 'sha256:new',
                    configDigest: 'sha256:new-cfg',
                },
                result,
                logContainer: mockLog,
            });

            expect(mockRegistry.getImageConfig).toHaveBeenCalledWith(
                mockContainer.image,
                'sha256:new',
                'sha256:new-cfg',
            );
            expect(result.created).toBe('2026-11-08T11:30:00Z');
            expect(result.version).toBe('2.0.0');
        });

        test('propagates and caches result.revision without extra registry round-trips', async () => {
            mockRegistry.getImageConfig.mockResolvedValue({
                created: '2026-11-08T11:30:00Z',
                version: '2.0.0',
                revision: 'deadbeef1234',
            });
            (storeContainer.getContainer as jest.Mock).mockReturnValue(
                undefined,
            );

            const firstResult: Record<string, any> = {
                tag: 'latest',
                digest: 'sha256:new',
            };
            await resolveDigestConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: {
                    version: 2,
                    digest: 'sha256:new',
                    configDigest: 'sha256:new-cfg',
                },
                result: firstResult,
                logContainer: mockLog,
            });
            expect(firstResult.revision).toBe('deadbeef1234');
            expect(mockRegistry.getImageConfig).toHaveBeenCalledTimes(1);

            // Second call with cached previousResult reuses revision without calling getImageConfig again
            mockRegistry.getImageConfig.mockClear();
            (storeContainer.getContainer as jest.Mock).mockReturnValue({
                ...mockContainer,
                result: { ...firstResult },
            });
            const secondResult: Record<string, any> = {
                tag: 'latest',
                digest: 'sha256:new',
            };
            await resolveDigestConfig({
                registryProvider: mockRegistry,
                container: mockContainer,
                imageToGetDigestFrom: mockContainer.image,
                remoteDigest: {
                    version: 2,
                    digest: 'sha256:new',
                    configDigest: 'sha256:new-cfg',
                },
                result: secondResult,
                logContainer: mockLog,
            });
            expect(secondResult.revision).toBe('deadbeef1234');
            expect(mockRegistry.getImageConfig).not.toHaveBeenCalled();
        });
    });
});
