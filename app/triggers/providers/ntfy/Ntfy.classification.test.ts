import { openMeaningfulNotificationState } from '../../meaningfulNotificationState';
import axios from 'axios';
import Ntfy from './Ntfy';
import type { Container } from '../../../model/container';
import * as event from '../../../event';
import * as storeContainer from '../../../store/container';
import {
    classificationEnabled,
    readUpdateClassification,
} from '../../../watchers/classificationRuntime';
import type { EnrichedClassification } from '../../../registries/updateClassificationEnrichment';
import { withVersionEvidence } from '../../../watchers/versionEvidence';

jest.mock('axios');

jest.mock('../../meaningfulNotificationState', () => ({
    openMeaningfulNotificationState: jest.fn(),
}));

jest.mock('../../../event');

jest.mock('../../../store/container', () => ({
    getContainer: jest.fn(),
}));

jest.mock('../../../watchers/classificationRuntime', () => ({
    classificationEnabled: jest.fn(),
    readUpdateClassification: jest.fn(),
}));
jest.mock('../../../watchers/versionEvidence', () => ({
    withVersionEvidence: jest.fn(),
}));

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const enabled = jest.mocked(classificationEnabled);
const read = jest.mocked(readUpdateClassification);
const get = jest.mocked(storeContainer.getContainer);
const http = jest.mocked(axios);

const known: EnrichedClassification = {
    classification: 'dependency_update',
    meaningful: true,
    applicationChanged: false,
    reason: 'Verified package changes',
    changes: [
        {
            package: 'openssl',
            type: 'apk',
            before: '1',
            after: '2',
        },
    ],
};

const unknown: EnrichedClassification = {
    classification: 'unverified',
    meaningful: null,
    applicationChanged: null,
    reason: 'Insufficient evidence',
    changes: [],
};

const identical: EnrichedClassification = {
    classification: 'identical_platform_image',
    meaningful: false,
    applicationChanged: false,
    reason: 'Verified identical platform image',
    changes: [],
};

function fixture(candidate = sha('2'), id = 'example'): Container {
    return {
        id,
        name: id,
        displayName: id,
        watcher: 'local',
        image: {
            id: sha('a'),
            name: 'henrygd/beszel',
            registry: {
                name: 'hub.public',
                url: 'https://registry-1.docker.io/v2',
            },
            os: 'linux',
            architecture: 'amd64',
            tag: {
                value: 'latest',
                semver: false,
            },
            digest: {
                watch: true,
                value: sha('1'),
            },
        },
        result: {
            tag: 'latest',
            digest: candidate,
        },
        updateAvailable: true,
        updateKind: {
            kind: 'digest',
            localValue: sha('1'),
            remoteValue: candidate,
        },
    } as Container;
}

function setup(
    options: {
        meaningfulonly?: boolean;
        enrichupdates?: boolean;
        mode?: string;
        once?: boolean;
    } = {},
) {
    const ntfy = new Ntfy();

    ntfy.type = 'ntfy';
    ntfy.name = 'example';

    ntfy.configuration = {
        url: 'https://example.test',
        topic: 'test',
        auto: true,
        once: true,
        mode: 'simple',
        threshold: 'all',
        meaningfulonly: true,
        simpletitle: 'Update for ${container.name}',
        simplebody: 'Available: ${container.name}',
        batchtitle: '${containers.length} updates available',
        ...options,
    };

    const containers = new Map<string, Container>();

    get.mockImplementation((id) => containers.get(id));

    return {
        ntfy,
        containers,

        async observe(container = fixture(), changed = true) {
            containers.set(container.id, container);

            await ntfy.handleContainerReport({
                container,
                changed,
            });
        },

        async batch(items: Container[]) {
            for (const container of items) {
                containers.set(container.id, container);
            }

            await ntfy.handleContainerReports(
                items.map((container) => ({
                    container,
                    changed: true,
                })),
            );
        },
    };
}

