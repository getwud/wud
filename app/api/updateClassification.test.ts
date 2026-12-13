import type { Container } from '../model/container';
import type { EnrichedClassification } from '../registries/updateClassificationEnrichment';
import {
    classificationEnabled,
    readUpdateClassification,
} from '../watchers/classificationRuntime';
import { withVersionEvidence } from '../watchers/versionEvidence';
import {
    withContainerEvidence,
    withUpdateClassification,
} from './updateClassification';

jest.mock('../watchers/classificationRuntime', () => ({
    classificationEnabled: jest.fn(),
    readUpdateClassification: jest.fn(),
}));

jest.mock('../watchers/versionEvidence', () => ({
    withVersionEvidence: jest.fn((container) => container),
}));

const sha = (value: string) => `sha256:${value.repeat(64)}`;

function fixture(): Container {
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
            tag: { value: 'latest', semver: false },
            digest: {
                watch: true,
                value: sha('1'),
            },
        },
        result: {
            tag: 'latest',
            digest: sha('2'),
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
    classification: 'dependency_update',
    meaningful: true,
    reason: 'Verified package change',
    applicationChanged: false,
    changes: [
        {
            package: 'openssl',
            type: 'apk',
            before: '3.5.9-r1',
            after: '3.5.10-r0',
        },
    ],
};

const enabled = jest.mocked(classificationEnabled);
const read = jest.mocked(readUpdateClassification);
const version = jest.mocked(withVersionEvidence);

beforeEach(() => {
    jest.clearAllMocks();

    enabled.mockReturnValue(true);
    read.mockReturnValue(undefined);

    version.mockImplementation((container) => container);
});

describe('Public classification API evidence', () => {
    test('disabled mode preserves the original object', () => {
        enabled.mockReturnValue(false);

        const container = fixture();

        expect(withUpdateClassification(container)).toBe(container);

        expect(read).not.toHaveBeenCalled();
    });

    test('does not expose classification without a pending update', () => {
        const container = fixture();

        container.updateAvailable = false;

        expect(withUpdateClassification(container)).toBe(container);

        expect(read).not.toHaveBeenCalled();
    });

    test('does not classify tag-based updates', () => {
        const container = fixture();

        container.updateKind!.kind = 'tag';

        expect(withUpdateClassification(container)).toBe(container);
    });

    test('does not expose stale candidate classification', () => {
        const container = fixture();

        container.result!.digest = sha('3');

        expect(withUpdateClassification(container)).toBe(container);

        expect(read).not.toHaveBeenCalled();
    });

    test('distinguishes unavailable evidence from assessed evidence', () => {
        const container = fixture();

        expect(
            withUpdateClassification(container).updateClassification,
        ).toEqual({
            status: 'awaiting_evidence',
            installedReference: sha('1'),
            availableReference: sha('2'),
            meaningful: null,
        });
    });

    test('exposes verified package changes', () => {
        read.mockReturnValue(known);

        const result = withUpdateClassification(fixture()).updateClassification;

        expect(result).toMatchObject({
            status: 'assessed',
            classification: 'dependency_update',
            meaningful: true,
            changes: known.changes,
        });
    });

    test('preserves inconclusive classification', () => {
        read.mockReturnValue({
            classification: 'unverified',
            meaningful: null,
            reason: 'Insufficient evidence',
            applicationChanged: null,
            changes: [],
        });

        expect(
            withUpdateClassification(fixture()).updateClassification,
        ).toMatchObject({
            status: 'assessed',
            classification: 'unverified',
            meaningful: null,
        });
    });

    test('preserves an identical image without hiding its raw update', () => {
        read.mockReturnValue({
            classification: 'identical_platform_image',
            meaningful: false,
            reason: 'Identical image',
            applicationChanged: false,
            changes: [],
        });

        const result = withUpdateClassification(fixture());

        expect(result.updateAvailable).toBe(true);

        expect(result.updateClassification).toMatchObject({
            meaningful: false,
            classification: 'identical_platform_image',
        });
    });

    test('does not mutate the stored container', () => {
        read.mockReturnValue(known);

        const container = fixture();
        const original = structuredClone(container);

        withUpdateClassification(container);

        expect(container).toEqual(original);

        expect(container).not.toHaveProperty('updateClassification');
    });

    test('omits private evidence and internal registry identities', () => {
        const identity = {
            registry: 'https://registry-1.docker.io/v2',
            repository: 'henrygd/beszel',
            os: 'linux',
            architecture: 'amd64',
            manifest: sha('1'),
            config: sha('a'),
        };

        read.mockReturnValue({
            ...known,
            baseEvidence: {
                installed: identity,
                available: {
                    ...identity,
                    manifest: sha('2'),
                },
                repository: 'docker.io/example/base',
                installedManifest: sha('3'),
                availableManifest: sha('4'),
                installedInheritedLayers: 2,
                availableInheritedLayers: 3,
                changed: true,
            },
            securityEvidence: {
                installed: identity,
                available: identity,
                status: 'incomplete',
                count: 0,
                assessed: 0,
                incomplete: 1,
                fixes: [],
            },
        });

        const result = withUpdateClassification(fixture()).updateClassification;

        expect(result?.baseEvidence).toEqual({
            repository: 'docker.io/example/base',
            installedManifest: sha('3'),
            availableManifest: sha('4'),
            installedInheritedLayers: 2,
            availableInheritedLayers: 3,
            changed: true,
        });

        expect(result?.securityEvidence).toEqual({
            status: 'incomplete',
            count: 0,
            assessed: 0,
            incomplete: 1,
            fixes: [],
        });

        expect(JSON.stringify(result)).not.toContain('"registry"');

        expect(JSON.stringify(result)).not.toContain('"config"');
    });

    test('keeps PR1 version evidence alongside classification', () => {
        read.mockReturnValue(known);

        const container = fixture();

        version.mockReturnValue({
            ...container,
            versionEvidence: {
                channel: 'latest',
            },
        });

        const result = withContainerEvidence(container);

        expect(result.versionEvidence).toEqual({ channel: 'latest' });

        expect(result.updateClassification).toMatchObject({
            classification: 'dependency_update',
        });
    });

    test('both disabled features preserve the original response', () => {
        enabled.mockReturnValue(false);

        const container = fixture();

        expect(withContainerEvidence(container)).toBe(container);
    });
});
