import type { Container } from '../model/container';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import {
    appendNotificationDetails,
    MeaningfulNotificationQueue,
    notificationEvidence,
    notificationSummary,
    requiresClassification,
} from './meaningfulNotifications';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

function fixture(candidate = sha('2'), id = 'test-container'): Container {
    return {
        id,
        image: {
            id: sha('a'),
            registry: {
                name: 'hub.public',
                url: 'https://registry-1.docker.io/v2',
            },
            name: 'henrygd/beszel',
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

const known: EnrichedClassification = {
    classification: 'dependency_update',
    meaningful: true,
    reason: 'Verified package changes',
    applicationChanged: false,
    changes: [
        {
            package: 'openssl',
            type: 'apk',
            before: '1',
            after: '2',
        },
    ],
};

const identical: EnrichedClassification = {
    classification: 'identical_platform_image',
    meaningful: false,
    reason: 'Verified identical platform image',
    applicationChanged: false,
    changes: [],
};

const unknown: EnrichedClassification = {
    classification: 'unverified',
    meaningful: null,
    reason: 'Insufficient evidence',
    applicationChanged: null,
    changes: [],
};

function setup(enrichUpdates = false) {
    let now = 0;

    let evidence: EnrichedClassification | undefined;

    const current = new Map<string, Container>();

    const read = jest.fn(() => evidence);

    const get = (id: string) => current.get(id);

    const eligible = (container: Container) =>
        container.updateAvailable === true &&
        !container.isSnoozed &&
        !container.error;

    const queue = new MeaningfulNotificationQueue(
        read,
        () => now,
        undefined,
        enrichUpdates,
    );

    const observe = (container = fixture(), changed = true, once = true) => {
        current.set(container.id, container);

        queue.observe({ container, changed }, once, eligible);
    };

    return {
        queue,
        observe,
        current,
        read,
        get,
        eligible,
        setEvidence(value: EnrichedClassification | undefined) {
            evidence = value;
        },
        advance(value: number) {
            now += value;
        },
        claim() {
            return queue.claim(get, eligible);
        },
    };
}

describe('Meaningful notification policy', () => {
    test.each([
        'application_update',
        'dependency_update',
        'application_and_dependency_update',
        'security_update',
    ] as const)('accepts positive verified evidence %s', (classification) => {
        expect(
            notificationEvidence({
                ...known,
                classification,
            }),
        ).toBe(true);
    });

    test('does not notify from missing, unknown or identical evidence', () => {
        expect(notificationEvidence(undefined)).toBe(false);

        expect(notificationEvidence(unknown)).toBe(false);

        expect(notificationEvidence(identical)).toBe(false);
    });

    test('keeps ordinary tag updates outside classification policy', () => {
        const container = fixture();

        container.updateKind!.kind = 'tag';

        expect(requiresClassification(container)).toBe(false);
    });

    test('renders full dependency transitions and bounds large messages', () => {
        expect(appendNotificationDetails('Verified', known)).toBe(
            'Verified\n- openssl: 1 → 2',
        );

        const large = {
            ...known,
            changes: Array.from({ length: 30 }, (_, index) => ({
                package: `library-${index}`,
                type: 'dotnet',
                before: '1',
                after: '2',
            })),
        };
        const body = appendNotificationDetails('Release notes', large, 180);

        expect(body).toContain('Release notes');
        expect(body).toContain('library-0: 1 → 2');
        expect(body).toContain('more package changes not shown');
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(180);
    });

    test('uses verified package counts in the notification summary', () => {
        expect(notificationSummary(known)).toBe(
            'Dependency update · 1 package change',
        );
    });
});

describe('Deferred notification delivery', () => {
    test('retains once=true notification until evidence arrives', () => {
        const state = setup();

        state.observe();

        expect(state.claim()).toEqual([]);

        state.observe(fixture(), false);

        state.setEvidence(known);

        const claims = state.claim();

        expect(claims).toHaveLength(1);

        expect(claims[0].evidence).toEqual(known);

        claims[0].finish(true);

        state.observe(fixture(), false);

        expect(state.claim()).toEqual([]);
    });

    test('does not notify an old unchanged candidate with once=true', () => {
        const state = setup();

        state.setEvidence(known);
        state.observe(fixture(), false);

        expect(state.claim()).toEqual([]);
    });

    test('withholds identical and unknown candidates', () => {
        const state = setup();

        state.observe();

        state.setEvidence(identical);
        expect(state.claim()).toEqual([]);

        state.setEvidence(unknown);
        expect(state.claim()).toEqual([]);

        state.setEvidence(known);
        expect(state.claim()).toHaveLength(1);
    });

    test('does not duplicate concurrent deliveries', () => {
        const state = setup();

        state.setEvidence(known);
        state.observe();

        const [claim] = state.claim();

        expect(claim).toBeDefined();
        expect(state.claim()).toEqual([]);

        state.observe();

        expect(state.claim()).toEqual([]);

        claim.finish(true);

        state.observe();

        expect(state.claim()).toEqual([]);
    });

    test('retries failed delivery with a bounded interval', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        state.claim()[0].finish(false);

        expect(state.claim()).toEqual([]);

        state.advance(59999);
        expect(state.claim()).toEqual([]);

        state.advance(1);

        expect(state.claim()).toHaveLength(1);
    });

    test('does not send when the container is removed', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        state.current.clear();

        expect(state.claim()).toEqual([]);
    });

    test('revalidates candidate identity immediately before delivery', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        state.current.set('test-container', fixture(sha('3')));

        expect(state.claim()).toEqual([]);
    });

    test('revalidates trigger eligibility before delivery', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        expect(state.queue.claim(state.get, () => false)).toEqual([]);
    });

    test('does not deliver a snoozed candidate', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        const container = fixture();
        container.isSnoozed = true;

        state.current.set(container.id, container);

        expect(state.claim()).toEqual([]);
    });

    test('does not deliver an already updated container', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        const container = fixture();
        container.updateAvailable = false;

        state.current.set(container.id, container);

        expect(state.claim()).toEqual([]);
    });

    test('an old delivery cannot consume a replacement candidate', () => {
        const state = setup();

        state.observe();
        state.setEvidence(known);

        const first = state.claim()[0];

        state.observe(fixture(sha('3')));

        const second = state.claim()[0];

        expect(second).toBeDefined();

        first.finish(true);
        second.finish(false);

        state.advance(60000);

        expect(state.claim()).toHaveLength(1);
    });

    test('once=false can notify again on subsequent observations', () => {
        const state = setup();

        state.setEvidence(known);

        state.observe(fixture(), false, false);

        state.claim()[0].finish(true);

        expect(state.claim()).toEqual([]);

        state.observe(fixture(), false, false);

        expect(state.claim()).toHaveLength(1);
    });

    test('does not mutate stored container or cached evidence', () => {
        const state = setup();

        const container = fixture();
        const original = structuredClone(container);

        state.observe(container);
        state.setEvidence(known);

        const claim = state.claim()[0];

        claim.container.updateAvailable = false;
        claim.evidence.changes[0].package = 'modified';

        expect(container).toEqual(original);
        expect(known.changes[0].package).toBe('openssl');
    });

    test('bounds delivery claims to 16 per flush', () => {
        const state = setup();

        state.setEvidence(known);

        for (let index = 0; index < 20; index++) {
            state.observe(fixture(sha('2'), `container-${index}`));
        }

        const first = state.claim();

        expect(first).toHaveLength(16);

        first.forEach((claim) => claim.finish(true));

        expect(state.claim()).toHaveLength(4);
    });

    test('bounds retained pending candidates', () => {
        const state = setup();

        for (let index = 0; index < 129; index++) {
            state.observe(fixture(sha('2'), `container-${index}`));
        }

        state.setEvidence(known);

        let count = 0;

        for (;;) {
            const claims = state.claim();

            if (claims.length === 0) break;

            count += claims.length;

            claims.forEach((claim) => claim.finish(true));
        }

        expect(count).toBe(128);
    });
});

