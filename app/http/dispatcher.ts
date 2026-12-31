import crypto from 'node:crypto';
import { Agent, Dispatcher, ProxyAgent, Socks5ProxyAgent } from 'undici';

export interface HttpProxyConfig {
    protocol?: string;
    host: string;
    port: number;
    username?: string;
    password?: string;
}

export type HttpProxyOption = string | HttpProxyConfig | false;

export interface HttpTlsOptions {
    ca?: string | Buffer;
    cert?: string | Buffer;
    key?: string | Buffer;
    rejectUnauthorized?: boolean;
}

export interface DispatcherOptions {
    proxy?: HttpProxyOption;
    tls?: HttpTlsOptions;
}

const MAX_DISPATCHER_CACHE_SIZE = 100;
const dispatcherCache = new Map<string, Dispatcher>();

/**
 * Clear the cached undici dispatcher instances and close them.
 */
export async function clearDispatcherCache(): Promise<void> {
    const dispatchers = Array.from(dispatcherCache.values());
    dispatcherCache.clear();
    await Promise.all(
        dispatchers.map((dispatcher) =>
            dispatcher.close().catch(() => {
                // Ignore errors while closing cached dispatchers during cleanup
            }),
        ),
    );
}

/**
 * Convert an HttpProxyConfig object into a proxy URL string.
 */
export function formatProxyConfig(config: HttpProxyConfig): string {
    const rawProtocol = config.protocol ?? 'http';
    const protocol = rawProtocol.endsWith(':')
        ? rawProtocol
        : `${rawProtocol}:`;
    const url = new URL(`${protocol}//${config.host}:${config.port}`);
    if (config.username !== undefined) {
        url.username = config.username;
    }
    if (config.password !== undefined) {
        url.password = config.password;
    }
    return url.toString();
}

/**
 * Mask proxy credentials (password) for safe logging / display.
 */
export function maskProxy(proxyUrl?: string): string | undefined {
    if (!proxyUrl) {
        return undefined;
    }
    try {
        const url = new URL(proxyUrl);
        if (url.password) {
            url.password = '***';
        }
        return url.toString();
    } catch {
        return '***';
    }
}

function getEnv(name: string): string {
    return (
        process.env[name.toLowerCase()] ||
        process.env[name.toUpperCase()] ||
        ''
    ).trim();
}

function isExcludedByNoProxy(hostname: string, port: string): boolean {
    const noProxy = getEnv('no_proxy');
    if (!noProxy) {
        return false;
    }
    if (noProxy === '*') {
        return true;
    }

    const hostLower = hostname.toLowerCase();
    for (const rawEntry of noProxy.split(/[,\s]+/)) {
        // `*.example.com` is read as `.example.com`.
        const entry = rawEntry.trim().toLowerCase().replace(/^\*\./, '.');
        if (!entry) {
            continue;
        }
        if (entry === '*') {
            return true;
        }

        const colonIdx = entry.lastIndexOf(':');
        const hasPort =
            colonIdx > 0 &&
            !entry.endsWith(']') &&
            /^\d+$/.test(entry.slice(colonIdx + 1));
        const entryHost = (hasPort ? entry.slice(0, colonIdx) : entry).replace(
            /^\[|\]$/g,
            '',
        );
        const entryPort = hasPort ? entry.slice(colonIdx + 1) : '';

        if (entryPort && entryPort !== port) {
            continue;
        }

        if (entryHost.startsWith('.')) {
            const suffix = entryHost.slice(1);
            if (hostLower === suffix || hostLower.endsWith(entryHost)) {
                return true;
            }
        } else if (
            hostLower === entryHost ||
            hostLower.endsWith(`.${entryHost}`)
        ) {
            return true;
        }
    }
    return false;
}

function getProxyFromEnv(parsedTarget: URL): string | undefined {
    const protocol = parsedTarget.protocol;
    if (protocol !== 'http:' && protocol !== 'https:') {
        return undefined;
    }

    const port = parsedTarget.port || (protocol === 'https:' ? '443' : '80');
    const hostname = parsedTarget.hostname.replace(/^\[|\]$/g, '');
    if (isExcludedByNoProxy(hostname, port)) {
        return undefined;
    }

    if (protocol === 'https:') {
        return (
            getEnv('https_proxy') ||
            getEnv('http_proxy') ||
            getEnv('all_proxy') ||
            undefined
        );
    }

    return getEnv('http_proxy') || getEnv('all_proxy') || undefined;
}

