import type { Container } from '../model/container';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import {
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

function setup() {
    let now = 0;

    let evidence: EnrichedClassification | undefined;

    const current = new Map<string, Container>();

    const read = jest.fn(() => evidence);

    const get = (id: string) => current.get(id);

    const eligible = (container: Container) =>
        container.updateAvailable === true &&
        !container.isSnoozed &&
        !container.error;

    const queue = new MeaningfulNotificationQueue(read, () => now);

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