beforeEach(() => {
    jest.resetAllMocks();

    jest.mocked(openMeaningfulNotificationState).mockReturnValue({
        load: () => [],
        save: jest.fn(),
    });

    enabled.mockReturnValue(true);
    read.mockReturnValue(undefined);
    jest.mocked(withVersionEvidence).mockImplementation(
        (container) => container,
    );
    http.mockResolvedValue({ data: {} });
});

describe('Optional ntfy classification configuration', () => {
    test('accepts explicit meaningful-only mode', () => {
        const { ntfy } = setup();

        expect(
            ntfy.validateConfiguration({
                url: 'https://example.test',
                topic: 'test',
                meaningfulonly: true,
            }).meaningfulonly,
        ).toBe(true);
    });

    test('does not enable filtering by default', () => {
        const { ntfy } = setup();

        expect(
            ntfy.validateConfiguration({
                url: 'https://example.test',
                topic: 'test',
            }).meaningfulonly,
        ).toBeUndefined();
    });

    test('enables enrichment independently of the meaningful-only filter', () => {
        const { ntfy } = setup();

        expect(
            ntfy.validateConfiguration({ enrichupdates: 'true' }),
        ).toMatchObject({
            enrichupdates: true,
        });
        expect(
            ntfy.validateConfiguration({
                enrichupdates: false,
                meaningfulonly: true,
            }),
        ).toMatchObject({
            enrichupdates: false,
            meaningfulonly: true,
        });
        expect(() =>
            ntfy.validateConfiguration({
                enrichupdates: 'true',
                meaningfulonly: 'true',
            }),
        ).toThrow();
    });
});

describe('Per-update ntfy evidence enrichment', () => {
    const options = { enrichupdates: true, meaningfulonly: false };

    test('waits for socket-proxy evidence and sends only once', async () => {
        const state = setup(options);
        await state.ntfy.init();
        const socketProxy = fixture(sha('2'), 'socket-proxy');
        socketProxy.image.name = 'tecnativa/docker-socket-proxy';
        read.mockReturnValue(unknown);
        await state.observe(socketProxy, false);
        expect(http).not.toHaveBeenCalled();
        expect(event.registerVersionEvidenceChanged).toHaveBeenCalled();
        read.mockReturnValue(known);
        await state.ntfy.flushMeaningfulNotifications();
        expect(http).toHaveBeenCalledTimes(1);
        await state.observe(socketProxy);
        expect(http).toHaveBeenCalledTimes(1);
        await state.ntfy.deregisterComponent();
    });

    test('keeps exact receipts after restart, snoozing, and a replacement with the same facts', async () => {
        let snapshot: unknown = [];
        jest.mocked(openMeaningfulNotificationState).mockReturnValue({
            load: () => snapshot,
            save: (entries) => {
                snapshot = structuredClone(entries);
            },
        });
        const first = setup(options);
        read.mockReturnValue(known);
        await first.ntfy.init();
        const original = fixture();
        await first.observe(original);
        await first.observe({ ...original, isSnoozed: true });
        await first.observe(original, false);
        expect(http).toHaveBeenCalledTimes(1);

        const second = setup(options);
        await second.ntfy.init();
        await second.observe({
            ...original,
            image: { ...original.image, version: 'new display metadata' },
        });
        await second.observe(fixture(sha('3')), false);
        await second.observe(original);

        expect(http).toHaveBeenCalledTimes(2);
        expect(http).toHaveBeenLastCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    message:
                        'Available: example\nDependency update · 1 package change\n- openssl: 1 → 2',
                }),
            }),
        );
    });

    test('uses a batch fallback when classification is disabled or the registry is unsupported', async () => {
        const state = setup({ ...options, mode: 'batch' });
        enabled.mockReturnValue(false);
        await state.ntfy.init();
        const item = fixture();
        item.image.registry.url = 'https://registry.example.test/v2';

        await state.batch([item]);

        expect(http).toHaveBeenCalledTimes(1);
        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    message: expect.stringContaining(
                        'Image digest changed. Functional and security details are not yet verified.',
                    ),
                }),
            }),
        );
    });

    test('falls back to in-memory delivery when state storage is unavailable', async () => {
        jest.mocked(openMeaningfulNotificationState).mockImplementation(() => {
            throw new Error('Could not open notification state');
        });
        const state = setup(options);
        await state.ntfy.init();

        read.mockReturnValue(known);
        await state.observe(fixture(), false);
        await state.observe(fixture());

        expect(http).toHaveBeenCalledTimes(1);
    });

    test('adds exact publisher revisions and a verified unchanged component when cached', async () => {
        const state = setup(options);
        await state.ntfy.init();
        const socketProxy = fixture(sha('2'), 'socket-proxy');
        socketProxy.image.name = 'tecnativa/docker-socket-proxy';
        const source = 'https://github.com/Tecnativa/docker-socket-proxy';
        const before = '1d2966298e83ca5253e1b95b54e9cf6d081855af';
        const after = '8dbf6078517214ecf8473f95edd3a9d1db7e5e38';
        const proof = (revision: string, reference: string) => ({
            kind: 'build' as const,
            reference,
            verifiedAt: 1796926767,
            identity: {
                registry: socketProxy.image.registry.url,
                repository: socketProxy.image.name,
                manifest: reference,
                config: socketProxy.image.id,
                os: 'linux',
                architecture: 'amd64',
            },
            metadata: {
                provider: 'immutable_image_config' as const,
                source,
                revision,
                manifest: reference,
                config: socketProxy.image.id,
                created: '2026-12-10T14:19:21.641Z',
                component: 'HAProxy',
                componentVersion: '3.4.9',
            },
        });
        jest.mocked(withVersionEvidence).mockReturnValue({
            ...socketProxy,
            versionEvidence: {
                channel: 'latest',
                installed: proof(before, sha('1')),
                available: proof(after, sha('2')),
            },
        });

        read.mockReturnValue(known);
        await state.observe(socketProxy);

        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    message: expect.stringContaining(
                        `HAProxy unchanged at 3.4.9\nPublisher source comparison: ${source}/compare/${before}...${after}`,
                    ),
                }),
            }),
        );
    });
});