/**
 * Resolve proxy URL for a target URL:
 * - proxy === false disables proxying completely (bypasses env vars)
 * - explicit string or HttpProxyConfig overrides env vars
 * - otherwise resolves via HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY
 *   (including HTTP_PROXY fallback for HTTPS targets when HTTPS_PROXY is unset,
 *   while honoring NO_PROXY).
 */
export function resolveProxyUrl(
    targetUrl: string,
    proxy?: HttpProxyOption,
): string | undefined {
    if (proxy === false) {
        return undefined;
    }

    if (typeof proxy === 'string') {
        return proxy.trim() || undefined;
    }

    if (proxy !== undefined) {
        return formatProxyConfig(proxy);
    }

    try {
        const parsedTarget = new URL(targetUrl);
        return getProxyFromEnv(parsedTarget);
    } catch {
        return undefined;
    }
}

function hashPem(value?: string | Buffer): string {
    if (value === undefined) {
        return '';
    }
    return crypto.createHash('sha256').update(value).digest('hex');
}

function hasTlsOptions(tls?: HttpTlsOptions): tls is HttpTlsOptions {
    if (!tls) {
        return false;
    }
    return (
        tls.ca !== undefined ||
        tls.cert !== undefined ||
        tls.key !== undefined ||
        tls.rejectUnauthorized !== undefined
    );
}

/**
 * Build a deterministic, secret-safe cache key for an undici dispatcher.
 */
export function buildDispatcherCacheKey(
    proxyUrl?: string,
    tls?: HttpTlsOptions,
): string {
    const proxyPart = proxyUrl
        ? `proxy:${crypto.createHash('sha256').update(proxyUrl).digest('hex')}`
        : 'proxy:none';

    if (!hasTlsOptions(tls)) {
        return `${proxyPart}|tls:none`;
    }

    const tlsPart = [
        `ca:${hashPem(tls.ca)}`,
        `cert:${hashPem(tls.cert)}`,
        `key:${hashPem(tls.key)}`,
        `reject:${tls.rejectUnauthorized === undefined ? 'default' : String(tls.rejectUnauthorized)}`,
    ].join(',');

    return `${proxyPart}|tls:${tlsPart}`;
}

function createDispatcher(proxyUrl?: string, tls?: HttpTlsOptions): Dispatcher {
    const connectTls = hasTlsOptions(tls) ? { ...tls } : undefined;

    if (proxyUrl) {
        const parsedProxy = new URL(proxyUrl);
        const { protocol } = parsedProxy;

        if (protocol === 'http:' || protocol === 'https:') {
            return new ProxyAgent({
                uri: proxyUrl,
                ...(connectTls ? { requestTls: connectTls } : {}),
            });
        }

        if (
            protocol === 'socks5:' ||
            protocol === 'socks:' ||
            protocol === 'socks5h:'
        ) {
            const normalizedUrl =
                protocol === 'socks5h:'
                    ? `socks5:${proxyUrl.slice('socks5h:'.length)}`
                    : proxyUrl;
            return new Socks5ProxyAgent(normalizedUrl, {
                ...(connectTls ? { requestTls: connectTls } : {}),
            });
        }

        throw new Error(
            `Unsupported proxy protocol (${protocol}) for proxy url`,
        );
    }

    return new Agent({
        ...(connectTls ? { connect: connectTls } : {}),
    });
}

/**
 * Get or create a cached undici Dispatcher for the target URL, proxy, and TLS options.
 * Returns undefined when neither proxy nor custom TLS options are needed.
 */
export function getDispatcher(
    targetUrl: string,
    options?: DispatcherOptions,
): Dispatcher | undefined {
    const proxyUrl = resolveProxyUrl(targetUrl, options?.proxy);
    const tls = hasTlsOptions(options?.tls) ? options?.tls : undefined;

    if (!proxyUrl && !tls) {
        return undefined;
    }

    const cacheKey = buildDispatcherCacheKey(proxyUrl, tls);
    const cached = dispatcherCache.get(cacheKey);
    if (cached) {
        return cached;
    }

    const dispatcher = createDispatcher(proxyUrl, tls);

    if (dispatcherCache.size >= MAX_DISPATCHER_CACHE_SIZE) {
        const oldestKey = dispatcherCache.keys().next().value;
        if (oldestKey !== undefined) {
            const evicted = dispatcherCache.get(oldestKey);
            dispatcherCache.delete(oldestKey);
            evicted?.close().catch(() => {
                // Ignore errors while evicting old dispatcher
            });
        }
    }

    dispatcherCache.set(cacheKey, dispatcher);
    return dispatcher;
}
