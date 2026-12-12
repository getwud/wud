import axios from 'axios';
import { Agent as HttpsAgent } from 'node:https';
import { getDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { testable_externalRead } from './updateClassificationTransport';
import type { ContainerImage } from '../model/container';
import {
    EvidenceRequestBudget,
    createClassificationTransport,
    inventoryUrlAllowed,
    securityUrlAllowed,
    validRegistryPath,
} from './updateClassificationTransport';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const signal = new AbortController().signal;

const image: ContainerImage = {
    id: sha('a'),
    registry: {
        name: 'hub.public',
        url: 'https://registry-1.docker.io/v2',
    },
    name: 'example/application',
    tag: {
        value: 'latest',
        semver: false,
    },
    digest: {
        watch: true,
        value: sha('1'),
    },
    os: 'linux',
    architecture: 'amd64',
};

function dependencies() {
    return {
        registry: jest.fn(async () => Buffer.from('{}')),
        github: jest.fn(async () => ({ tag_name: 'v1.2.3' })),
        external: jest.fn(async () => Buffer.from('{}')),
        baseImage: jest.fn(async () => image),
    };
}

describe('Bounded evidence request budgets', () => {
    test('limits requests in a rolling hour', () => {
        let now = 0;

        const budget = new EvidenceRequestBudget(2, () => now);

        budget.reserve();
        budget.reserve();

        expect(() => budget.reserve()).toThrow();

        now = 3599999;

        expect(() => budget.reserve()).toThrow();

        now++;

        expect(() => budget.reserve()).not.toThrow();
    });

    test('defers optional requests after rate limiting', () => {
        let now = 0;

        const budget = new EvidenceRequestBudget(10, () => now);

        budget.defer();

        expect(() => budget.reserve()).toThrow();

        now = 3600000;

        expect(() => budget.reserve()).not.toThrow();
    });
});

describe('Evidence request boundaries', () => {
    test.each([
        `manifests/${sha('1')}`,
        `blobs/${sha('2')}`,
        'manifests/latest',
        'manifests/v1.2.3',
    ])('accepts registry path %s', (path) => {
        expect(validRegistryPath(path)).toBe(true);
    });

    test.each([
        '../other',
        'manifests/../../other',
        'manifests/latest?redirect=true',
        'blobs/latest',
        'https://example.org',
        'manifests/%2fother',
    ])('rejects registry path %s', (path) => {
        expect(validRegistryPath(path)).toBe(false);
    });

    test('restricts publisher inventory to immutable revision', () => {
        const url = `https://raw.githubusercontent.com/linuxserver/docker-example/${'a'.repeat(40)}/package_versions.txt`;

        expect(inventoryUrlAllowed(url)).toBe(true);

        expect(inventoryUrlAllowed(url.replace('a'.repeat(40), 'main'))).toBe(
            false,
        );

        expect(
            inventoryUrlAllowed(
                url.replace('raw.githubusercontent.com', 'example.org'),
            ),
        ).toBe(false);
    });

    test('restricts Alpine databases to supported endpoints', () => {
        expect(
            securityUrlAllowed('https://secdb.alpinelinux.org/v3.24/main.json'),
        ).toBe(true);

        expect(
            securityUrlAllowed('https://secdb.alpinelinux.org/edge/main.json'),
        ).toBe(false);

        expect(securityUrlAllowed('https://example.org/v3.24/main.json')).toBe(
            false,
        );
    });

    test('validates exact OSV package query', () => {
        const payload = {
            package: {
                name: 'openssl',
                ecosystem: 'Alpine:v3.24',
            },
            version: '3.5.9-r1',
        };

        expect(
            securityUrlAllowed('https://api.osv.dev/v1/query', payload),
        ).toBe(true);

        expect(
            securityUrlAllowed('https://api.osv.dev/v1/query', {
                ...payload,
                package: {
                    name: 'openssl',
                    ecosystem: 'unknown',
                },
            }),
        ).toBe(false);

        expect(
            securityUrlAllowed('https://example.org/v1/query', payload),
        ).toBe(false);
    });
});

describe('Classification transport', () => {
    test('deduplicates immutable reads within the job', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        for (let count = 0; count < 2; count++) {
            await transport.raw(
                image,
                `manifests/${sha('1')}`,
                'application/json',
                1024,
                signal,
            );
        }

        expect(deps.registry).toHaveBeenCalledTimes(1);
    });

    test('does not cache mutable candidate tags', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        for (let count = 0; count < 2; count++) {
            await transport.raw(
                image,
                'manifests/latest',
                'application/json',
                1024,
                signal,
            );
        }

        expect(deps.registry).toHaveBeenCalledTimes(2);
    });

    test('rejects oversized cached responses', async () => {
        const transport = createClassificationTransport(dependencies());

        await transport.raw(
            image,
            `blobs/${sha('1')}`,
            'application/json',
            1024,
            signal,
        );

        await expect(
            transport.raw(
                image,
                `blobs/${sha('1')}`,
                'application/json',
                1,
                signal,
            ),
        ).rejects.toThrow();
    });

    test('does not reuse evidence across registry identities', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        for (const name of ['hub.public', 'hub.private']) {
            await transport.raw(
                {
                    ...image,
                    registry: {
                        ...image.registry,
                        name,
                    },
                },
                `manifests/${sha('1')}`,
                'application/json',
                1024,
                signal,
            );
        }

        expect(deps.registry).toHaveBeenCalledTimes(2);
    });

    test('rejects unsupported registry before requesting', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        await expect(
            transport.raw(
                {
                    ...image,
                    registry: {
                        name: 'custom.example',
                        url: 'https://example.org/v2',
                    },
                },
                'manifests/latest',
                'application/json',
                1024,
                signal,
            ),
        ).rejects.toThrow();

        expect(deps.registry).not.toHaveBeenCalled();
    });

    test('rejects aborted requests before requesting', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        await expect(
            transport.raw(
                image,
                'manifests/latest',
                'application/json',
                1024,
                AbortSignal.abort(),
            ),
        ).rejects.toThrow();

        expect(deps.registry).not.toHaveBeenCalled();
    });

    test('uses the existing PR1 publisher path format', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        await transport.publisher(
            'repos/example/application/releases/tags/v1.2.3',
            signal,
        );

        expect(deps.github).toHaveBeenCalledWith(
            'example/application/releases/tags/v1.2.3',
            signal,
        );
    });

    test('allows an alternate release tag after GitHub 404', async () => {
        const deps = dependencies();

        deps.github.mockRejectedValueOnce({
            isAxiosError: true,
            response: { status: 404 },
        });

        const transport = createClassificationTransport(deps);

        expect(
            await transport.publisher(
                'repos/example/application/releases/tags/1.2.3',
                signal,
            ),
        ).toBeUndefined();
    });

    test('rejects unexpected runtime base before lookup', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        await expect(
            transport.base(
                image,
                'https://ghcr.io/v2',
                'other/base',
                sha('1'),
                signal,
            ),
        ).rejects.toThrow();

        expect(deps.baseImage).not.toHaveBeenCalled();
        expect(deps.registry).not.toHaveBeenCalled();
    });

    test('rejects external endpoint before network access', async () => {
        const deps = dependencies();

        const transport = createClassificationTransport(deps);

        await expect(
            transport.inventory(
                'https://example.org/packages.txt',
                1024,
                signal,
            ),
        ).rejects.toThrow();

        await expect(
            transport.security(
                'https://example.org/security',
                undefined,
                signal,
            ),
        ).rejects.toThrow();

        expect(deps.external).not.toHaveBeenCalled();
    });
});