describe('Verified release notification details', () => {
    test('includes publisher versions, highlights and link', async () => {
        const state = setup({ enrichupdates: true, meaningfulonly: false });
        await state.ntfy.init();
        read.mockReturnValue({
            ...known,
            classification: 'application_update',
            applicationChanged: true,
            changes: [],
            release: {
                installedVersion: 'v2.9.1',
                availableVersion: 'v2.10.0',
                highlights: ['Improved search'],
                url: 'https://github.com/gethomepage/homepage/releases/tag/v2.10.0',
            },
        });
        await state.observe();
        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    message: expect.stringContaining(
                        'Application: v2.9.1 → v2.10.0\n- Improved search\nRelease notes: https://github.com/gethomepage/homepage/releases/tag/v2.10.0',
                    ),
                }),
            }),
        );
        await state.ntfy.deregisterComponent();
    });
});

describe('Automatic notification delivery', () => {
    test('preserves existing notifications when filtering is disabled', async () => {
        const state = setup({
            meaningfulonly: false,
        });

        await state.observe();

        expect(http).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();

        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    message: 'Available: example',
                }),
            }),
        );
    });

    test('defers a digest notification until positive evidence exists', async () => {
        const state = setup();

        await state.observe();

        expect(http).not.toHaveBeenCalled();

        read.mockReturnValue(known);

        await state.ntfy.flushMeaningfulNotifications();

        expect(http).toHaveBeenCalledTimes(1);

        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                timeout: 15000,
                data: expect.objectContaining({
                    message:
                        'Available: example\nDependency update · 1 package change\n- openssl: 1 → 2',
                }),
            }),
        );
    });

    test('preserves a pending once=true notification after unchanged reports', async () => {
        const state = setup();

        await state.observe();
        await state.observe(fixture(), false);

        read.mockReturnValue(known);

        await state.ntfy.flushMeaningfulNotifications();
        await state.ntfy.flushMeaningfulNotifications();
        await state.observe(fixture(), false);

        expect(http).toHaveBeenCalledTimes(1);
    });

    test.each([unknown, identical])(
        'withholds non-positive evidence: $classification',
        async (evidence) => {
            const state = setup();

            read.mockReturnValue(evidence);

            await state.observe();

            expect(http).not.toHaveBeenCalled();
        },
    );

    test('does not emit unknown digest alerts if global evidence is disabled', async () => {
        const state = setup();

        enabled.mockReturnValue(false);
        read.mockReturnValue(known);

        await state.observe();

        expect(http).not.toHaveBeenCalled();
    });

    test('preserves ordinary tag notifications', async () => {
        const state = setup();
        const container = fixture();

        container.updateKind!.kind = 'tag';

        await state.observe(container);

        expect(http).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();
    });

    test('does not change direct manual notification behaviour', async () => {
        const { ntfy } = setup();

        await ntfy.trigger(fixture());

        expect(http).toHaveBeenCalledTimes(1);

        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    message: 'Available: example',
                }),
            }),
        );

        expect(read).not.toHaveBeenCalled();
    });

    test('preserves update success notifications', async () => {
        const { ntfy } = setup();

        ntfy.configuration.events = ['success'];
        ntfy.configuration.successtitle = 'Success';
        ntfy.configuration.successbody = 'Updated';

        await ntfy.handleContainerUpdateSuccess(fixture());

        expect(http).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();
    });

    test('rejects a changed candidate before deferred delivery', async () => {
        const state = setup();

        await state.observe();

        state.containers.set('example', fixture(sha('3')));

        read.mockReturnValue(known);

        await state.ntfy.flushMeaningfulNotifications();

        expect(http).not.toHaveBeenCalled();
    });

    test('rejects a snoozed update before deferred delivery', async () => {
        const state = setup();

        await state.observe();

        const container = fixture();
        container.isSnoozed = true;

        state.containers.set(container.id, container);

        read.mockReturnValue(known);

        await state.ntfy.flushMeaningfulNotifications();

        expect(http).not.toHaveBeenCalled();
    });

    test('retains existing digest trigger exclusion', async () => {
        const state = setup();

        state.ntfy.configuration.ondigest = false;

        read.mockReturnValue(known);

        await state.observe();

        expect(http).not.toHaveBeenCalled();
    });

    test('retains existing semver threshold', async () => {
        const state = setup();

        state.ntfy.configuration.threshold = 'major-only';

        const container = fixture();

        container.updateKind!.semverDiff = 'patch';

        read.mockReturnValue(known);

        await state.observe(container);

        expect(http).not.toHaveBeenCalled();
    });

    test('does not duplicate overlapping flushes', async () => {
        const state = setup();

        await state.observe();

        read.mockReturnValue(known);

        let complete: () => void = () => undefined;

        const pending = new Promise<void>((resolve) => {
            complete = resolve;
        });

        const send = jest
            .spyOn(state.ntfy, 'trigger')
            .mockImplementation(() => pending);

        const first = state.ntfy.flushMeaningfulNotifications();

        await state.ntfy.flushMeaningfulNotifications();

        complete();
        await first;

        expect(send).toHaveBeenCalledTimes(1);
    });

    test('batches only positively classified digest updates', async () => {
        const state = setup({ mode: 'batch' });

        await state.batch([
            fixture(sha('2'), 'first'),
            fixture(sha('3'), 'second'),
        ]);

        expect(http).not.toHaveBeenCalled();

        read.mockImplementation((container) =>
            container.id === 'first' ? known : unknown,
        );

        await state.ntfy.flushMeaningfulNotifications();

        expect(http).toHaveBeenCalledTimes(1);

        expect(http).toHaveBeenCalledWith(
            expect.objectContaining({
                timeout: 15000,
                data: expect.objectContaining({
                    title: '1 updates available',
                    message: expect.stringContaining('Dependency update'),
                }),
            }),
        );

        const request = http.mock.calls[0][0];

        expect(JSON.stringify(request)).not.toContain('Available: second');
    });

    test('retains failed deliveries for a later retry', async () => {
        const clock = jest.spyOn(Date, 'now');
        clock.mockReturnValue(0);

        try {
            const state = setup();

            read.mockReturnValue(known);

            http.mockRejectedValueOnce(new Error('Offline'));

            await state.observe();

            expect(http).toHaveBeenCalledTimes(1);

            await state.ntfy.flushMeaningfulNotifications();

            expect(http).toHaveBeenCalledTimes(1);

            clock.mockReturnValue(60000);

            await state.ntfy.flushMeaningfulNotifications();

            expect(http).toHaveBeenCalledTimes(2);
        } finally {
            clock.mockRestore();
        }
    });
});

