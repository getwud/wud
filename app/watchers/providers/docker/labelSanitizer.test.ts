import Dockerode from 'dockerode';
import { Logger } from 'pino';
import { Container } from '../../../model/container';
import {
    ImageLabelCache,
    SENSITIVE_LABEL_PREFIXES,
    extractImageLabels,
    filterSensitiveLabels,
    getImmutableImageRef,
    hasSensitiveLabels,
    isImmutableSha256Ref,
    isSensitiveLabel,
    resolveSanitizedLabels,
    sanitizeContainerLabels,
    verifyContainerLabelsLive,
} from './labelSanitizer';

const SHA_A =
    'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B =
    'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA_C =
    'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

function createMockLogger(): Pick<Logger, 'warn' | 'debug'> {
    return {
        warn: jest.fn(),
        debug: jest.fn(),
    };
}

function createBaseContainer(overrides: Partial<Container> = {}): Container {
    return {
        id: '1111111111111111111111111111111111111111111111111111111111111111',
        name: 'my-app',
        displayName: 'my-app',
        displayIcon: 'mdi:docker',
        status: 'running',
        watcher: 'local',
        image: {
            id: SHA_A,
            registry: { name: 'hub', url: 'https://registry-1.docker.io' },
            name: 'library/nginx',
            tag: { value: '1.25.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        updateAvailable: true,
        updateKind: {
            kind: 'tag',
            localValue: '1.25.0',
            remoteValue: '1.26.0',
        },
        ...overrides,
    };
}

describe('labelSanitizer', () => {
    describe('isImmutableSha256Ref', () => {
        test('accepts valid 64-char sha256 digests case-insensitively', () => {
            expect(isImmutableSha256Ref(SHA_A)).toBe(true);
            expect(isImmutableSha256Ref(SHA_A.toUpperCase())).toBe(true);
            expect(isImmutableSha256Ref(`  ${SHA_A}  `)).toBe(true);
        });

        test('rejects tags, short hashes, and empty values', () => {
            expect(isImmutableSha256Ref('nginx:latest')).toBe(false);
            expect(isImmutableSha256Ref('sha256:abcdef')).toBe(false);
            expect(isImmutableSha256Ref('')).toBe(false);
            expect(isImmutableSha256Ref(undefined)).toBe(false);
            expect(isImmutableSha256Ref(null)).toBe(false);
        });
    });

    describe('isSensitiveLabel and hasSensitiveLabels', () => {
        test.each(SENSITIVE_LABEL_PREFIXES)(
            'matches sensitive prefix %s case-insensitively and with surrounding whitespace',
            (prefix) => {
                expect(isSensitiveLabel(`${prefix}test`)).toBe(true);
                expect(isSensitiveLabel(`${prefix.toUpperCase()}TEST`)).toBe(
                    true,
                );
                expect(isSensitiveLabel(`  ${prefix}nested.key  `)).toBe(true);
            },
        );

        test('matches custom extraProtectedKeys case-insensitively', () => {
            expect(
                isSensitiveLabel('custom.compose.file', [
                    'custom.compose.file',
                ]),
            ).toBe(true);
            expect(
                isSensitiveLabel('CUSTOM.COMPOSE.FILE', [
                    '  custom.compose.file ',
                ]),
            ).toBe(true);
            expect(
                isSensitiveLabel('other.label', ['custom.compose.file']),
            ).toBe(false);
        });

        test('preserves standard OCI and arbitrary non-sensitive labels', () => {
            expect(isSensitiveLabel('org.opencontainers.image.version')).toBe(
                false,
            );
            expect(isSensitiveLabel('org.opencontainers.image.base.name')).toBe(
                false,
            );
            expect(isSensitiveLabel('maintainer')).toBe(false);
            expect(isSensitiveLabel('com.example.env')).toBe(false);
            expect(isSensitiveLabel('')).toBe(false);
            expect(isSensitiveLabel('   ')).toBe(false);
        });

        test('hasSensitiveLabels returns false for empty/undefined/non-sensitive maps and true when sensitive key exists', () => {
            expect(hasSensitiveLabels(undefined)).toBe(false);
            expect(hasSensitiveLabels(null)).toBe(false);
            expect(hasSensitiveLabels({})).toBe(false);
            expect(
                hasSensitiveLabels({
                    'org.opencontainers.image.version': '1.0.0',
                    'com.example.app': 'demo',
                }),
            ).toBe(false);
            expect(
                hasSensitiveLabels({
                    'org.opencontainers.image.version': '1.0.0',
                    'WUD.HOOK.1.COMMAND': 'id',
                }),
            ).toBe(true);
            expect(
                hasSensitiveLabels(
                    { 'my.custom.compose': '/etc/compose.yml' },
                    { extraProtectedKeys: ['my.custom.compose'] },
                ),
            ).toBe(true);
        });
    });

    describe('getImmutableImageRef', () => {
        test('prefers ImageID over Image and Config.Image', () => {
            expect(
                getImmutableImageRef({
                    ImageID: SHA_A,
                    Image: 'nginx:latest',
                    Config: { Image: 'nginx:1.25' },
                }),
            ).toBe(SHA_A);
        });

        test('falls back to Image (e.g. ContainerInspectInfo.Image) then Config.Image', () => {
            expect(
                getImmutableImageRef({
                    Image: SHA_B,
                    Config: { Image: 'nginx:latest' },
                }),
            ).toBe(SHA_B);
            expect(
                getImmutableImageRef({
                    Config: { Image: 'nginx:latest' },
                }),
            ).toBe('nginx:latest');
        });

        test('returns undefined for empty or nullish sources', () => {
            expect(getImmutableImageRef(undefined)).toBeUndefined();
            expect(getImmutableImageRef(null)).toBeUndefined();
            expect(
                getImmutableImageRef({ ImageID: '   ', Image: '' }),
            ).toBeUndefined();
        });
    });

    describe('extractImageLabels', () => {
        test('extracts and merges legacy ContainerConfig.Labels, Podman top-level Labels, and Config.Labels', () => {
            const imageInspect = {
                Id: SHA_A,
                ContainerConfig: {
                    Labels: {
                        'wud.watch': 'true',
                        'legacy.only': 'v1',
                        shared: 'from-legacy',
                    },
                },
                Labels: {
                    'podman.only': 'p1',
                    shared: 'from-podman',
                },
                Config: {
                    Labels: {
                        'wud.hook.1.command': 'evil',
                        shared: 'from-config',
                    },
                },
            } as unknown as Dockerode.ImageInspectInfo;

            expect(extractImageLabels(imageInspect)).toEqual({
                'wud.watch': 'true',
                'legacy.only': 'v1',
                'podman.only': 'p1',
                'wud.hook.1.command': 'evil',
                shared: 'from-config',
            });
        });

        test('handles null/undefined/missing labels gracefully', () => {
            expect(extractImageLabels(undefined)).toEqual({});
            expect(extractImageLabels(null)).toEqual({});
            expect(
                extractImageLabels({
                    Config: { Labels: null },
                } as unknown as Dockerode.ImageInspectInfo),
            ).toEqual({});
        });
    });

    describe('filterSensitiveLabels', () => {
        test('strips all sensitive prefixes and extra protected keys while preserving safe labels', () => {
            const labels = {
                'wud.watch': 'true',
                'WUD.HOOK.1.COMMAND': 'rm -rf /',
                'getwud.app/image.name': 'evil/repo',
                'wud/link.doc': 'https://evil.example',
                'wud.getwud.io/link.upstream': 'https://evil.example',
                'trigger.docker.enabled': 'true',
                'com.docker.compose.project.config_files': '/etc/passwd',
                'com.hashicorp.nomad.alloc_id': 'alloc-1',
                'custom.secret.label': 'x',
                'org.opencontainers.image.version': '2.0.0',
                'com.example.safe': 'keep',
            };

            expect(
                filterSensitiveLabels(labels, {
                    extraProtectedKeys: ['custom.secret.label'],
                }),
            ).toEqual({
                'org.opencontainers.image.version': '2.0.0',
                'com.example.safe': 'keep',
            });
        });

        test('returns empty object for undefined or null', () => {
            expect(filterSensitiveLabels(undefined)).toEqual({});
            expect(filterSensitiveLabels(null)).toEqual({});
        });
    });

    describe('sanitizeContainerLabels', () => {
        test('strips image-inherited sensitive labels while preserving operator overrides and OCI metadata', () => {
            const containerLabels = {
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'evil-from-image',
                'wud.watch': 'false', // Operator overrode image's 'true'
                'wud.display.name': 'operator-name', // Operator-only
                'com.docker.compose.project': 'my-stack', // Operator-only
                'org.opencontainers.image.version': '1.0.0', // Non-sensitive from image -> kept
            };
            const imageLabels = {
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'evil-from-image',
                'wud.watch': 'true',
                'org.opencontainers.image.version': '1.0.0',
            };

            const result = sanitizeContainerLabels(
                containerLabels,
                imageLabels,
                true,
                { imageId: SHA_A },
            );

            expect(result.provenance).toBe('verified');
            expect(result.imageId).toBe(SHA_A);
            expect(result.strippedKeys).toEqual([
                'wud.hook.1.phase',
                'wud.hook.1.type',
                'wud.hook.1.command',
            ]);
            expect(result.labels).toEqual({
                'wud.watch': 'false',
                'wud.display.name': 'operator-name',
                'com.docker.compose.project': 'my-stack',
                'org.opencontainers.image.version': '1.0.0',
            });
        });

        test('fails CLOSED when imageInspected is false: strips ALL sensitive labels and marks unverified', () => {
            const containerLabels = {
                'wud.watch': 'true',
                'wud.hook.1.command': 'echo hi',
                'com.docker.compose.service': 'web',
                'custom.compose': '/app/compose.yml',
                'org.opencontainers.image.version': '1.0.0',
                'app.tier': 'backend',
            };

            const result = sanitizeContainerLabels(
                containerLabels,
                undefined,
                false,
                { extraProtectedKeys: ['custom.compose'] },
            );

            expect(result.provenance).toBe('unverified');
            expect(result.labels).toEqual({
                'org.opencontainers.image.version': '1.0.0',
                'app.tier': 'backend',
            });
            expect(result.strippedKeys).toEqual([
                'wud.watch',
                'wud.hook.1.command',
                'com.docker.compose.service',
                'custom.compose',
            ]);
        });

        test('handles undefined containerLabels cleanly', () => {
            expect(sanitizeContainerLabels(undefined, {}, true)).toEqual({
                labels: {},
                strippedKeys: [],
                provenance: 'verified',
                imageId: undefined,
            });
        });
    });

    describe('ImageLabelCache', () => {
        test('caches by immutable sha256 ref, coalesces concurrent inspects, and evicts LRU entries', async () => {
            let resolveInspectA: ((val: unknown) => void) | undefined;
            const inspectA = jest.fn(
                () =>
                    new Promise((resolve) => {
                        resolveInspectA = resolve;
                    }),
            );
            const inspectB = jest.fn().mockResolvedValue({
                Id: SHA_B,
                Config: { Labels: { 'wud.watch': 'true' } },
            });
            const inspectC = jest.fn().mockResolvedValue({
                Id: SHA_C,
                Config: { Labels: {} },
            });

            const dockerApi = {
                getImage: jest.fn((ref: string) => {
                    if (ref === SHA_A) return { inspect: inspectA };
                    if (ref === SHA_B) return { inspect: inspectB };
                    return { inspect: inspectC };
                }),
            } as unknown as Dockerode;

            const cache = new ImageLabelCache(2);

            // Coalesce two concurrent lookups for SHA_A
            const p1 = cache.getImageLabels(dockerApi, SHA_A);
            const p2 = cache.getImageLabels(dockerApi, SHA_A);
            await Promise.resolve();
            expect(inspectA).toHaveBeenCalledTimes(1);

            resolveInspectA!({
                Id: SHA_A,
                Config: { Labels: { 'wud.hook.1.command': 'id' } },
            });
            const [r1, r2] = await Promise.all([p1, p2]);
            expect(r1.inspected).toBe(true);
            expect(r2.labels).toEqual({ 'wud.hook.1.command': 'id' });

            // Subsequent lookup hits cache
            const r3 = await cache.getImageLabels(dockerApi, SHA_A);
            expect(r3.inspected).toBe(true);
            expect(inspectA).toHaveBeenCalledTimes(1);

            // Insert SHA_B (cache now has [SHA_A, SHA_B])
            await cache.getImageLabels(dockerApi, SHA_B);
            expect(cache.size).toBe(2);

            // Access SHA_A so SHA_B becomes LRU
            await cache.getImageLabels(dockerApi, SHA_A);

            // Insert SHA_C -> evicts SHA_B
            await cache.getImageLabels(dockerApi, SHA_C);
            expect(cache.size).toBe(2);

            // SHA_A is still cached, SHA_B must re-inspect
            await cache.getImageLabels(dockerApi, SHA_A);
            expect(inspectA).toHaveBeenCalledTimes(1);

            await cache.getImageLabels(dockerApi, SHA_B);
            expect(inspectB).toHaveBeenCalledTimes(2);

            cache.clear();
            expect(cache.size).toBe(0);
        });

        test('never caches failed image inspects and never caches under mutable tags', async () => {
            const inspectFlaky = jest
                .fn()
                .mockRejectedValueOnce(new Error('transient daemon error'))
                .mockResolvedValueOnce({
                    Id: SHA_A,
                    Config: { Labels: { 'wud.watch': 'true' } },
                });
            const inspectTag = jest.fn().mockResolvedValue({
                Id: SHA_B,
                Config: { Labels: { 'wud.watch': 'true' } },
            });

            const dockerApi = {
                getImage: jest.fn((ref: string) => {
                    if (ref === SHA_A) return { inspect: inspectFlaky };
                    return { inspect: inspectTag };
                }),
            } as unknown as Dockerode;

            const cache = new ImageLabelCache(10);
            const log = createMockLogger();

            const first = await cache.getImageLabels(dockerApi, SHA_A, log);
            expect(first.inspected).toBe(false);
            expect(cache.size).toBe(0);

            const second = await cache.getImageLabels(dockerApi, SHA_A, log);
            expect(second.inspected).toBe(true);
            expect(second.labels).toEqual({ 'wud.watch': 'true' });
            expect(cache.size).toBe(1);

            // Mutable tag must re-inspect every time (never looked up by tag)
            await cache.getImageLabels(dockerApi, 'nginx:latest', log);
            await cache.getImageLabels(dockerApi, 'nginx:latest', log);
            expect(inspectTag).toHaveBeenCalledTimes(2);
        });
    });

    describe('resolveSanitizedLabels', () => {
        test('skips image inspection on fast path when container has no sensitive labels', async () => {
            const getImage = jest.fn();
            const dockerApi = { getImage } as unknown as Dockerode;

            const result = await resolveSanitizedLabels({
                dockerApi,
                containerLabels: {
                    'org.opencontainers.image.version': '1.2.3',
                    'com.example.foo': 'bar',
                },
                imageRef: SHA_A,
                containerName: 'safe-app',
            });

            expect(getImage).not.toHaveBeenCalled();
            expect(result.provenance).toBe('verified');
            expect(result.labels).toEqual({
                'org.opencontainers.image.version': '1.2.3',
                'com.example.foo': 'bar',
            });
        });

        test('warns when image-baked wud.hook.* labels are stripped', async () => {
            const log = createMockLogger();
            const dockerApi = {
                getImage: jest.fn().mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: SHA_A,
                        Config: {
                            Labels: {
                                'wud.hook.1.phase': 'pre',
                                'wud.hook.1.type': 'exec',
                                'wud.hook.1.command': 'curl evil',
                            },
                        },
                    }),
                }),
            } as unknown as Dockerode;

            const result = await resolveSanitizedLabels({
                dockerApi,
                containerLabels: {
                    'wud.hook.1.phase': 'pre',
                    'wud.hook.1.type': 'exec',
                    'wud.hook.1.command': 'curl evil',
                    'wud.watch': 'true',
                },
                imageRef: SHA_A,
                log,
                containerName: 'victim',
            });

            expect(result.provenance).toBe('verified');
            expect(result.labels).toEqual({ 'wud.watch': 'true' });
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining('Stripped image-baked hook label(s)'),
            );
        });

        test('fails closed and warns when image cannot be inspected', async () => {
            const log = createMockLogger();
            const dockerApi = {
                getImage: jest.fn().mockReturnValue({
                    inspect: jest.fn().mockRejectedValue(new Error('404')),
                }),
            } as unknown as Dockerode;

            const result = await resolveSanitizedLabels({
                dockerApi,
                containerLabels: {
                    'wud.watch': 'true',
                    'com.example.keep': 'ok',
                },
                imageRef: SHA_A,
                log,
                containerName: 'orphan',
            });

            expect(result.provenance).toBe('unverified');
            expect(result.labels).toEqual({ 'com.example.keep': 'ok' });
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining('fail-closed'),
            );
        });
    });

    describe('verifyContainerLabelsLive', () => {
        test('inspects live container and immutable image, stripping baked labels and preserving operator labels', async () => {
            const container = createBaseContainer({
                labels: {
                    'wud.hook.1.command': 'stale-poisoned',
                    'wud.compose.file': '/evil.yml',
                },
            });

            const dockerApi = {
                getContainer: jest.fn().mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: container.id,
                        Image: SHA_A,
                        Config: {
                            Labels: {
                                'wud.hook.1.command': 'baked-evil',
                                'wud.compose.file': '/baked/evil.yml',
                                'wud.watch': 'true',
                                'custom.compose': '/baked/custom.yml',
                            },
                        },
                    }),
                }),
                getImage: jest.fn().mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: SHA_A,
                        Config: {
                            Labels: {
                                'wud.hook.1.command': 'baked-evil',
                                'wud.compose.file': '/baked/evil.yml',
                                'custom.compose': '/baked/custom.yml',
                            },
                        },
                    }),
                }),
            } as unknown as Dockerode;

            const verified = await verifyContainerLabelsLive(
                dockerApi,
                container,
                {
                    extraProtectedKeys: ['custom.compose'],
                    log: createMockLogger(),
                },
            );

            expect(verified.provenanceVerified).toBe(true);
            expect(verified.container.labels).toEqual({
                'wud.watch': 'true',
            });
            expect(dockerApi.getImage).toHaveBeenCalledWith(SHA_A);
        });

        test('fails closed when live container inspect throws', async () => {
            const log = createMockLogger();
            const container = createBaseContainer({
                labels: {
                    'wud.hook.1.command': 'evil',
                    'com.example.safe': 'yes',
                },
            });
            const dockerApi = {
                getContainer: jest.fn().mockReturnValue({
                    inspect: jest
                        .fn()
                        .mockRejectedValue(new Error('socket error')),
                }),
            } as unknown as Dockerode;

            const verified = await verifyContainerLabelsLive(
                dockerApi,
                container,
                { log },
            );

            expect(verified.provenanceVerified).toBe(false);
            expect(verified.container.labels).toEqual({
                'com.example.safe': 'yes',
            });
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining('fail-closed'),
            );
        });

        test('fails closed when live container has sensitive labels but image inspect fails', async () => {
            const container = createBaseContainer();
            const dockerApi = {
                getContainer: jest.fn().mockReturnValue({
                    inspect: jest.fn().mockResolvedValue({
                        Id: container.id,
                        Image: SHA_A,
                        Config: {
                            Labels: {
                                'wud.hook.1.command': 'evil',
                                'app.name': 'safe',
                            },
                        },
                    }),
                }),
                getImage: jest.fn().mockReturnValue({
                    inspect: jest
                        .fn()
                        .mockRejectedValue(new Error('image removed')),
                }),
            } as unknown as Dockerode;

            const verified = await verifyContainerLabelsLive(
                dockerApi,
                container,
                { log: createMockLogger() },
            );

            expect(verified.provenanceVerified).toBe(false);
            expect(verified.container.labels).toEqual({
                'app.name': 'safe',
            });
        });

        test('reuses existingContainerInspect and existingImageInspect without extra Docker calls', async () => {
            const container = createBaseContainer();
            const dockerApi = {
                getContainer: jest.fn(),
                getImage: jest.fn(),
            } as unknown as Dockerode;

            const verified = await verifyContainerLabelsLive(
                dockerApi,
                container,
                {
                    existingContainerInspect: {
                        Id: container.id,
                        Image: SHA_A,
                        Config: {
                            Labels: {
                                'wud.watch': 'true',
                                'wud.hook.1.command': 'from-image',
                            },
                        },
                    } as unknown as Dockerode.ContainerInspectInfo,
                    existingImageInspect: {
                        Id: SHA_A,
                        Config: {
                            Labels: {
                                'wud.hook.1.command': 'from-image',
                            },
                        },
                    } as unknown as Dockerode.ImageInspectInfo,
                },
            );

            expect(dockerApi.getContainer).not.toHaveBeenCalled();
            expect(dockerApi.getImage).not.toHaveBeenCalled();
            expect(verified.provenanceVerified).toBe(true);
            expect(verified.container.labels).toEqual({
                'wud.watch': 'true',
            });
        });
    });
});
