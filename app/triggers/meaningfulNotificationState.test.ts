import {
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMeaningfulNotificationState } from './meaningfulNotificationState';
import { MeaningfulNotificationQueue } from './meaningfulNotifications';
import type { Container } from '../model/container';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';

const destination = {
    id: 'ntfy.example',
    url: 'https://example.test',
    topic: 'test-topic',
};

const sha = (value: string) => `sha256:${value.repeat(64)}`;

const known: EnrichedClassification = {
    classification: 'dependency_update',
    meaningful: true,
    reason: 'Verified package changes',
    applicationChanged: false,
    changes: [],
};

function fixture(candidate = sha('2')): Container {
    return {
        id: 'example',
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

let directory: string;

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'wud-notification-test-'));
});

afterEach(() => {
    rmSync(directory, {
        recursive: true,
        force: true,
    });
});

const eligible = () => true;

function queue(evidence?: EnrichedClassification) {
    const storage = openMeaningfulNotificationState(destination, directory);

    const result = new MeaningfulNotificationQueue(
        () => evidence,
        () => 1000,
        storage.save,
    );

    result.restore(storage.load());

    return result;
}

describe('Persistent notification state', () => {
    test('starts empty without an existing file', () => {
        expect(queue().snapshot()).toEqual([]);
    });

    test('restores an awaiting notification after restart', () => {
        const container = fixture();
        const original = queue();

        original.observe({ container, changed: true }, true, eligible);

        expect(original.claim(() => container, eligible)).toEqual([]);

        const restarted = queue(known);

        restarted.observe({ container, changed: false }, true, eligible);

        expect(restarted.claim(() => container, eligible)).toHaveLength(1);
    });

    test('does not resend a successfully delivered candidate', () => {
        const container = fixture();
        const original = queue(known);

        original.observe({ container, changed: true }, true, eligible);

        original.claim(() => container, eligible)[0].finish(true);

        const restarted = queue(known);

        restarted.observe({ container, changed: true }, true, eligible);

        expect(restarted.claim(() => container, eligible)).toEqual([]);
    });

    test('retries a claim interrupted before delivery acknowledgement', () => {
        const container = fixture();
        const original = queue(known);

        original.observe({ container, changed: true }, true, eligible);

        expect(original.claim(() => container, eligible)).toHaveLength(1);

        expect(queue(known).claim(() => container, eligible)).toHaveLength(1);
    });

    test('discards restored state for an old candidate', () => {
        const container = fixture();

        queue().observe({ container, changed: true }, true, eligible);

        const restarted = queue(known);

        expect(restarted.claim(() => fixture(sha('3')), eligible)).toEqual([]);

        expect(queue().snapshot()).toEqual([]);
    });

    test('discards removed containers', () => {
        queue().observe(
            {
                container: fixture(),
                changed: true,
            },
            true,
            eligible,
        );

        queue(known).claim(() => undefined, eligible);

        expect(queue().snapshot()).toEqual([]);
    });

    test('isolates changed destinations and trigger instances', () => {
        queue().observe(
            {
                container: fixture(),
                changed: true,
            },
            true,
            eligible,
        );

        expect(
            openMeaningfulNotificationState(
                { ...destination, topic: 'other' },
                directory,
            ).load(),
        ).toEqual([]);

        expect(
            openMeaningfulNotificationState(
                { ...destination, id: 'ntfy.other' },
                directory,
            ).load(),
        ).toEqual([]);
    });

    test('writes private state without raw image metadata', () => {
        queue().observe(
            {
                container: fixture(),
                changed: true,
            },
            true,
            eligible,
        );

        const files = readdirSync(directory);

        expect(files).toHaveLength(1);

        const path = join(directory, files[0]);

        const raw = readFileSync(path, 'utf8');

        expect(statSync(path).mode & 0o777).toBe(0o600);

        expect(raw).not.toContain('henrygd/beszel');
        expect(raw).not.toContain(destination.topic);
        expect(raw).not.toContain(destination.url);
        expect(raw).not.toContain('inFlight');

        expect(JSON.parse(raw).entries[0].key).toMatch(/^[0-9a-f]{64}$/);
    });

    test('rejects malformed and oversized state files', () => {
        queue().observe(
            {
                container: fixture(),
                changed: true,
            },
            true,
            eligible,
        );

        const path = join(directory, readdirSync(directory)[0]);

        writeFileSync(path, '{invalid');

        expect(() => queue()).toThrow();

        writeFileSync(path, Buffer.alloc(512 * 1024 + 1));

        expect(() => queue()).toThrow();
    });

    test('rejects invalid entries without replacing valid state', () => {
        const current = queue();

        current.observe(
            {
                container: fixture(),
                changed: true,
            },
            true,
            eligible,
        );

        const original = current.snapshot();

        expect(() => current.restore([...original, original[0]])).toThrow();

        expect(current.snapshot()).toEqual(original);
    });

    test('does not follow a symbolic link when loading state', () => {
        queue().observe(
            {
                container: fixture(),
                changed: true,
            },
            true,
            eligible,
        );

        const path = join(directory, readdirSync(directory)[0]);

        const target = join(directory, 'other.json');

        writeFileSync(target, readFileSync(path));

        unlinkSync(path);
        symlinkSync(target, path);

        expect(() => queue()).toThrow();
    });

    test('persists failure retry state across restart', () => {
        const container = fixture();
        const original = queue(known);

        original.observe({ container, changed: true }, true, eligible);

        original.claim(() => container, eligible)[0].finish(false);

        const restarted = queue(known);

        expect(restarted.snapshot()[0].retryAfter).toBe(61000);

        expect(restarted.claim(() => container, eligible)).toEqual([]);
    });
});

