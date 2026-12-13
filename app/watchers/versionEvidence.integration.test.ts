import type { Container } from '../model/container';
import type { ResolvedVersions } from '../registries/versionEvidenceProviders';
import type { VerifiedImageEvidence } from '../registries/versionEvidenceRegistry';

jest.mock('axios');

jest.mock('../store/container', () => ({
    getContainer: jest.fn(),
    getContainers: jest.fn(),
    deleteContainer: jest.fn(),
    snoozeContainer: jest.fn(),
    unsnoozeContainer: jest.fn(),
}));

jest.mock('../registry', () => ({
    getRegistry: jest.fn(),
}));

jest.mock('../configuration', () => ({
    getVersionEvidenceConfiguration: jest.fn(),
    getLogLevel: jest.fn(() => 'error'),
    getServerConfiguration: jest.fn(() => ({
        feature: { delete: false },
    })),
}));

jest.mock('../registries/versionEvidenceProviders', () => ({
    resolveVersions: jest.fn(),
}));

const sha = (value: string) => `sha256:${value.repeat(64)}`;

type EvidenceModule = typeof import('./versionEvidence');

type Target = Parameters<EvidenceModule['resolveTarget']>[0];

type ResolveVersions =
    (typeof import('../registries/versionEvidenceProviders'))['resolveVersions'];

type ResolveOptions = Parameters<ResolveVersions>[0];

const initialTime = 1_800_000_000_000;

