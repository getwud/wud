import {
    getUpstreamImageRef,
    getValidUpstreamImageRef,
    isUpstreamOciOptIn,
    parseUpstreamImageRef,
    OCI_BASE_IMAGE_LABEL,
} from './upstream';

const OPT_IN = { 'wud.image.upstream.oci': 'true' };

describe('getUpstreamImageRef', () => {
    test('returns undefined without labels', () => {
        expect(getUpstreamImageRef(undefined)).toBeUndefined();
        expect(getUpstreamImageRef({})).toBeUndefined();
    });

    test('reads the wud label', () => {
        expect(getUpstreamImageRef({ 'wud.image.name': ' caddy ' })).toEqual({
            ref: 'caddy',
            source: 'label',
        });
    });

    test('reads the orchestrator-prefixed label', () => {
        expect(
            getUpstreamImageRef({ 'getwud.app/image.name': 'ghcr.io/foo/bar' }),
        ).toEqual({ ref: 'ghcr.io/foo/bar', source: 'label' });
    });

    test('ignores the OCI base image annotation without opt-in (#1611)', () => {
        expect(
            getUpstreamImageRef({
                [OCI_BASE_IMAGE_LABEL]: 'alpine:3.23',
            }),
        ).toBeUndefined();
        expect(
            getUpstreamImageRef({}, { [OCI_BASE_IMAGE_LABEL]: 'alpine:3.23' }),
        ).toBeUndefined();
        expect(
            getUpstreamImageRef({
                'wud.image.upstream.oci': 'false',
                [OCI_BASE_IMAGE_LABEL]: 'alpine:3.23',
            }),
        ).toBeUndefined();
    });

    test('falls back to the OCI base image annotation when opted in', () => {
        expect(
            getUpstreamImageRef({
                ...OPT_IN,
                [OCI_BASE_IMAGE_LABEL]: 'docker.io/library/caddy:2.9.1-alpine',
            }),
        ).toEqual({
            ref: 'docker.io/library/caddy:2.9.1-alpine',
            source: 'oci',
        });
    });

    test('prefers the wud label over the OCI annotation', () => {
        expect(
            getUpstreamImageRef({
                [OCI_BASE_IMAGE_LABEL]: 'docker.io/library/caddy:2.9.1-alpine',
                'wud.image.name': 'caddy',
            }),
        ).toEqual({ ref: 'caddy', source: 'label' });
    });

    test('ignores empty or non-string values', () => {
        expect(
            getUpstreamImageRef({
                'wud.image.name': '  ',
                [OCI_BASE_IMAGE_LABEL]: 42 as unknown as string,
            }),
        ).toBeUndefined();
    });
});

describe('parseUpstreamImageRef', () => {
    test('parses a bare image name', () => {
        expect(parseUpstreamImageRef('caddy')).toEqual({
            domain: '',
            path: 'caddy',
            tag: undefined,
        });
    });

    test('parses name and tag', () => {
        expect(parseUpstreamImageRef('caddy:2.9.1-alpine')).toEqual({
            domain: '',
            path: 'caddy',
            tag: '2.9.1-alpine',
        });
    });

    test('parses a fully qualified reference', () => {
        expect(
            parseUpstreamImageRef('docker.io/library/caddy:2.9.1-alpine'),
        ).toEqual({
            domain: 'docker.io',
            path: 'library/caddy',
            tag: '2.9.1-alpine',
        });
    });

    test('parses a registry with port', () => {
        expect(parseUpstreamImageRef('localhost:5000/x/y:1')).toEqual({
            domain: 'localhost:5000',
            path: 'x/y',
            tag: '1',
        });
    });

    test('drops a pinned digest', () => {
        expect(
            parseUpstreamImageRef('ghcr.io/foo/bar:1.2@sha256:abcdef'),
        ).toEqual({ domain: 'ghcr.io', path: 'foo/bar', tag: '1.2' });
        expect(parseUpstreamImageRef('ghcr.io/foo/bar@sha256:abcdef')).toEqual({
            domain: 'ghcr.io',
            path: 'foo/bar',
            tag: undefined,
        });
    });

    test('returns undefined for unparsable input', () => {
        expect(parseUpstreamImageRef('')).toBeUndefined();
        expect(parseUpstreamImageRef('   ')).toBeUndefined();
        expect(parseUpstreamImageRef('@sha256:abc')).toBeUndefined();
        expect(
            parseUpstreamImageRef(undefined as unknown as string),
        ).toBeUndefined();
    });
});

describe('getUpstreamImageRef with image config labels', () => {
    test('falls back to the OCI annotation of the image config', () => {
        expect(
            getUpstreamImageRef(OPT_IN, {
                [OCI_BASE_IMAGE_LABEL]: 'caddy:2.9.1',
            }),
        ).toEqual({ ref: 'caddy:2.9.1', source: 'oci' });
    });

    test('never reads the opt-in from the image config', () => {
        expect(
            getUpstreamImageRef(undefined, {
                ...OPT_IN,
                [OCI_BASE_IMAGE_LABEL]: 'caddy:2.9.1',
            }),
        ).toBeUndefined();
    });

    test('container labels win over the image config annotation', () => {
        expect(
            getUpstreamImageRef(
                { ...OPT_IN, [OCI_BASE_IMAGE_LABEL]: 'caddy:2.9.1' },
                { [OCI_BASE_IMAGE_LABEL]: 'caddy:2.8.0' },
            ),
        ).toEqual({ ref: 'caddy:2.9.1', source: 'oci' });
        expect(
            getUpstreamImageRef(
                { 'wud.image.name': 'caddy' },
                { [OCI_BASE_IMAGE_LABEL]: 'caddy:2.8.0' },
            ),
        ).toEqual({ ref: 'caddy', source: 'label' });
    });

    test('never reads the wud label from the image config', () => {
        expect(
            getUpstreamImageRef({}, { 'wud.image.name': 'caddy' }),
        ).toBeUndefined();
    });
});

describe('isUpstreamOciOptIn', () => {
    test('is false by default', () => {
        expect(isUpstreamOciOptIn(undefined)).toBe(false);
        expect(isUpstreamOciOptIn({})).toBe(false);
        expect(isUpstreamOciOptIn({ 'wud.image.upstream.oci': 'no' })).toBe(
            false,
        );
    });

    test('reads the wud and orchestrator-prefixed labels', () => {
        expect(isUpstreamOciOptIn({ 'wud.image.upstream.oci': ' TRUE ' })).toBe(
            true,
        );
        expect(
            isUpstreamOciOptIn({ 'getwud.app/image.upstream.oci': 'true' }),
        ).toBe(true);
    });
});

describe('getValidUpstreamImageRef', () => {
    test('returns the reference when it is parsable', () => {
        expect(getValidUpstreamImageRef({ 'wud.image.name': 'caddy' })).toEqual(
            { ref: 'caddy', source: 'label' },
        );
    });

    test('ignores an unparsable reference', () => {
        expect(
            getValidUpstreamImageRef({ 'wud.image.name': '@sha256:abc' }),
        ).toBeUndefined();
    });

    test('returns undefined without declaration', () => {
        expect(getValidUpstreamImageRef({})).toBeUndefined();
        expect(getValidUpstreamImageRef(undefined)).toBeUndefined();
    });
});
