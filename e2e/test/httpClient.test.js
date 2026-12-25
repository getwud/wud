'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { HttpClient } = require('../features/support/httpClient');

describe('HttpClient', () => {
    let server;
    let port;

    before(async () => {
        server = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', (chunk) => chunks.push(chunk));
            req.on('end', () => {
                const rawBody = Buffer.concat(chunks).toString('utf8');

                if (req.url === '/html') {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
                    res.end('<html><body>Hello WUD</body></html>');
                    return;
                }

                if (req.url === '/redirect') {
                    res.writeHead(302, { Location: '/html' });
                    res.end();
                    return;
                }

                if (req.url === '/metrics') {
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.end('wud_watcher_total 1\nwud_containers{id="abc",name="nginx"} 1\n');
                    return;
                }

                if (req.url === '/containers') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(
                        JSON.stringify([
                            {
                                id: 'c1',
                                name: 'swarm-demo_web',
                                stack: 'swarm-demo',
                                updateAvailable: true,
                                cron: '0 * * * *',
                                secret: 't*...*t',
                                digest: 'sha256:4aacdcf186934dcb02f642579314075910f1855590fd3039d8fa4c9f96e48315',
                            },
                            {
                                id: 'c2',
                                name: 'swarm-demo_redis',
                                stack: 'swarm-demo',
                                updateAvailable: false,
                            },
                        ]),
                    );
                    return;
                }

                if (req.url === '/echo') {
                    res.writeHead(201, {
                        'Content-Type': 'application/json',
                        'X-Custom-Echo': 'echo-ok',
                    });
                    res.end(
                        JSON.stringify({
                            method: req.method,
                            url: req.url,
                            headers: req.headers,
                            body: rawBody,
                            rawSecret: 'wud_secret_12345',
                            token: { id: 'tok-99', name: 'e2e-read-token' },
                        }),
                    );
                    return;
                }

                if (req.url === '/items/tok-99') {
                    if (req.method === 'DELETE') {
                        res.writeHead(204);
                        res.end();
                        return;
                    }
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ method: req.method, id: 'tok-99', body: rawBody }));
                    return;
                }

                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Not Found' }));
            });
        });

        await new Promise((resolve) => {
            server.listen(0, '127.0.0.1', () => {
                ({ port } = server.address());
                resolve();
            });
        });
    });

    after(async () => {
        await new Promise((resolve) => {
            server.close(resolve);
        });
    });

    it('sends GET requests with Basic Auth and Connection headers', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        client.addHttpBasicAuthorizationHeader('john', 'doe');
        client.addRequestHeader('Connection', 'close');

        await client.get('/echo');
        client.assertResponseCode('201');
        client.assertResponseCode('200', true);
        client.assertResponseBodyIsValidJson();

        const expectedAuth = `Basic ${Buffer.from('john:doe').toString('base64')}`;
        client.assertPathInResponseBodyMatchesExpression('$.headers.authorization', `^${expectedAuth}$`);
        client.assertPathInResponseBodyMatchesExpression('$.headers.connection', 'close');
    });

    it('switches between Basic Auth, Bearer token, and unauthenticated requests', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        client.addHttpBasicAuthorizationHeader('john', 'doe');
        client.setBearerToken('my-token-123');

        await client.get('/echo');
        client.assertPathInResponseBodyMatchesExpression('$.headers.authorization', '^Bearer my-token-123$');

        client.addHttpBasicAuthorizationHeader('bob', 'secret');
        await client.get('/echo');
        const bobAuth = `Basic ${Buffer.from('bob:secret').toString('base64')}`;
        client.assertPathInResponseBodyMatchesExpression('$.headers.authorization', `^${bobAuth}$`);

        client.removeRequestHeader('Authorization');
        await client.get('/echo');
        const body = JSON.parse(client.getResponseObject().body);
        assert.strictEqual(body.headers.authorization, undefined);
    });

    it('handles POST, PUT, PATCH, DELETE, and GET after setting a request body', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        client.addRequestHeader('Content-Type', 'application/json');
        client.setRequestBody('{"name":"alice"}');

        await client.post('/echo');
        client.assertResponseCode('201');
        client.assertPathInResponseBodyMatchesExpression('$.method', '^POST$');
        client.assertPathInResponseBodyMatchesExpression('$.rawSecret', '^wud_.*');

        client.storeValueOfResponseBodyPathInScenarioScope('$.token.id', 'tokenId');
        client.storeValueOfResponseBodyPathInScenarioScope('$.rawSecret', 'tokenSecret');
        client.assertScenarioVariableValue('tokenId', 'tok-99');

        // Subsequent GET must NOT throw even though requestBody is still populated
        await client.get('/containers');
        client.assertResponseCode('200');

        // PUT with interpolated variable in URL and updated body
        client.setBearerToken('`tokenSecret`');
        client.setRequestBody('{"role":"rw"}');
        await client.put('/items/`tokenId`');
        client.assertResponseCode('200');
        client.assertPathInResponseBodyMatchesExpression('$.method', '^PUT$');

        // PATCH
        await client.patch('/items/`tokenId`');
        client.assertResponseCode('200');
        client.assertPathInResponseBodyMatchesExpression('$.method', '^PATCH$');

        // DELETE
        await client.delete('/items/`tokenId`');
        client.assertResponseCode('204');
    });

    it('evaluates JSONPath expressions including filters, arrays, lengths, and regexes', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        await client.get('/containers');

        client.assertResponseCode('200');
        client.assertResponseBodyIsValidJson();
        client.assertPathIsArray('$');
        client.assertPathIsArrayWithLength('$', '2');
        client.assertPathInResponseBodyMatchesExpression(
            "$[?(@.name=='swarm-demo_web')].stack",
            'swarm-demo',
        );
        client.assertPathInResponseBodyMatchesExpression('$[0].updateAvailable', 'true');
        client.assertPathInResponseBodyMatchesExpression('$[1].updateAvailable', 'false');
        client.assertPathInResponseBodyMatchesExpression('$[0].cron', '0 * * * *');
        client.assertPathInResponseBodyMatchesExpression('$[0].secret', 't\\*.*t');
        client.assertPathInResponseBodyMatchesExpression(
            '$[0].digest',
            '^sha256:[0-9a-f]{64}$',
        );
        client.assertPathInResponseBodyMatchesExpression(
            '$[0].digest',
            'sha256:0000000000000000000000000000000000000000000000000000000000000000',
            true,
        );

        // Verify getResponseObject() compatibility (used by rollback.js)
        const response = client.getResponseObject();
        assert.strictEqual(response.statusCode, 200);
        assert.strictEqual(JSON.parse(response.body).length, 2);
    });

    it('matches response headers with regex and checks existence', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        await client.get('/html');

        client.assertResponseCode('200');
        client.assertResponseContainsHeader('Content-Type');
        client.assertResponseContainsHeader('X-Non-Existent', true);
        client.assertHeaderValue('Content-Type', 'text/html');
        client.assertHeaderValue('Content-Type', 'application/json', true);
        assert.throws(() => client.assertResponseBodyIsValidJson());
    });

    it('does not automatically follow redirects on GET', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        await client.get('/redirect');

        client.assertResponseCode('302');
        client.assertHeaderValue('Location', '^/html$');
    });

    it('supports response body regex matching and cookies', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        await client.get('/metrics');

        client.assertResponseCode('200');
        client.assertResponseBodyContainsExpression('wud_watcher_total');
        client.assertResponseBodyContainsExpression('name="nginx"');
        client.assertResponseBodyContainsExpression('nonexistent_metric', true);

        client.addCookie('session=abc');
        client.addCookie('theme=dark');
        await client.get('/echo');
        client.assertPathInResponseBodyMatchesExpression(
            '$.headers.cookie',
            'session=abc; theme=dark',
        );
    });

    it('removes headers case-insensitively and preserves unknown backtick literals', async () => {
        const client = new HttpClient('http', `127.0.0.1:${port}`);
        client.addRequestHeader('Content-Type', 'application/vnd.docker.distribution.events.v2+json');
        client.removeRequestHeader('content-type');
        client.addRequestHeader('Content-Type', 'application/vnd.docker.distribution.events.v1+json; charset=utf-8');

        await client.post('/echo');
        client.assertPathInResponseBodyMatchesExpression(
            '$.headers.content-type',
            '^application/vnd\\.docker\\.distribution\\.events\\.v1\\+json; charset=utf-8$',
        );

        assert.strictEqual(
            client.replaceVariables('literal `unknownVar` stays'),
            'literal `unknownVar` stays',
        );
    });
});