describe('Verified changes across rebuilt candidates', () => {
    const extended: EnrichedClassification = {
        ...known,
        changes: [
            ...known.changes,
            { package: 'busybox', type: 'apk', before: '1', after: '2' },
        ],
    };

    function security(cves: string[]): EnrichedClassification {
        const identity = {
            registry: 'hub.public',
            repository: 'example/image',
            os: 'linux',
            architecture: 'amd64',
            manifest: sha('1'),
            config: sha('a'),
        };
        return {
            ...extended,
            classification: 'security_update',
            applicationChanged: null,
            securityEvidence: {
                installed: identity,
                available: {
                    ...identity,
                    manifest: sha('2'),
                    config: sha('b'),
                },
                status: 'confirmed',
                count: cves.length,
                assessed: 1,
                incomplete: 0,
                fixes: cves.map((cve) => ({
                    cve,
                    package: 'openssl',
                    binaryPackages: ['libssl'],
                    ecosystem: 'Alpine:v3.24',
                    before: '1',
                    after: '2',
                    fixed: '2',
                    advisory: 'ALPINE-' + cve,
                    url: 'https://example.test',
                })),
            },
        };
    }

    test('suppresses the same or reordered package evidence across digests', () => {
        const state = setup();
        state.setEvidence(extended);
        state.observe();
        state.claim()[0].finish(true);
        state.setEvidence({
            ...extended,
            changes: [...extended.changes].reverse(),
        });
        state.observe(fixture(sha('3')));
        expect(state.claim()).toEqual([]);
        state.setEvidence(known);
        state.observe(fixture(sha('4')));
        expect(state.claim()).toEqual([]);
    });

    test('delivers newly verified package transitions and suppresses subsequent rebuilds', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        state.setEvidence(extended);
        state.observe(fixture(sha('3')));
        state.claim()[0].finish(true);
        state.observe(fixture(sha('4')));
        expect(state.claim()).toEqual([]);
        state.setEvidence({
            ...known,
            changes: [{ ...known.changes[0], after: '3' }],
        });
        state.observe(fixture(sha('5')));
        expect(state.claim()).toHaveLength(1);
    });

    test('suppresses repeated CVEs but delivers a new verified CVE', () => {
        const state = setup();
        state.setEvidence(security(['CVE-2026-1234']));
        state.observe();
        state.claim()[0].finish(true);
        state.observe(fixture(sha('3')));
        expect(state.claim()).toEqual([]);
        state.setEvidence(security(['CVE-2026-1234', 'CVE-2026-1235']));
        state.observe(fixture(sha('4')));
        expect(state.claim()).toHaveLength(1);
    });

    test('does not suppress changes after the installed image changes', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        const replacement = fixture(sha('3'));
        replacement.image.id = sha('b');
        state.observe(replacement);
        expect(state.claim()).toHaveLength(1);
    });

    test('preserves per-candidate behavior for verified application changes', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        state.setEvidence({
            ...known,
            applicationChanged: true,
            classification: 'application_and_dependency_update',
        });
        state.observe(fixture(sha('3')));
        expect(state.claim()).toHaveLength(1);
    });

    test('preserves per-candidate behavior for verified base changes', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        const identity = {
            registry: 'hub.public',
            repository: 'example/image',
            os: 'linux',
            architecture: 'amd64',
            manifest: sha('1'),
            config: sha('a'),
        };
        state.setEvidence({
            ...known,
            baseEvidence: {
                installed: identity,
                available: identity,
                repository: 'example/base',
                installedManifest: sha('1'),
                availableManifest: sha('2'),
                installedInheritedLayers: 1,
                availableInheritedLayers: 2,
                changed: true,
            },
        });
        state.observe(fixture(sha('3')));
        expect(state.claim()).toHaveLength(1);
    });

    test('failed delivery is not recorded as reported evidence', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(false);
        state.observe(fixture(sha('3')));
        expect(state.claim()).toHaveLength(1);
    });

    test('preserves reported evidence during temporary ineligibility', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        const snoozed = fixture();
        snoozed.isSnoozed = true;
        state.observe(snoozed);
        expect(state.claim()).toEqual([]);
        state.observe(fixture(sha('3')));
        expect(state.claim()).toEqual([]);
    });

    test('does not hide newly verified facts for a previously suppressed candidate', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        state.observe(fixture(sha('3')));
        expect(state.claim()).toEqual([]);
        state.setEvidence(extended);
        expect(state.claim()).toHaveLength(1);
    });

    test('does not infer a combined delivery from separate reported fact sets', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        state.claim()[0].finish(true);
        state.setEvidence({ ...known, changes: [extended.changes[1]] });
        state.observe(fixture(sha('3')));
        state.claim()[0].finish(true);
        state.setEvidence(extended);
        state.observe(fixture(sha('4')));
        expect(state.claim()).toHaveLength(1);
    });

    test('preserves intentional once=false delivery across rebuilds', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe(fixture(), true, false);
        state.claim()[0].finish(true);
        state.observe(fixture(sha('3')), true, false);
        expect(state.claim()).toHaveLength(1);
    });

    test('compares large change sets exactly without unbounded history', () => {
        const state = setup();
        const large = {
            ...known,
            changes: Array.from({ length: 33 }, (_, i) => ({
                ...known.changes[0],
                package: 'package-' + i,
            })),
        };
        state.setEvidence(large);
        state.observe();
        state.claim()[0].finish(true);
        state.setEvidence({ ...large, changes: [...large.changes].reverse() });
        state.observe(fixture(sha('3')));
        expect(state.claim()).toEqual([]);
        state.setEvidence({
            ...large,
            changes: [
                ...large.changes,
                { ...known.changes[0], package: 'extra' },
            ],
        });
        state.observe(fixture(sha('4')));
        expect(state.claim()).toHaveLength(1);
    });

    test('records a successful earlier delivery even when a replacement is waiting', () => {
        const state = setup();
        state.setEvidence(known);
        state.observe();
        const original = state.claim()[0];
        state.observe(fixture(sha('3')));
        original.finish(true);
        expect(state.claim()).toEqual([]);
    });
});

