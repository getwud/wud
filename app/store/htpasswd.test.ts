import crypto from 'node:crypto';
import { verifyHtpasswd } from './htpasswd';

describe('htpasswd verifier', () => {
    test('verifies {SHA} hashes', () => {
        const digest = crypto
            .createHash('sha1')
            .update('mySecretPassword', 'utf8')
            .digest('base64');
        const hash = `{SHA}${digest}`;

        expect(verifyHtpasswd('mySecretPassword', hash)).toBe(true);
        expect(verifyHtpasswd('wrongPassword', hash)).toBe(false);
        expect(verifyHtpasswd('mySecretPassword', '{SHA}')).toBe(false);
    });

    test('verifies {SSHA} hashes', () => {
        const salt = Buffer.from('s3cr3tSalt', 'utf8');
        const digest = crypto
            .createHash('sha1')
            .update(Buffer.from('mySecretPassword', 'utf8'))
            .update(salt)
            .digest();
        const hash = `{SSHA}${Buffer.concat([digest, salt]).toString('base64')}`;

        expect(verifyHtpasswd('mySecretPassword', hash)).toBe(true);
        expect(verifyHtpasswd('wrongPassword', hash)).toBe(false);
        expect(verifyHtpasswd('mySecretPassword', '{SSHA}')).toBe(false);
        expect(
            verifyHtpasswd(
                'mySecretPassword',
                `{SSHA}${Buffer.from('too-short').toString('base64')}`,
            ),
        ).toBe(false);
    });

    test('verifies $apr1$ Apache MD5-crypt hashes against openssl vectors', () => {
        expect(
            verifyHtpasswd(
                'mySecretPassword',
                '$apr1$abcd1234$Xe7QXkdY99MyN4hV8akj7/',
            ),
        ).toBe(true);
        expect(
            verifyHtpasswd(
                'wrongPassword',
                '$apr1$abcd1234$Xe7QXkdY99MyN4hV8akj7/',
            ),
        ).toBe(false);

        expect(
            verifyHtpasswd('hello', '$apr1$X9yZ$bfyeco./kjBQlYr9W37Wg1'),
        ).toBe(true);
        expect(
            verifyHtpasswd('world', '$apr1$X9yZ$bfyeco./kjBQlYr9W37Wg1'),
        ).toBe(false);
    });

    test('verifies $1$ MD5-crypt hashes against openssl vectors', () => {
        expect(
            verifyHtpasswd('testpass', '$1$12345678$duTc/02K9TK/XCYFyofbZ/'),
        ).toBe(true);
        expect(
            verifyHtpasswd('wrongpass', '$1$12345678$duTc/02K9TK/XCYFyofbZ/'),
        ).toBe(false);
    });

    test('trims surrounding whitespace on hashes before verifying', () => {
        const shaDigest = crypto
            .createHash('sha1')
            .update('mySecretPassword', 'utf8')
            .digest('base64');
        expect(
            verifyHtpasswd('mySecretPassword', `  {SHA}${shaDigest}\n`),
        ).toBe(true);
        expect(
            verifyHtpasswd(
                'mySecretPassword',
                '  $apr1$abcd1234$Xe7QXkdY99MyN4hV8akj7/  ',
            ),
        ).toBe(true);
        expect(verifyHtpasswd('mySecretPassword', '   ')).toBe(false);
    });

    test('rejects empty, malformed, or unsupported hashes', () => {
        expect(
            verifyHtpasswd('', '$apr1$abcd1234$Xe7QXkdY99MyN4hV8akj7/'),
        ).toBe(false);
        expect(verifyHtpasswd('pass', '')).toBe(false);
        expect(verifyHtpasswd('pass', '$apr1$nosaltsep')).toBe(false);
        expect(verifyHtpasswd('pass', '$apr1$$emptySalt')).toBe(false);
        expect(verifyHtpasswd('pass', 'plaintext')).toBe(false);
        expect(verifyHtpasswd('pass', '$2b$10$notHandledHere')).toBe(false);
    });
});
