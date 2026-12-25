import crypto from 'node:crypto';

const CRYPT64_ALPHABET =
    './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function toCrypt64(value: number, count: number): string {
    let result = '';
    let v = value;
    for (let i = 0; i < count; i += 1) {
        result += CRYPT64_ALPHABET[v & 0x3f];
        v >>>= 6;
    }
    return result;
}

function timingSafeCompareStrings(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Compute Apache MD5-crypt (`$apr1$`) or standard MD5-crypt (`$1$`) hash.
 */
function computeMd5Crypt(
    password: string,
    salt: string,
    magic: '$apr1$' | '$1$',
): string {
    const passwordBuf = Buffer.from(password, 'utf8');
    const saltStr = salt.slice(0, 8);
    const saltBuf = Buffer.from(saltStr, 'utf8');
    const magicBuf = Buffer.from(magic, 'utf8');

    const ctx = crypto
        .createHash('md5')
        .update(passwordBuf)
        .update(magicBuf)
        .update(saltBuf);

    let finalDigest = crypto
        .createHash('md5')
        .update(passwordBuf)
        .update(saltBuf)
        .update(passwordBuf)
        .digest();

    for (let pl = passwordBuf.length; pl > 0; pl -= 16) {
        ctx.update(finalDigest.subarray(0, pl > 16 ? 16 : pl));
    }

    const zeroByte = Buffer.from([0]);
    const firstPasswordByte =
        passwordBuf.length > 0 ? passwordBuf.subarray(0, 1) : zeroByte;

    for (let i = passwordBuf.length; i !== 0; i >>>= 1) {
        ctx.update(i & 1 ? zeroByte : firstPasswordByte);
    }

    finalDigest = ctx.digest();

    for (let i = 0; i < 1000; i += 1) {
        const round = crypto.createHash('md5');
        if (i & 1) {
            round.update(passwordBuf);
        } else {
            round.update(finalDigest);
        }
        if (i % 3 !== 0) {
            round.update(saltBuf);
        }
        if (i % 7 !== 0) {
            round.update(passwordBuf);
        }
        if (i & 1) {
            round.update(finalDigest);
        } else {
            round.update(passwordBuf);
        }
        finalDigest = round.digest();
    }

    const encoded =
        toCrypt64(
            (finalDigest[0] << 16) | (finalDigest[6] << 8) | finalDigest[12],
            4,
        ) +
        toCrypt64(
            (finalDigest[1] << 16) | (finalDigest[7] << 8) | finalDigest[13],
            4,
        ) +
        toCrypt64(
            (finalDigest[2] << 16) | (finalDigest[8] << 8) | finalDigest[14],
            4,
        ) +
        toCrypt64(
            (finalDigest[3] << 16) | (finalDigest[9] << 8) | finalDigest[15],
            4,
        ) +
        toCrypt64(
            (finalDigest[4] << 16) | (finalDigest[10] << 8) | finalDigest[5],
            4,
        ) +
        toCrypt64(finalDigest[11], 2);

    return `${magic}${saltStr}$${encoded}`;
}

/**
 * Verify a plaintext password against a legacy htpasswd hash:
 * - `{SHA}` (unsalted SHA-1, base64)
 * - `{SSHA}` (salted SHA-1, base64(digest + salt))
 * - `$apr1$` (Apache MD5-crypt) and `$1$` (standard MD5-crypt)
 */
export function verifyHtpasswd(password: string, hash: string): boolean {
    if (!password || !hash) {
        return false;
    }

    const normalizedHash = hash.trim();
    if (!normalizedHash) {
        return false;
    }

    if (normalizedHash.startsWith('{SHA}')) {
        const expected = normalizedHash.slice(5);
        if (!expected) {
            return false;
        }
        const actual = crypto
            .createHash('sha1')
            .update(password, 'utf8')
            .digest('base64');
        return timingSafeCompareStrings(actual, expected);
    }

    if (normalizedHash.startsWith('{SSHA}')) {
        const payload = normalizedHash.slice(6);
        if (!payload) {
            return false;
        }
        const decoded = Buffer.from(payload, 'base64');
        if (decoded.length <= 20) {
            return false;
        }
        const expectedDigest = decoded.subarray(0, 20);
        const salt = decoded.subarray(20);
        const actualDigest = crypto
            .createHash('sha1')
            .update(Buffer.from(password, 'utf8'))
            .update(salt)
            .digest();
        return crypto.timingSafeEqual(actualDigest, expectedDigest);
    }

    if (
        normalizedHash.startsWith('$apr1$') ||
        normalizedHash.startsWith('$1$')
    ) {
        const magic: '$apr1$' | '$1$' = normalizedHash.startsWith('$apr1$')
            ? '$apr1$'
            : '$1$';
        const rest = normalizedHash.slice(magic.length);
        const sepIndex = rest.indexOf('$');
        if (sepIndex <= 0) {
            return false;
        }
        const salt = rest.slice(0, sepIndex);
        const computed = computeMd5Crypt(password, salt, magic);
        return timingSafeCompareStrings(computed, normalizedHash);
    }

    return false;
}