describe('Evidence completion lifecycle', () => {
    test('subscribes and unregisters the same listener', async () => {
        const state = setup();

        await state.ntfy.init();

        expect(event.registerVersionEvidenceChanged).toHaveBeenCalledTimes(1);

        const listener = jest.mocked(event.registerVersionEvidenceChanged).mock
            .calls[0][0];

        await state.observe();

        read.mockReturnValue(known);

        listener();

        await Promise.resolve();
        await Promise.resolve();

        expect(http).toHaveBeenCalledTimes(1);

        await state.ntfy.deregisterComponent();

        expect(event.unregisterVersionEvidenceChanged).toHaveBeenCalledWith(
            listener,
        );

        await state.observe(fixture(sha('3')));
        listener();

        expect(http).toHaveBeenCalledTimes(1);
    });

    test('does not subscribe in manual mode', async () => {
        const { ntfy } = setup();

        ntfy.configuration.auto = false;

        await ntfy.init();

        expect(event.registerVersionEvidenceChanged).not.toHaveBeenCalled();
    });
});

describe('Restart-safe meaningful notifications', () => {
    test('restores pending evidence and delivers only once across restarts', async () => {
        let persisted: unknown = [];

        jest.mocked(openMeaningfulNotificationState).mockReturnValue({
            load: () => structuredClone(persisted),
            save: (entries) => {
                persisted = structuredClone(entries);
            },
        });

        const first = setup();

        await first.ntfy.init();
        await first.observe();

        expect(http).not.toHaveBeenCalled();

        await first.ntfy.deregisterComponent();

        const restarted = setup();

        await restarted.ntfy.init();

        read.mockReturnValue(known);

        await restarted.observe(fixture(), false);

        expect(http).toHaveBeenCalledTimes(1);

        await restarted.ntfy.deregisterComponent();

        const third = setup();

        await third.ntfy.init();
        await third.observe(fixture(), true);

        expect(http).toHaveBeenCalledTimes(1);

        await third.ntfy.deregisterComponent();
    });

    test('continues delivering verified notifications when persistence fails', async () => {
        jest.mocked(openMeaningfulNotificationState).mockReturnValue({
            load: () => {
                throw new Error('Invalid state');
            },
            save: () => {
                throw new Error('Storage unavailable');
            },
        });

        const state = setup();

        await state.ntfy.init();

        read.mockReturnValue(known);

        await state.observe();

        expect(http).toHaveBeenCalledTimes(1);

        await state.ntfy.deregisterComponent();
    });
});

describe('Verified rebuild notification filtering', () => {
    test('sends one automatic notification for equivalent digests and another for new changes', async () => {
        const state = setup();
        read.mockReturnValue(known);
        await state.observe();
        await state.observe(fixture(sha('3')));
        expect(http).toHaveBeenCalledTimes(1);
        read.mockReturnValue({
            ...known,
            changes: [{ ...known.changes[0], after: '3' }],
        });
        await state.observe(fixture(sha('4')));
        expect(http).toHaveBeenCalledTimes(2);
    });

    test('does not record a different evidence payload than the one delivered', async () => {
        const state = setup();
        read.mockReturnValueOnce(known).mockReturnValue({
            ...known,
            changes: [{ ...known.changes[0], after: '3' }],
        });
        await state.observe();
        expect(http).not.toHaveBeenCalled();
    });
});
