const http = require('http');
const net = require('net');

const DOCKER_SOCK = process.env.DOCKER_SOCK || '/var/run/docker.sock';
const PROXY_HOST = process.env.PROXY_HOST || '127.0.0.1';
const PROXY_PORT = Number(process.env.PROXY_PORT || 2375);
const CONTAINER_PREFIX = process.env.CONTAINER_PREFIX || 'wud_sec_e2e_watch';

const LIST_CONTAINERS_REGEX = /^(\/v[\d.]+)?\/containers\/json(\?|$)/;

function shouldKeepContainer(container) {
    if (!container || !Array.isArray(container.Names)) {
        return false;
    }
    return container.Names.some((name) => name.replace(/^\//, '').startsWith(CONTAINER_PREFIX));
}

function handleFilteredContainerList(req, res) {
    const headers = { ...req.headers };
    delete headers['accept-encoding'];
    delete headers.host;

    const proxyReq = http.request(
        {
            socketPath: DOCKER_SOCK,
            method: req.method,
            path: req.url,
            headers,
        },
        (proxyRes) => {
            const chunks = [];
            proxyRes.on('data', (chunk) => chunks.push(chunk));
            proxyRes.on('end', () => {
                const rawBody = Buffer.concat(chunks);
                if (proxyRes.statusCode !== 200) {
                    res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
                    res.end(rawBody);
                    return;
                }
                try {
                    const parsed = JSON.parse(rawBody.toString('utf8'));
                    const filtered = Array.isArray(parsed)
                        ? parsed.filter(shouldKeepContainer)
                        : parsed;
                    const body = Buffer.from(JSON.stringify(filtered), 'utf8');
                    const outHeaders = {
                        ...proxyRes.headers,
                        'content-length': String(body.length),
                    };
                    delete outHeaders['transfer-encoding'];
                    res.writeHead(200, outHeaders);
                    res.end(body);
                } catch (err) {
                    res.writeHead(502, { 'content-type': 'text/plain' });
                    res.end(`Docker filter proxy JSON error: ${err.message}`);
                }
            });
        },
    );

    proxyReq.on('error', (err) => {
        if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'text/plain' });
        }
        res.end(`Docker filter proxy error: ${err.message}`);
    });

    req.pipe(proxyReq);
}

function handlePassthrough(req, res) {
    const headers = { ...req.headers };
    delete headers.host;

    const proxyReq = http.request(
        {
            socketPath: DOCKER_SOCK,
            method: req.method,
            path: req.url,
            headers,
        },
        (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
        },
    );

    proxyReq.on('error', (err) => {
        if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'text/plain' });
        }
        res.end(`Docker filter proxy error: ${err.message}`);
    });

    req.pipe(proxyReq);
}

const server = http.createServer((req, res) => {
    if (req.method === 'GET' && LIST_CONTAINERS_REGEX.test(req.url || '')) {
        handleFilteredContainerList(req, res);
        return;
    }
    handlePassthrough(req, res);
});

server.on('upgrade', (req, clientSocket, head) => {
    const upstream = net.connect(DOCKER_SOCK, () => {
        const headerLines = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
            headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        }
        const requestHead = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${headerLines.join('\r\n')}\r\n\r\n`;
        upstream.write(requestHead);
        if (head && head.length > 0) {
            upstream.write(head);
        }
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
    });

    upstream.on('error', () => {
        clientSocket.destroy();
    });
    clientSocket.on('error', () => {
        upstream.destroy();
    });
});

server.listen(PROXY_PORT, PROXY_HOST);
