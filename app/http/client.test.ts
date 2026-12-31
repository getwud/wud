import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { AddressInfo } from 'node:net';
import util from 'node:util';
import { Agent, ProxyAgent, Socks5ProxyAgent } from 'undici';
import {
    HttpError,
    buildRequestUrl,
    clearDispatcherCache,
    getDispatcher,
    httpDelete,
    httpGet,
    httpHead,
    httpPatch,
    httpPost,
    httpPut,
    httpRequest,
    isHttpError,
    maskProxy,
    resolveProxyUrl,
    sanitizeUrl,
} from './client';
import { buildDispatcherCacheKey, formatProxyConfig } from './dispatcher';

/**
 * Minimal ASN.1 DER helpers to generate an ephemeral self-signed ECDSA P-256
 * X.509 v3 certificate for 127.0.0.1 / localhost in tests without external tools
 * or committed private key fixtures.
 */
function derLength(length: number): Buffer {
    if (length < 0x80) {
        return Buffer.from([length]);
    }
    const bytes: number[] = [];
    let remaining = length;
    while (remaining > 0) {
        bytes.unshift(remaining & 0xff);
        remaining >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
    return Buffer.concat([
        Buffer.from([tag]),
        derLength(content.length),
        content,
    ]);
}

function derSequence(items: Buffer[]): Buffer {
    return derTag(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
    return derTag(0x31, Buffer.concat(items));
}

function derInteger(buf: Buffer): Buffer {
    const needsPad = buf[0] >= 0x80;
    return derTag(
        0x02,
        needsPad ? Buffer.concat([Buffer.from([0x00]), buf]) : buf,
    );
}

function derOid(oid: string): Buffer {
    const parts = oid.split('.').map(Number);
    const out: number[] = [parts[0] * 40 + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let val = parts[i];
        const encoded: number[] = [val & 0x7f];
        val >>= 7;
        while (val > 0) {
            encoded.unshift((val & 0x7f) | 0x80);
            val >>= 7;
        }
        out.push(...encoded);
    }
    return derTag(0x06, Buffer.from(out));
}

function derUtcTime(date: Date): Buffer {
    const pad = (n: number) => String(n).padStart(2, '0');
    const str =
        pad(date.getUTCFullYear() % 100) +
        pad(date.getUTCMonth() + 1) +
        pad(date.getUTCDate()) +
        pad(date.getUTCHours()) +
        pad(date.getUTCMinutes()) +
        pad(date.getUTCSeconds()) +
        'Z';
    return derTag(0x17, Buffer.from(str, 'ascii'));
}

function generateSelfSignedCert(): { cert: string; key: string } {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
    });

    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
    const ecdsaWithSha256 = derSequence([derOid('1.2.840.10045.4.3.2')]);
    const cn = derSequence([
        derSet([
            derSequence([
                derOid('2.5.4.3'),
                derTag(0x13, Buffer.from('localhost', 'ascii')),
            ]),
        ]),
    ]);

    const now = new Date();
    const notBefore = new Date(now.getTime() - 60_000);
    const notAfter = new Date(now.getTime() + 86_400_000);

    // SubjectAlternativeName: DNS:localhost, IP:127.0.0.1
    const sanValue = derSequence([
        derTag(0x82, Buffer.from('localhost', 'ascii')),
        derTag(0x87, Buffer.from([127, 0, 0, 1])),
    ]);
    const sanExt = derSequence([derOid('2.5.29.17'), derTag(0x04, sanValue)]);
    const extensions = derTag(0xa3, derSequence([sanExt]));

    const tbsCertificate = derSequence([
        derTag(0xa0, derInteger(Buffer.from([0x02]))), // v3
        derInteger(crypto.randomBytes(8)),
        ecdsaWithSha256,
        cn,
        derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]),
        cn,
        spkiDer,
        extensions,
    ]);

    const signature = crypto.sign('sha256', tbsCertificate, privateKey);
    const certDer = derSequence([
        tbsCertificate,
        ecdsaWithSha256,
        derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature])),
    ]);

    const certBase64 = certDer
        .toString('base64')
        .match(/.{1,64}/g)
        ?.join('\n');
    const cert = `-----BEGIN CERTIFICATE-----\n${certBase64}\n-----END CERTIFICATE-----\n`;
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    return { cert, key };
}

function readIncomingBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