describe('Persistent verified change history', () => {
    const changes: EnrichedClassification = {
        ...known,
        changes: [{ package: 'openssl', type: 'apk', before: '1', after: '2' }],
    };

    test('suppresses equivalent rebuilt candidates after restart without raw package metadata', () => {
        const original = queue(changes);
        const first = fixture();
        original.observe({ container: first, changed: true }, true, eligible);
        original.claim(() => first, eligible)[0].finish(true);
        const raw = readFileSync(
            join(directory, readdirSync(directory)[0]),
            'utf8',
        );
        expect(raw).not.toContain('openssl');
        const restarted = queue(changes);
        const second = fixture(sha('3'));
        restarted.observe({ container: second, changed: true }, true, eligible);
        expect(restarted.claim(() => second, eligible)).toEqual([]);
        expect(queue(changes).claim(() => second, eligible)).toEqual([]);
    });

    test('accepts old state without inventing previously delivered evidence', () => {
        const original = queue(changes);
        const first = fixture();
        original.observe({ container: first, changed: true }, true, eligible);
        original.claim(() => first, eligible)[0].finish(true);
        const old = original
            .snapshot()
            .map(({ id, key, pending, sent, retryAfter }) => ({
                id,
                key,
                pending,
                sent,
                retryAfter,
            }));
        const restored = queue(changes);
        restored.restore(old);
        restored.observe({ container: first, changed: false }, true, eligible);
        expect(restored.claim(() => first, eligible)).toEqual([]);
        const second = fixture(sha('3'));
        restored.observe({ container: second, changed: true }, true, eligible);
        expect(restored.claim(() => second, eligible)).toHaveLength(1);
    });

    test('rejects malformed reported change history', () => {
        const original = queue(changes);
        const first = fixture();
        original.observe({ container: first, changed: true }, true, eligible);
        original.claim(() => first, eligible)[0].finish(true);
        const before = original.snapshot();
        expect(() =>
            original.restore([{ ...before[0], reported: [['not-a-hash']] }]),
        ).toThrow();
        expect(original.snapshot()).toEqual(before);
    });
});