describe('Scoped native HTTPS transport', () => {
    test('extends the address-family attempt timeout without modifying global networking', async () => {
        const originalTimeout = getDefaultAutoSelectFamilyAttemptTimeout();

        const content = Buffer.from('{}');

        const request = jest
            .spyOn(axios, 'request')
            .mockResolvedValue({ data: content });

        try {
            const result = await testable_externalRead(
                'https://secdb.alpinelinux.org/v3.24/main.json',
                1024,
                signal,
            );

            expect(result).toEqual(content);

            expect(request).toHaveBeenCalledTimes(1);

            const configuration = request.mock.calls[0][0];

            expect(configuration.httpsAgent).toBeInstanceOf(HttpsAgent);

            expect(configuration.httpsAgent).toEqual(
                expect.objectContaining({
                    options: expect.objectContaining({
                        autoSelectFamily: true,
                        autoSelectFamilyAttemptTimeout: 1000,
                        keepAlive: true,
                        maxSockets: 2,
                        maxFreeSockets: 2,
                    }),
                }),
            );

            expect(configuration).toEqual(
                expect.objectContaining({
                    timeout: 15000,
                    maxContentLength: 1024,
                    maxRedirects: 0,
                    responseType: 'arraybuffer',
                    signal,
                }),
            );

            expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(
                originalTimeout,
            );
        } finally {
            request.mockRestore();
        }
    });
});