describe('Bounded notification enrichment', () => {
    test('waits for evidence and preserves the original deadline across restart', () => {
        const state = setup(true);
        state.observe();
        expect(state.claim()).toEqual([]);
        expect(state.queue.nextWake()).toBe(300000);
        state.advance(299999);
        state.queue.restore(JSON.parse(JSON.stringify(state.queue.snapshot())));
        expect(state.claim()).toEqual([]);
        state.advance(1);
        const claims = state.claim();
        expect(claims).toHaveLength(1);
        expect(claims[0].allowFallback).toBe(true);
        claims[0].finish(true);
        expect(state.queue.nextWake()).toBeUndefined();
        state.setEvidence(known);
        state.observe();
        expect(state.claim()).toEqual([]);
    });
    test('delivers verified evidence before the deadline', () => {
        const state = setup(true);
        state.observe();
        state.advance(9000);
        state.setEvidence(known);
        const claims = state.claim();
        expect(claims).toHaveLength(1);
        expect(claims[0].allowFallback).toBe(false);
        claims[0].finish(true);
        expect(state.claim()).toEqual([]);
    });
    test('replacement candidates receive independent deadlines', () => {
        const state = setup(true);
        state.observe();
        state.advance(299999);
        state.observe(fixture(sha('3')));
        state.advance(1);
        expect(state.claim()).toEqual([]);
        state.advance(299999);
        expect(state.claim()).toHaveLength(1);
    });
});
