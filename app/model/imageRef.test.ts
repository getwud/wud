import parseImageRef from './imageRef';

describe('parseImageRef', () => {
    test('parses bare image name with implicit Docker Hub domain', () => {
        expect(parseImageRef('nginx')).toEqual({
            path: 'nginx',
        });
    });

    test('parses bare image name with tag', () => {
        expect(parseImageRef('nginx:1.27-alpine')).toEqual({
            path: 'nginx',
            tag: '1.27-alpine',
        });
    });

    test('parses namespace/repository without explicit domain', () => {
        expect(parseImageRef('library/nginx:latest')).toEqual({
            path: 'library/nginx',
            tag: 'latest',
        });
        expect(parseImageRef('getwud/wud:9.0.0')).toEqual({
            path: 'getwud/wud',
            tag: '9.0.0',
        });
    });

    test('parses multi-segment repository paths', () => {
        expect(
            parseImageRef('ghcr.io/org/team/sub/service:2.1.0-rc.1'),
        ).toEqual({
            domain: 'ghcr.io',
            path: 'org/team/sub/service',
            tag: '2.1.0-rc.1',
        });
        expect(
            parseImageRef(
                '229211676173.dkr.ecr.eu-west-1.amazonaws.com/sub/sub/test:1.0.0',
            ),
        ).toEqual({
            domain: '229211676173.dkr.ecr.eu-west-1.amazonaws.com',
            path: 'sub/sub/test',
            tag: '1.0.0',
        });
    });

    test('parses registry domains with custom ports', () => {
        expect(parseImageRef('localhost:5000/repo:tag')).toEqual({
            domain: 'localhost:5000',
            path: 'repo',
            tag: 'tag',
        });
        expect(parseImageRef('localhost:5000/my-org/my-app')).toEqual({
            domain: 'localhost:5000',
            path: 'my-org/my-app',
        });
        expect(parseImageRef('registry.example.com:8443/app/web:v1')).toEqual({
            domain: 'registry.example.com:8443',
            path: 'app/web',
            tag: 'v1',
        });
        expect(parseImageRef('localhost/repo:1.0')).toEqual({
            domain: 'localhost',
            path: 'repo',
            tag: '1.0',
        });
        expect(parseImageRef('myhost:5000/repo:1.0')).toEqual({
            domain: 'myhost:5000',
            path: 'repo',
            tag: '1.0',
        });
    });

    test('parses IPv6 registry domains with and without ports', () => {
        expect(parseImageRef('[::1]:5000/repo:tag')).toEqual({
            domain: '[::1]:5000',
            path: 'repo',
            tag: 'tag',
        });
        expect(parseImageRef('[2001:db8::1]:5000/org/app:1.2.3')).toEqual({
            domain: '[2001:db8::1]:5000',
            path: 'org/app',
            tag: '1.2.3',
        });
        expect(parseImageRef('[::1]/repo')).toEqual({
            domain: '[::1]',
            path: 'repo',
        });
    });

    test('parses references with @sha256 digests', () => {
        const digest =
            'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        expect(parseImageRef(`nginx@${digest}`)).toEqual({
            path: 'nginx',
            digest,
        });
        expect(parseImageRef(`nginx:1.27@${digest}`)).toEqual({
            path: 'nginx',
            tag: '1.27',
            digest,
        });
        expect(parseImageRef(`localhost:5000/org/app:v2@${digest}`)).toEqual({
            domain: 'localhost:5000',
            path: 'org/app',
            tag: 'v2',
            digest,
        });
    });

    test('returns undefined for invalid or empty inputs', () => {
        expect(parseImageRef('')).toBeUndefined();
        expect(parseImageRef('   ')).toBeUndefined();
        expect(parseImageRef(undefined as unknown as string)).toBeUndefined();
        expect(parseImageRef(null as unknown as string)).toBeUndefined();
        expect(parseImageRef('@sha256:abcdef')).toBeUndefined();
        expect(parseImageRef('nginx@invalid')).toBeUndefined();
        expect(parseImageRef('nginx:')).toBeUndefined();
        expect(parseImageRef('nginx:1.0:extra')).toBeUndefined();
        expect(parseImageRef('localhost:5000/')).toBeUndefined();
        expect(parseImageRef('/nginx')).toBeUndefined();
        expect(parseImageRef('nginx/')).toBeUndefined();
        expect(parseImageRef('a//b')).toBeUndefined();
        expect(parseImageRef('nginx 1.0')).toBeUndefined();
        expect(parseImageRef('[::1/repo:tag')).toBeUndefined();
        expect(parseImageRef('localhost:abc/repo:tag')).toBeUndefined();
    });
});