function fixture(): Container {
    return {
        id: 'example-container',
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

function imageEvidence(): VerifiedImageEvidence {
    const container = fixture();

    return {
        identity: {
            registry: container.image.registry.url,
            repository: container.image.name,
            os: container.image.os,
            architecture: container.image.architecture,
            manifest: sha('a'),
            config: sha('b'),
        },
        configBytes: Buffer.from('{}'),
    };
}

function resolvedEvidence(): ResolvedVersions {
    return {
        installed: {
            kind: 'release_alias',
            reference: sha('a'),
            installedImageId: sha('b'),
            identity: imageEvidence().identity,
            verifiedAt: initialTime,
            version: '2.5.13',
            releaseTag: '2.5.13',
            imageTag: '2.5.13',
        },
    };
}

function releaseTarget(): Target {
    return {
        image: fixture().image,
        installedReference: sha('a'),
        policy: {
            registryType: 'hub',
            channel: '2',
            github: 'louislam/uptime-kuma',
            release: {
                components: 3,
                major: 2,
                stripVPrefix: true,
            },
        },
        key: 'test-key',
    };
}

function developmentTarget(): Target {
    const target = releaseTarget();

    return {
        ...target,
        image: {
            ...target.image,
            name: 'qmcgaw/gluetun',
            tag: {
                value: 'latest',
                semver: false,
            },
        },
        policy: {
            registryType: 'hub',
            channel: 'latest',
            github: 'passteque/gluetun',
            development: true,
            build: {
                sources: ['https://github.com/passteque/gluetun'],
            },
        },
    };
}

describe('Enabled native version evidence integration', () => {
    let evidenceModule: EvidenceModule;

    let getRegistry: jest.Mock;
    let configuration: jest.Mock;
    let resolveVersions: jest.Mock;
    let publisherGet: jest.Mock;
    let getVerifiedImageEvidence: jest.Mock;

    let now: number;

    beforeEach(() => {
        jest.resetModules();

        now = initialTime;

        jest.spyOn(Date, 'now').mockImplementation(() => now);

        evidenceModule = require('./versionEvidence');

        getRegistry = require('../registry').getRegistry;

        configuration =
            require('../configuration').getVersionEvidenceConfiguration;

        resolveVersions =
            require('../registries/versionEvidenceProviders').resolveVersions;

        publisherGet = require('axios').get as jest.Mock;

        configuration.mockReturnValue({
            enabled: true,
        });

        publisherGet.mockResolvedValue({
            status: 200,
            data: [],
        });

        getVerifiedImageEvidence = jest.fn().mockResolvedValue(imageEvidence());

        getRegistry.mockReturnValue({
            type: 'hub',
            getVerifiedImageEvidence,
        });

        resolveVersions.mockResolvedValue(resolvedEvidence());
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.clearAllMocks();
    });

    test('requests publisher data with bounded HTTP options', async () => {
        const controller = new AbortController();

        publisherGet.mockResolvedValueOnce({
            status: 200,
            data: [{ tag_name: '2.5.13' }],
        });

        await expect(
            evidenceModule.fetchPublisher(
                'louislam/uptime-kuma/releases?per_page=30',
                controller.signal,
            ),
        ).resolves.toEqual([{ tag_name: '2.5.13' }]);

        expect(publisherGet).toHaveBeenCalledWith(
            'https://api.github.com/repos/louislam/uptime-kuma/releases?per_page=30',
            expect.objectContaining({
                signal: controller.signal,
                timeout: 10000,
                maxContentLength: 2 * 1024 * 1024,
                maxRedirects: 0,
            }),
        );
    });

    test('rejects an already cancelled publisher request', async () => {
        const controller = new AbortController();

        controller.abort();

        await expect(
            evidenceModule.fetchPublisher(
                'example/repository/releases',
                controller.signal,
            ),
        ).rejects.toThrow();

        expect(publisherGet).not.toHaveBeenCalled();
    });

    test('enforces the shared rolling hourly request budget', async () => {
        const signal = new AbortController().signal;

        for (let index = 0; index < 36; index++) {
            await evidenceModule.fetchPublisher(
                'example/repository/releases',
                signal,
            );
        }

        expect(publisherGet).toHaveBeenCalledTimes(36);

        await expect(
            evidenceModule.fetchPublisher(
                'another/repository/releases',
                signal,
            ),
        ).rejects.toThrow('Publisher evidence budget exhausted');

        now += 3600_000 - 1;

        await expect(
            evidenceModule.fetchPublisher(
                'example/repository/releases',
                signal,
            ),
        ).rejects.toThrow();

        expect(publisherGet).toHaveBeenCalledTimes(36);

        now += 1;

        await expect(
            evidenceModule.fetchPublisher(
                'example/repository/releases',
                signal,
            ),
        ).resolves.toEqual([]);

        expect(publisherGet).toHaveBeenCalledTimes(37);
    });

    test.each([403, 429])(
        'applies shared backoff after HTTP %s',
        async (status) => {
            const signal = new AbortController().signal;

            const error = {
                isAxiosError: true,
                response: { status },
            };

            const axiosMock = require('axios');

            axiosMock.isAxiosError.mockReturnValue(true);

            publisherGet.mockRejectedValueOnce(error);

            await expect(
                evidenceModule.fetchPublisher(
                    'example/repository/releases',
                    signal,
                ),
            ).rejects.toBe(error);

            now += 60_000;

            await expect(
                evidenceModule.fetchPublisher(
                    'another/repository/releases',
                    signal,
                ),
            ).rejects.toThrow('Publisher evidence budget exhausted');

            expect(publisherGet).toHaveBeenCalledTimes(1);

            now += 3540_000;

            await expect(
                evidenceModule.fetchPublisher(
                    'another/repository/releases',
                    signal,
                ),
            ).resolves.toEqual([]);

            expect(publisherGet).toHaveBeenCalledTimes(2);
        },
    );

    test('does not impose global backoff for an ordinary missing repository', async () => {
        const signal = new AbortController().signal;

        const error = {
            isAxiosError: true,
            response: { status: 404 },
        };

        require('axios').isAxiosError.mockReturnValue(true);

        publisherGet.mockRejectedValueOnce(error);

        await expect(
            evidenceModule.fetchPublisher('example/missing/releases', signal),
        ).rejects.toBe(error);

        await expect(
            evidenceModule.fetchPublisher(
                'another/repository/releases',
                signal,
            ),
        ).resolves.toEqual([]);

        expect(publisherGet).toHaveBeenCalledTimes(2);
    });

    test('does not impose publisher backoff after a generic network error', async () => {
        const signal = new AbortController().signal;

        const error = new Error('Network unavailable');

        require('axios').isAxiosError.mockReturnValue(false);

        publisherGet.mockRejectedValueOnce(error);

        await expect(
            evidenceModule.fetchPublisher(
                'example/repository/releases',
                signal,
            ),
        ).rejects.toBe(error);

        await expect(
            evidenceModule.fetchPublisher(
                'another/repository/releases',
                signal,
            ),
        ).resolves.toEqual([]);
    });

    test('connects the native registry and publisher release resolver', async () => {
        const target = releaseTarget();

        await expect(evidenceModule.resolveTarget(target)).resolves.toEqual(
            resolvedEvidence(),
        );

        expect(getRegistry).toHaveBeenCalledWith(target.image.registry.name);

        expect(resolveVersions).toHaveBeenCalledWith(
            expect.objectContaining({
                image: target.image,
                installedReference: sha('a'),
                release: {
                    policy: target.policy.release,
                    releases: [],
                },
            }),
        );

        const options = resolveVersions.mock.calls[0][0] as ResolveOptions;

        await expect(options.lookup(target.image, sha('a'))).resolves.toEqual(
            imageEvidence(),
        );

        expect(getVerifiedImageEvidence).toHaveBeenCalledWith(
            target.image,
            sha('a'),
            expect.any(AbortSignal),
        );
    });

    test('rejects registry providers outside the configured policy', async () => {
        getRegistry.mockReturnValue({
            type: 'custom',
        });

        await expect(
            evidenceModule.resolveTarget(releaseTarget()),
        ).resolves.toEqual({});

        expect(publisherGet).not.toHaveBeenCalled();

        expect(resolveVersions).not.toHaveBeenCalled();
    });

    test('preserves resolver fallback when publisher data is unavailable', async () => {
        publisherGet.mockRejectedValueOnce(new Error('Publisher unavailable'));

        await evidenceModule.resolveTarget(developmentTarget());

        expect(resolveVersions).toHaveBeenCalledWith(
            expect.objectContaining({
                build: expect.any(Object),
                development: expect.objectContaining({
                    releases: undefined,
                }),
            }),
        );
    });

    test('requests exact immutable development revisions only', async () => {
        await evidenceModule.resolveTarget(developmentTarget());

        const options = resolveVersions.mock.calls[0][0] as ResolveOptions;

        expect(options.development).toBeDefined();

        await expect(
            options.development!.compare('../invalid'),
        ).resolves.toBeUndefined();

        expect(publisherGet).toHaveBeenCalledTimes(1);

        await options.development!.compare('a'.repeat(40));

        expect(publisherGet).toHaveBeenLastCalledWith(
            `https://api.github.com/repos/passteque/gluetun/compare/${'a'.repeat(40)}...master?per_page=1`,
            expect.any(Object),
        );
    });

    test('does not query GitHub for component-only builds', async () => {
        const target = releaseTarget();

        target.policy = {
            registryType: 'hub',
            channel: 'latest',
            build: {
                sources: ['https://github.com/Tecnativa/docker-socket-proxy'],
                component: {
                    name: 'HAProxy',
                    versionVariable: 'HAPROXY_VERSION',
                },
            },
        };

        await evidenceModule.resolveTarget(target);

        expect(publisherGet).not.toHaveBeenCalled();

        expect(resolveVersions).toHaveBeenCalledWith(
            expect.objectContaining({
                build: target.policy.build,
            }),
        );
    });

    test('leaves disabled-feature API objects unchanged', () => {
        configuration.mockReturnValue({
            enabled: false,
        });

        const container = fixture();

        evidenceModule.scheduleVersionEvidence(container);

        expect(evidenceModule.withVersionEvidence(container)).toBe(container);

        expect(publisherGet).not.toHaveBeenCalled();

        expect(resolveVersions).not.toHaveBeenCalled();
    });

    test('fails closed on invalid feature configuration', () => {
        configuration.mockImplementation(() => {
            throw new Error('Invalid configuration');
        });

        const container = fixture();

        evidenceModule.scheduleVersionEvidence(container);

        expect(evidenceModule.withVersionEvidence(container)).toBe(container);
    });

    test('exposes cached verified evidence without altering the source container', async () => {
        const container = fixture();

        const emit = jest.spyOn(
            require('../event'),
            'emitVersionEvidenceChanged',
        );

        evidenceModule.scheduleVersionEvidence(container);

        // Flush the optional promise pipeline without
        // real network requests or polling delays.
        for (let index = 0; index < 20; index++) {
            await Promise.resolve();
        }

        const enriched = evidenceModule.withVersionEvidence(container);

        expect(enriched).not.toBe(container);

        expect(enriched.versionEvidence).toEqual({
            ...resolvedEvidence(),
            channel: '2',
        });

        expect(container).not.toHaveProperty('versionEvidence');

        expect(enriched.updateAvailable).toBe(false);
        expect(emit).toHaveBeenCalledTimes(1);

        evidenceModule.scheduleVersionEvidence(container);

        expect(emit).toHaveBeenCalledTimes(1);
    });

    test.each(['release', 'build', 'development', 'component'])(
        'returns schema-valid %s evidence through real HTTP endpoints',
        async (kind) => {
            const container = fixture();

            // Use a supported real policy, but mocked registry
            // evidence and publisher responses.
            const releaseProof = resolvedEvidence().installed!;

            let proof = releaseProof;

            if (kind !== 'release') {
                const revision = 'a'.repeat(40);

                proof = {
                    kind: 'build',
                    reference: releaseProof.reference,
                    installedImageId: releaseProof.installedImageId,
                    identity: releaseProof.identity,
                    verifiedAt: initialTime,
                    metadata: {
                        provider: 'immutable_image_config',
                        source: 'https://github.com/passteque/gluetun',
                        revision,
                        created: '2026-12-01T00:00:00Z',
                        manifest: releaseProof.identity.manifest,
                        config: releaseProof.identity.config,
                        ...(kind === 'component'
                            ? {
                                  component: 'HAProxy',
                                  componentVersion: '3.4.9',
                              }
                            : {}),
                    },
                    ...(kind === 'development'
                        ? {
                              development: {
                                  version: '3.42.0-dev',
                                  releaseTag: 'v3.41.0-rc1',
                                  branch: 'master',
                                  source: 'https://github.com/passteque/gluetun/releases/tag/v3.41.0-rc1',
                                  revision,
                                  verifiedAt: initialTime,
                              },
                          }
                        : {}),
                };
            }

            resolveVersions.mockResolvedValue({
                installed: proof,
            });

            const store = require('../store/container');

            store.getContainers.mockReturnValue([container]);
            store.getContainer.mockReturnValue(container);

            const express = require('express');
            const request = require('supertest');
            const validator = require('express-openapi-validator');
            const api = require('../api/container');

            const app = express();

            app.use(express.json());

            app.use(
                validator.middleware({
                    apiSpec: require('node:path').resolve('api/openapi.yaml'),
                    validateRequests: true,
                    validateResponses: true,
                    validateSecurity: false,
                }),
            );

            app.get('/api/containers', api.getContainers);
            app.get('/api/containers/:id', api.getContainer);

            app.use(
                (
                    error: Error & { status?: number },
                    _req: any,
                    res: any,
                    _next: any,
                ) => {
                    void _next;
                    res.status(error.status || 500).json({
                        message: error.message,
                    });
                },
            );

            // No proof is present before resolution.
            const before = await request(app).get('/api/containers');

            expect(before.status).toBe(200);
            expect(before.body[0]).not.toHaveProperty('versionEvidence');

            evidenceModule.scheduleVersionEvidence(container);

            for (let index = 0; index < 20; index++) {
                await Promise.resolve();
            }

            const expected = {
                channel: container.image.tag.value,
                installed: proof,
            };

            const list = await request(app).get('/api/containers');

            expect(list.status).toBe(200);
            expect(list.body[0].versionEvidence).toEqual(expected);

            const detail = await request(app).get(
                `/api/containers/${container.id}`,
            );

            expect(detail.status).toBe(200);
            expect(detail.body.versionEvidence).toEqual(expected);

            expect(container).not.toHaveProperty('versionEvidence');

            // Disabling the optional feature hides even
            // previously cached evidence.
            configuration.mockReturnValue({
                enabled: false,
            });

            const disabled = await request(app).get('/api/containers');

            expect(disabled.status).toBe(200);
            expect(disabled.body[0]).not.toHaveProperty('versionEvidence');
        },
    );

    test('ignores missing watcher reports', () => {
        evidenceModule.scheduleVersionEvidence(undefined);

        expect(publisherGet).not.toHaveBeenCalled();
    });
});