describe('HTTP Client (undici)', () => {
    const originalEnv = { ...process.env };
    let httpServer: http.Server;
    let baseUrl: string;

    beforeAll(async () => {
        httpServer = http.createServer(async (req, res) => {
            const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
            const pathname = parsed.pathname;

            if (pathname === '/json') {
                const body = await readIncomingBody(req);
                res.statusCode = 200;
                res.setHeader('content-type', 'application/json');
                res.setHeader('x-custom', 'wud');
                res.end(
                    JSON.stringify({
                        method: req.method,
                        path: pathname,
                        query: Object.fromEntries(
                            parsed.searchParams.entries(),
                        ),
                        contentType: req.headers['content-type'] ?? null,
                        authorization: req.headers.authorization ?? null,
                        body: body.toString('utf8'),
                    }),
                );
                return;
            }

            if (pathname === '/text') {
                res.statusCode = 200;
                res.setHeader('content-type', 'text/plain');
                res.end('hello plain text');
                return;
            }

            if (pathname === '/binary') {
                const payload = Buffer.from([
                    0xde, 0xad, 0xbe, 0xef, 0x01, 0x02,
                ]);
                res.statusCode = 200;
                res.setHeader('content-type', 'application/octet-stream');
                res.end(payload);
                return;
            }

            if (pathname === '/empty-204') {
                res.statusCode = 204;
                res.end();
                return;
            }

            if (pathname === '/empty-200') {
                res.statusCode = 200;
                res.setHeader('content-type', 'application/json');
                res.end('   ');
                return;
            }

            if (pathname === '/head') {
                res.statusCode = 200;
                res.setHeader('docker-content-digest', 'sha256:abcdef');
                res.end();
                return;
            }

            if (pathname === '/error/401') {
                res.statusCode = 401;
                res.setHeader('content-type', 'application/json');
                res.setHeader('www-authenticate', 'Bearer realm="auth"');
                res.end(JSON.stringify({ error: 'unauthorized' }));
                return;
            }

            if (pathname === '/error/404') {
                res.statusCode = 404;
                res.setHeader('content-type', 'text/plain');
                res.end('Resource not found');
                return;
            }

            if (pathname === '/error/500-empty') {
                res.statusCode = 500;
                res.end();
                return;
            }

            if (pathname === '/error/500-whitespace') {
                res.statusCode = 500;
                res.end('   ');
                return;
            }

            if (pathname === '/slow') {
                const timer = setTimeout(() => {
                    res.statusCode = 200;
                    res.end(JSON.stringify({ ok: true }));
                }, 400);
                req.on('close', () => clearTimeout(timer));
                return;
            }

            if (pathname === '/large-known') {
                const buf = Buffer.alloc(1024, 'a');
                res.statusCode = 200;
                res.setHeader('content-length', String(buf.length));
                res.end(buf);
                return;
            }

            if (pathname === '/large-chunked') {
                res.statusCode = 200;
                res.setHeader('content-type', 'text/plain');
                res.write('a'.repeat(300));
                res.write('b'.repeat(300));
                res.end('c'.repeat(300));
                return;
            }

            if (pathname === '/redirect') {
                res.statusCode = 302;
                res.setHeader('location', '/text');
                res.end();
                return;
            }

            res.statusCode = 404;
            res.end('unknown route');
        });

        await new Promise<void>((resolve) => {
            httpServer.listen(0, '127.0.0.1', () => resolve());
        });
        const addr = httpServer.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    beforeEach(async () => {
        await clearDispatcherCache();
        delete process.env.HTTP_PROXY;
        delete process.env.HTTPS_PROXY;
        delete process.env.http_proxy;
        delete process.env.https_proxy;
        delete process.env.NO_PROXY;
        delete process.env.no_proxy;
    });

    afterAll(async () => {
        process.env = originalEnv;
        await clearDispatcherCache();
        await new Promise<void>((resolve, reject) => {
            httpServer.close((err) => (err ? reject(err) : resolve()));
        });
    });

    describe('URL & utility helpers', () => {
        test('sanitizeUrl strips embedded credentials and preserves invalid strings', () => {
            expect(sanitizeUrl('https://user:secret@example.com/v2/')).toBe(
                'https://example.com/v2/',
            );
            expect(sanitizeUrl('https://example.com/v2/')).toBe(
                'https://example.com/v2/',
            );
            expect(sanitizeUrl('not-a-url')).toBe('not-a-url');
        });

        test('maskProxy masks password, preserves proxy without password, and handles invalid/empty values', () => {
            expect(maskProxy(undefined)).toBeUndefined();
            expect(maskProxy('')).toBeUndefined();
            expect(maskProxy('http://user:secret@proxy.local:8080')).toBe(
                'http://user:***@proxy.local:8080/',
            );
            expect(maskProxy('http://proxy.local:8080')).toBe(
                'http://proxy.local:8080/',
            );
            expect(maskProxy('not-a-valid-url')).toBe('***');
        });

        test('buildRequestUrl handles baseURL, relative paths, query strings and params', () => {
            expect(
                buildRequestUrl('/v2/tags', 'https://registry.example.com/', {
                    n: 100,
                    last: 'v1',
                    ignored: undefined,
                    active: true,
                }),
            ).toBe(
                'https://registry.example.com/v2/tags?n=100&last=v1&active=true',
            );

            expect(
                buildRequestUrl('?page=2', 'https://api.example.com/items/', {
                    limit: 10,
                }),
            ).toBe('https://api.example.com/items?page=2&limit=10');

            expect(buildRequestUrl('', 'https://api.example.com/items/')).toBe(
                'https://api.example.com/items',
            );

            expect(
                buildRequestUrl(
                    'https://other.example.com/a',
                    'https://api.example.com',
                ),
            ).toBe('https://other.example.com/a');
        });

        test('formatProxyConfig builds proxy URL with optional protocol and credentials', () => {
            expect(formatProxyConfig({ host: 'proxy.local', port: 8080 })).toBe(
                'http://proxy.local:8080/',
            );
            expect(
                formatProxyConfig({
                    protocol: 'socks5:',
                    host: 'proxy.local',
                    port: 1080,
                    username: 'alice',
                    password: 'p@ss',
                }),
            ).toBe('socks5://alice:p%40ss@proxy.local:1080');
        });
    });

    describe('HTTP methods, bodies, params, auth and response types', () => {
        test('GET JSON with baseURL and params', async () => {
            const res = await httpGet<{
                method: string;
                query: Record<string, string>;
            }>('/json', {
                baseURL: baseUrl,
                params: { a: '1', b: 2, flag: true, skip: undefined },
            });

            expect(res.status).toBe(200);
            expect(res.headers).toBeInstanceOf(Headers);
            expect(res.headers.get('x-custom')).toBe('wud');
            expect(res.data.method).toBe('GET');
            expect(res.data.query).toEqual({ a: '1', b: '2', flag: 'true' });
        });

        test('POST JSON object sets application/json Content-Type automatically', async () => {
            const res = await httpPost<{
                method: string;
                contentType: string;
                body: string;
            }>(`${baseUrl}/json`, { hello: 'world' });

            expect(res.status).toBe(200);
            expect(res.data.method).toBe('POST');
            expect(res.data.contentType).toBe('application/json');
            expect(JSON.parse(res.data.body)).toEqual({ hello: 'world' });
        });

        test('POST URLSearchParams sets application/x-www-form-urlencoded automatically', async () => {
            const form = new URLSearchParams({
                grant_type: 'client_credentials',
                scope: 'read',
            });
            const res = await httpPost<{
                contentType: string;
                body: string;
            }>(`${baseUrl}/json`, form);

            expect(res.data.contentType).toBe(
                'application/x-www-form-urlencoded',
            );
            expect(res.data.body).toBe(
                'grant_type=client_credentials&scope=read',
            );
        });

        test('POST string and Buffer preserve payload and custom Content-Type', async () => {
            const strRes = await httpPost<{
                contentType: string;
                body: string;
            }>(`${baseUrl}/json`, 'raw-text-body', {
                headers: { 'Content-Type': 'text/plain' },
            });
            expect(strRes.data.contentType).toBe('text/plain');
            expect(strRes.data.body).toBe('raw-text-body');

            const bufRes = await httpPost<{ body: string }>(
                `${baseUrl}/json`,
                Buffer.from('binary-body'),
            );
            expect(bufRes.data.body).toBe('binary-body');
        });

        test('PUT, PATCH, DELETE, HEAD short helpers work', async () => {
            const putRes = await httpPut<{ method: string; body: string }>(
                `${baseUrl}/json`,
                { updated: true },
            );
            expect(putRes.data.method).toBe('PUT');
            expect(JSON.parse(putRes.data.body)).toEqual({ updated: true });

            const patchRes = await httpPatch<{ method: string }>(
                `${baseUrl}/json`,
                { patched: 1 },
            );
            expect(patchRes.data.method).toBe('PATCH');

            const delRes = await httpDelete<{ method: string }>(
                `${baseUrl}/json`,
            );
            expect(delRes.data.method).toBe('DELETE');

            const headRes = await httpHead(`${baseUrl}/head`);
            expect(headRes.status).toBe(200);
            expect(headRes.headers.get('docker-content-digest')).toBe(
                'sha256:abcdef',
            );
            expect(headRes.data).toBeUndefined();
        });

        test('responseType text, buffer, 204 empty and 200 whitespace JSON', async () => {
            const textRes = await httpGet<string>(`${baseUrl}/text`, {
                responseType: 'text',
            });
            expect(textRes.data).toBe('hello plain text');

            const bufRes = await httpGet<Buffer>(`${baseUrl}/binary`, {
                responseType: 'buffer',
            });
            expect(Buffer.isBuffer(bufRes.data)).toBe(true);
            const expectedHash = crypto
                .createHash('sha256')
                .update(Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]))
                .digest('hex');
            const actualHash = crypto
                .createHash('sha256')
                .update(bufRes.data)
                .digest('hex');
            expect(actualHash).toBe(expectedHash);

            const empty204 = await httpGet(`${baseUrl}/empty-204`);
            expect(empty204.status).toBe(204);
            expect(empty204.data).toBeUndefined();

            const empty204Text = await httpGet<string>(`${baseUrl}/empty-204`, {
                responseType: 'text',
            });
            expect(empty204Text.data).toBe('');

            const empty200 = await httpGet(`${baseUrl}/empty-200`);
            expect(empty200.status).toBe(200);
            expect(empty200.data).toBeUndefined();
        });

        test('Basic auth encodes Authorization header without overwriting existing header', async () => {
            const res = await httpGet<{ authorization: string }>(
                `${baseUrl}/json`,
                {
                    auth: { username: 'alice', password: 'secret' },
                },
            );
            expect(res.data.authorization).toBe(
                `Basic ${Buffer.from('alice:secret').toString('base64')}`,
            );

            const explicitRes = await httpGet<{ authorization: string }>(
                `${baseUrl}/json`,
                {
                    auth: { username: 'alice', password: 'secret' },
                    headers: { Authorization: 'Bearer custom-token' },
                },
            );
            expect(explicitRes.data.authorization).toBe('Bearer custom-token');

            const parsedBase = new URL(baseUrl);
            const urlAuthRes = await httpGet<{ authorization: string }>(
                `http://urluser:url%40pass@${parsedBase.host}/json`,
            );
            expect(urlAuthRes.data.authorization).toBe(
                `Basic ${Buffer.from('urluser:url@pass').toString('base64')}`,
            );
            expect(urlAuthRes.url).not.toContain('urluser');
        });

        test('preserves custom Content-Type for JSON and URLSearchParams bodies', async () => {
            const jsonRes = await httpPost<{ contentType: string }>(
                `${baseUrl}/json`,
                { a: 1 },
                { headers: { 'Content-Type': 'application/vnd.api+json' } },
            );
            expect(jsonRes.data.contentType).toBe('application/vnd.api+json');

            const formRes = await httpPost<{ contentType: string }>(
                `${baseUrl}/json`,
                new URLSearchParams({ k: 'v' }),
                {
                    headers: {
                        'Content-Type':
                            'application/x-www-form-urlencoded; charset=utf-8',
                    },
                },
            );
            expect(formRes.data.contentType).toBe(
                'application/x-www-form-urlencoded; charset=utf-8',
            );
        });
    });

    describe('HttpError safety and status handling', () => {
        test('rejects with HttpError on 401 and never leaks Authorization header or credentials', async () => {
            const secretToken = 'super-secret-bearer-token-99999';
            const parsedBase = new URL(baseUrl);
            const urlWithCreds = `http://myuser:mysecretpass@${parsedBase.host}/error/401`;

            let caught: unknown;
            try {
                await httpRequest({
                    url: urlWithCreds,
                    headers: {
                        Authorization: `Bearer ${secretToken}`,
                        'X-Api-Key': 'another-secret-key',
                    },
                });
            } catch (err) {
                caught = err;
            }

            expect(isHttpError(caught)).toBe(true);
            expect(caught).toBeInstanceOf(HttpError);
            const httpErr = caught as HttpError;
            expect(httpErr.status).toBe(401);
            expect(httpErr.headers).toBeInstanceOf(Headers);
            expect(httpErr.headers.get('www-authenticate')).toBe(
                'Bearer realm="auth"',
            );
            expect(httpErr.data).toEqual({ error: 'unauthorized' });
            expect(httpErr.url).not.toContain('myuser');
            expect(httpErr.url).not.toContain('mysecretpass');

            const serialized = JSON.stringify(httpErr);
            const inspected = util.inspect(httpErr, { depth: 5 });
            for (const repr of [httpErr.message, serialized, inspected]) {
                expect(repr).not.toContain(secretToken);
                expect(repr).not.toContain('another-secret-key');
                expect(repr).not.toContain('mysecretpass');
                expect(repr).not.toContain('Authorization');
            }
        });

        test('rejects with HttpError on 404 plain text and 500 empty/whitespace bodies', async () => {
            await expect(httpGet(`${baseUrl}/error/404`)).rejects.toMatchObject(
                {
                    name: 'HttpError',
                    status: 404,
                    data: 'Resource not found',
                },
            );

            await expect(
                httpGet(`${baseUrl}/error/500-empty`),
            ).rejects.toMatchObject({
                name: 'HttpError',
                status: 500,
                data: undefined,
            });

            await expect(
                httpGet(`${baseUrl}/error/500-whitespace`),
            ).rejects.toMatchObject({
                name: 'HttpError',
                status: 500,
                data: undefined,
            });

            expect(isHttpError(new Error('generic'))).toBe(false);
            expect(isHttpError(null)).toBe(false);
        });
    });

    describe('timeout, maxBytes and redirect', () => {
        test('timeout aborts slow request cleanly', async () => {
            await expect(
                httpGet(`${baseUrl}/slow`, { timeout: 50 }),
            ).rejects.toThrow();
        });

        test('combines timeout and custom AbortSignal', async () => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(), 20);
            await expect(
                httpGet(`${baseUrl}/slow`, {
                    timeout: 5000,
                    signal: controller.signal,
                }),
            ).rejects.toThrow();
        });

        test('maxBytes rejects when Content-Length exceeds limit', async () => {
            await expect(
                httpGet(`${baseUrl}/large-known`, {
                    responseType: 'buffer',
                    maxBytes: 512,
                }),
            ).rejects.toThrow(
                'Response body exceeded maximum allowed size of 512 bytes',
            );
        });

        test('maxBytes rejects chunked response without Content-Length when stream exceeds limit', async () => {
            await expect(
                httpGet(`${baseUrl}/large-chunked`, {
                    responseType: 'text',
                    maxBytes: 500,
                }),
            ).rejects.toThrow(
                'Response body exceeded maximum allowed size of 500 bytes',
            );
        });

        test('maxBytes succeeds when response fits within limit', async () => {
            const res = await httpGet<string>(`${baseUrl}/large-chunked`, {
                responseType: 'text',
                maxBytes: 1000,
            });
            expect(res.data.length).toBe(900);
        });

        test('redirect follow vs manual vs error', async () => {
            const followed = await httpGet<string>(`${baseUrl}/redirect`, {
                responseType: 'text',
                redirect: 'follow',
            });
            expect(followed.status).toBe(200);
            expect(followed.data).toBe('hello plain text');

            const manual = await httpGet<string>(`${baseUrl}/redirect`, {
                responseType: 'text',
                redirect: 'manual',
            });
            expect(manual.status).toBe(302);
            expect(manual.headers.get('location')).toBe('/text');

            await expect(
                httpGet(`${baseUrl}/redirect`, {
                    responseType: 'text',
                    redirect: 'error',
                }),
            ).rejects.toThrow();
        });
    });

    describe('TLS / mTLS support against local HTTPS server', () => {
        let httpsServer: https.Server;
        let httpsUrl: string;
        let certPem: string;

        beforeAll(async () => {
            const generated = generateSelfSignedCert();
            certPem = generated.cert;
            httpsServer = https.createServer(
                { key: generated.key, cert: generated.cert },
                (_req, res) => {
                    res.statusCode = 200;
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ secure: true }));
                },
            );
            await new Promise<void>((resolve) => {
                httpsServer.listen(0, '127.0.0.1', () => resolve());
            });
            const addr = httpsServer.address() as AddressInfo;
            httpsUrl = `https://127.0.0.1:${addr.port}`;
        });

        afterAll(async () => {
            await new Promise<void>((resolve, reject) => {
                httpsServer.close((err) => (err ? reject(err) : resolve()));
            });
        });

        test('rejects self-signed HTTPS server without custom CA or rejectUnauthorized: false', async () => {
            await expect(httpGet(httpsUrl)).rejects.toThrow();
        });

        test('succeeds with custom CA certificate', async () => {
            const res = await httpGet<{ secure: boolean }>(httpsUrl, {
                tls: { ca: certPem },
            });
            expect(res.status).toBe(200);
            expect(res.data).toEqual({ secure: true });
        });

        test('succeeds with rejectUnauthorized: false', async () => {
            const res = await httpGet<{ secure: boolean }>(httpsUrl, {
                tls: { rejectUnauthorized: false },
            });
            expect(res.status).toBe(200);
            expect(res.data).toEqual({ secure: true });
        });
    });

    describe('Proxy routing, env resolution and dispatcher cache', () => {
        let proxyServer: http.Server;
        let proxyPort: number;
        let proxyRequests: Array<{ url?: string; proxyAuth?: string }>;

        beforeAll(async () => {
            proxyRequests = [];
            proxyServer = http.createServer((req, res) => {
                proxyRequests.push({
                    url: req.url,
                    proxyAuth: req.headers['proxy-authorization'],
                });
                res.statusCode = 200;
                res.setHeader('content-type', 'application/json');
                res.end(
                    JSON.stringify({
                        proxied: true,
                        targetUrl: req.url,
                    }),
                );
            });
            await new Promise<void>((resolve) => {
                proxyServer.listen(0, '127.0.0.1', () => resolve());
            });
            proxyPort = (proxyServer.address() as AddressInfo).port;
        });

        beforeEach(() => {
            proxyRequests = [];
        });

        afterAll(async () => {
            await new Promise<void>((resolve, reject) => {
                proxyServer.close((err) => (err ? reject(err) : resolve()));
            });
        });

        test('routes request through explicit HTTP proxy URL and proxy config object', async () => {
            const res = await httpGet<{ proxied: boolean; targetUrl: string }>(
                'http://example.invalid/test',
                { proxy: `http://127.0.0.1:${proxyPort}` },
            );
            expect(res.data).toEqual({
                proxied: true,
                targetUrl: 'http://example.invalid/test',
            });
            expect(proxyRequests).toHaveLength(1);

            const authRes = await httpGet<{ proxied: boolean }>(
                'http://example.invalid/auth-test',
                {
                    proxy: {
                        host: '127.0.0.1',
                        port: proxyPort,
                        username: 'puser',
                        password: 'ppass',
                    },
                },
            );
            expect(authRes.data.proxied).toBe(true);
            expect(proxyRequests[1].proxyAuth).toBe(
                `Basic ${Buffer.from('puser:ppass').toString('base64')}`,
            );
        });

        test('routes request via HTTP_PROXY env var and respects NO_PROXY and proxy: false', async () => {
            process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`;

            const proxied = await httpGet<{ proxied: boolean }>(
                'http://example.invalid/env',
            );
            expect(proxied.data.proxied).toBe(true);

            // proxy: false bypasses HTTP_PROXY and hits direct local server
            const directBypass = await httpGet<{ method: string }>(
                `${baseUrl}/json`,
                { proxy: false },
            );
            expect(directBypass.data.method).toBe('GET');

            // NO_PROXY bypasses HTTP_PROXY for 127.0.0.1
            process.env.NO_PROXY = '127.0.0.1,localhost';
            const noProxyRes = await httpGet<{ method: string }>(
                `${baseUrl}/json`,
            );
            expect(noProxyRes.data.method).toBe('GET');
        });

        test('resolveProxyUrl matches WUD proxy-from-env semantics including HTTPS fallback to HTTP_PROXY', () => {
            expect(
                resolveProxyUrl('https://registry-1.docker.io/v2/'),
            ).toBeUndefined();

            process.env.HTTP_PROXY = 'http://corp-proxy:3128';
            expect(resolveProxyUrl('https://registry-1.docker.io/v2/')).toBe(
                'http://corp-proxy:3128',
            );

            process.env.NO_PROXY = 'registry-1.docker.io';
            expect(
                resolveProxyUrl('https://registry-1.docker.io/v2/'),
            ).toBeUndefined();
            expect(resolveProxyUrl('https://ghcr.io/v2/')).toBe(
                'http://corp-proxy:3128',
            );

            process.env.HTTPS_PROXY = 'http://https-proxy:8443';
            expect(resolveProxyUrl('https://ghcr.io/v2/')).toBe(
                'http://https-proxy:8443',
            );

            expect(
                resolveProxyUrl('https://ghcr.io/v2/', false),
            ).toBeUndefined();
            expect(
                resolveProxyUrl('https://ghcr.io/v2/', '   '),
            ).toBeUndefined();
        });

        test('NO_PROXY honors *.domain entries, with and without a port', () => {
            process.env.HTTP_PROXY = 'http://corp-proxy:3128';
            process.env.NO_PROXY = 'ghcr.io, *.Corp.lan,*.ports.lan:5000';

            expect(
                resolveProxyUrl('https://registry.corp.lan/v2/'),
            ).toBeUndefined();
            expect(
                resolveProxyUrl('http://a.ports.lan:5000/v2/'),
            ).toBeUndefined();
            expect(resolveProxyUrl('http://a.ports.lan/v2/')).toBe(
                'http://corp-proxy:3128',
            );
            expect(resolveProxyUrl('https://notcorp.lan/v2/')).toBe(
                'http://corp-proxy:3128',
            );
        });

        test('getDispatcher creates and caches ProxyAgent, Socks5ProxyAgent, Agent and rejects unsupported protocols', async () => {
            expect(getDispatcher('https://example.com')).toBeUndefined();

            const httpProxy1 = getDispatcher('https://example.com', {
                proxy: 'http://proxy.local:8080',
            });
            const httpProxy2 = getDispatcher('https://example.com', {
                proxy: 'http://proxy.local:8080',
            });
            expect(httpProxy1).toBeInstanceOf(ProxyAgent);
            expect(httpProxy1).toBe(httpProxy2);

            const socks5 = getDispatcher('https://example.com', {
                proxy: 'socks5://user:pass@proxy.local:1080',
            });
            expect(socks5).toBeInstanceOf(Socks5ProxyAgent);

            const socks5h = getDispatcher('https://example.com', {
                proxy: 'socks5h://proxy.local:1080',
                tls: { rejectUnauthorized: false },
            });
            expect(socks5h).toBeInstanceOf(Socks5ProxyAgent);

            const tlsAgent = getDispatcher('https://example.com', {
                tls: { rejectUnauthorized: false },
            });
            expect(tlsAgent).toBeInstanceOf(Agent);

            expect(() =>
                getDispatcher('https://example.com', {
                    proxy: 'ftp://proxy.local:21',
                }),
            ).toThrow('Unsupported proxy protocol (ftp:) for proxy url');

            // Clearing cache produces a fresh dispatcher instance
            await clearDispatcherCache();
            const httpProxy3 = getDispatcher('https://example.com', {
                proxy: 'http://proxy.local:8080',
            });
            expect(httpProxy3).not.toBe(httpProxy1);
        });

        test('dispatcher cache key hashes secrets and evicts oldest entry beyond limit', async () => {
            const key = buildDispatcherCacheKey(
                'http://u:mysecret@proxy:8080',
                {
                    ca: 'CA-PEM',
                    cert: 'CERT-PEM',
                    key: 'PRIVATE-KEY-SECRET',
                    rejectUnauthorized: true,
                },
            );
            expect(key).not.toContain('mysecret');
            expect(key).not.toContain('PRIVATE-KEY-SECRET');

            await clearDispatcherCache();
            const first = getDispatcher('https://example.com', {
                proxy: 'http://proxy-0:8080',
            });
            for (let i = 1; i <= 105; i++) {
                getDispatcher('https://example.com', {
                    proxy: `http://proxy-${i}:8080`,
                });
            }
            const recreated = getDispatcher('https://example.com', {
                proxy: 'http://proxy-0:8080',
            });
            expect(recreated).not.toBe(first);
        });
    });
});
