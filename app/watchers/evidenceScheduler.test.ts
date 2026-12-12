import type { Container } from '../model/container';
import type { ResolvedVersions } from '../registries/versionEvidenceProviders';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import { EvidenceJobGate, EvidenceScheduler } from './evidenceScheduler';
import { VersionEvidenceCache } from './versionEvidence';
import { UpdateClassificationCache } from './updateClassification';
import {
    classificationEnabled,
    readUpdateClassification,
    scheduleUpdateClassification,
} from './classificationRuntime';

const sha = (value: string) => `sha256:${value.repeat(64)}`;

function fixture(): Container {
    return {
        id: 'test-container',
        image: {
            id: sha('a'),
            registry: {
                name: 'ghcr.public',
                url: 'https://ghcr.io/v2',
            },
            name: 'dispatcharr/dispatcharr',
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
            version: '1.2.3',
        },
        result: {
            tag: 'latest',
            digest: sha('2'),
            version: '1.2.4',
        },
        updateAvailable: true,
        updateKind: {
            kind: 'digest',
            localValue: sha('1'),
            remoteValue: sha('2'),
        },
    } as Container;
}

const known: EnrichedClassification = {
    classification: 'application_update',
    meaningful: true,
    applicationChanged: true,
    reason: 'Verified release',
    changes: [],
};

describe('Shared optional evidence job permit', () => {
    test('allows one active job across providers', () => {
        const gate = new EvidenceJobGate();

        const release = gate.start(0);

        expect(gate.canStart(60000)).toBe(false);

        expect(() => gate.start(60000)).toThrow();

        release();

        expect(gate.canStart(60000)).toBe(true);
    });

    test('maintains minimum interval after early completion', () => {
        const gate = new EvidenceJobGate();

        gate.start(0)();

        expect(gate.canStart(59999)).toBe(false);
        expect(gate.canStart(60000)).toBe(true);
    });

    test('old permit cannot release a subsequent job', () => {
        const gate = new EvidenceJobGate();

        const old = gate.start(0);

        old();

        const current = gate.start(60000);

        old();

        expect(gate.canStart(120000)).toBe(false);

        current();

        expect(gate.canStart(120000)).toBe(true);
    });

    test('both actual caches share a permit', async () => {
        let now = 0;

        const gate = new EvidenceJobGate();

        let complete: (value: ResolvedVersions) => void = () => undefined;

        const pending = new Promise<ResolvedVersions>((resolve) => {
            complete = resolve;
        });

        const versionResolve = jest.fn(() => pending);

        const classificationResolve = jest.fn(async () => known);

        const version = new VersionEvidenceCache(
            versionResolve,
            () => now,
            gate,
        );

        const classification = new UpdateClassificationCache(
            classificationResolve,
            () => now,
            gate,
        );

        const container = fixture();

        const first = version.request(container);

        expect(first).toBeDefined();

        expect(classification.request(container)).toBeUndefined();

        now = 60000;

        expect(classification.request(container)).toBeUndefined();

        expect(classificationResolve).not.toHaveBeenCalled();

        complete({});
        await first;

        await classification.request(container);

        expect(classificationResolve).toHaveBeenCalledTimes(1);

        expect(classification.read(container)).toEqual(known);
    });

    test('releases permit after a failed resolver', async () => {
        const gate = new EvidenceJobGate();

        let now = 0;

        const classification = new UpdateClassificationCache(
            async () => {
                throw new Error('Offline');
            },
            () => now,
            gate,
        );

        await classification.request(fixture());

        now = 60000;

        expect(gate.canStart(now)).toBe(true);
    });
});

describe('Alternating evidence scheduling', () => {
    test('observes both providers and alternates priority', () => {
        const calls: string[] = [];

        let started = false;

        const schedule = (name: string) => () => {
            calls.push(name);

            if (started) return false;

            started = true;
            return true;
        };

        const scheduler = new EvidenceScheduler(
            schedule('version'),
            schedule('classification'),
        );

        scheduler.observe(fixture());

        started = false;

        scheduler.observe(fixture());

        started = false;

        scheduler.observe(fixture());

        expect(calls).toEqual([
            'version',
            'classification',
            'classification',
            'version',
            'version',
            'classification',
        ]);
    });

    test('does not schedule absent reports', () => {
        const version = jest.fn(() => false);
        const classification = jest.fn(() => false);

        const scheduler = new EvidenceScheduler(version, classification);

        scheduler.observe(undefined);

        expect(version).not.toHaveBeenCalled();
        expect(classification).not.toHaveBeenCalled();
    });

    test('does not starve a provider when the other has no work', () => {
        const version = jest.fn(() => false);
        const classification = jest.fn(() => true);

        const scheduler = new EvidenceScheduler(version, classification);

        scheduler.observe(fixture());
        scheduler.observe(fixture());

        expect(version).toHaveBeenCalledTimes(2);
        expect(classification).toHaveBeenCalledTimes(2);
    });

    test('classification is disabled by default', () => {
        expect(classificationEnabled()).toBe(false);

        expect(scheduleUpdateClassification(fixture())).toBe(false);

        expect(readUpdateClassification(fixture())).toBeUndefined();
    });
});
