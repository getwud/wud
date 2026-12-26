import {
    BodyInit as UndiciBodyInit,
    Headers as UndiciHeaders,
    RequestInit as UndiciRequestInit,
    Response as UndiciResponse,
    fetch as undiciFetch,
} from 'undici';
import {
    HttpProxyConfig,
    HttpProxyOption,
    HttpTlsOptions,
    clearDispatcherCache,
    getDispatcher,
    maskProxy,
    resolveProxyUrl,
} from './dispatcher';

export {
    HttpProxyConfig,
    HttpProxyOption,
    HttpTlsOptions,
    clearDispatcherCache,
    getDispatcher,
    maskProxy,
    resolveProxyUrl,
};

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';

export type HttpResponseType = 'json' | 'text' | 'buffer';

export type HttpRedirectMode = 'follow' | 'manual' | 'error';

export type HttpQueryParams = Record<
    string,
    string | number | boolean | undefined
>;

export interface HttpBasicAuth {
    username: string;
    password: string;
}

export interface HttpRequestOptions {
    url: string;
    baseURL?: string;
    params?: HttpQueryParams;
    method?: HttpMethod;
    headers?: Record<string, string>;
    body?: unknown;
    auth?: HttpBasicAuth;
    responseType?: HttpResponseType;
    timeout?: number;
    signal?: AbortSignal;
    maxBytes?: number;
    redirect?: HttpRedirectMode;
    proxy?: HttpProxyOption;
    tls?: HttpTlsOptions;
}

export interface HttpResponse<T = unknown> {
    status: number;
    headers: Headers;
    data: T;
    url: string;
}

export interface HttpErrorOptions {
    status: number;
    statusText: string;
    headers: Headers;
    data: unknown;
    url: string;
    method?: HttpMethod;
}

/**
 * Strip userinfo credentials (username/password) from a URL for safe display/logging.
 */
export function sanitizeUrl(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.username || parsed.password) {
            parsed.username = '';
            parsed.password = '';
        }
        return parsed.toString();
    } catch {
        return rawUrl;
    }
}

/**
 * Safe-by-design HTTP error: exposes response metadata and sanitized URL only,
 * never request headers (such as Authorization) or sensitive client config.
 */
export class HttpError extends Error {
    readonly status: number;
    readonly statusText: string;
    readonly headers: Headers;
    readonly data: unknown;
    readonly url: string;
    readonly method?: HttpMethod;

    constructor(options: HttpErrorOptions) {
        const safeUrl = sanitizeUrl(options.url);
        const statusDetail = options.statusText
            ? `${options.status} ${options.statusText}`
            : String(options.status);
        super(`HTTP ${statusDetail} for ${safeUrl}`);
        this.name = 'HttpError';
        this.status = options.status;
        this.statusText = options.statusText;
        this.headers = options.headers;
        this.data = options.data;
        this.url = safeUrl;
        this.method = options.method;
        Object.setPrototypeOf(this, HttpError.prototype);
    }
}

/**
 * Type guard for HttpError.
 */
export function isHttpError(err: unknown): err is HttpError {
    return err instanceof HttpError;
}

/**
 * Build the final request URL from url, optional baseURL, and optional query params.
 */
export function buildRequestUrl(
    url: string,
    baseURL?: string,
    params?: HttpQueryParams,
): string {
    let combined = url;
    if (baseURL && !/^https?:\/\//i.test(url)) {
        const normalizedBase = baseURL.replace(/\/+$/, '');
        if (!url) {
            combined = normalizedBase;
        } else if (url.startsWith('?')) {
            combined = `${normalizedBase}${url}`;
        } else {
            const normalizedPath = url.replace(/^\/+/, '');
            combined = `${normalizedBase}/${normalizedPath}`;
        }
    }

    const parsed = new URL(combined);
    if (params) {
        for (const [key, value] of Object.entries(params)) {
            if (value !== undefined) {
                parsed.searchParams.append(key, String(value));
            }
        }
    }
    return parsed.toString();
}

function toStandardHeaders(headers: UndiciHeaders): Headers {
    const standard = new Headers();
    for (const [key, value] of headers.entries()) {
        standard.append(key, value);
    }
    return standard;
}

function serializeRequestBody(
    body: unknown,
    headers: Headers,
): UndiciBodyInit | undefined {
    if (body === undefined) {
        return undefined;
    }

    if (body instanceof URLSearchParams) {
        if (!headers.has('content-type')) {
            headers.set('content-type', 'application/x-www-form-urlencoded');
        }
        return body.toString();
    }

    if (typeof body === 'string') {
        return body;
    }

    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
        return body;
    }

    if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
    }
    return JSON.stringify(body);
}

function createAbortSignal(
    timeout?: number,
    signal?: AbortSignal,
): AbortSignal | undefined {
    if (timeout !== undefined && signal !== undefined) {
        return AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    }
    if (timeout !== undefined) {
        return AbortSignal.timeout(timeout);
    }
    return signal;
}

async function readResponseBuffer(
    response: UndiciResponse,
    maxBytes?: number,
): Promise<Buffer> {
    if (maxBytes !== undefined) {
        const contentLengthHeader = response.headers.get('content-length');
        if (contentLengthHeader !== null) {
            const declaredLength = Number(contentLengthHeader);
            if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
                await response.body?.cancel();
                throw new Error(
                    `Response body exceeded maximum allowed size of ${maxBytes} bytes`,
                );
            }
        }
    }

    if (!response.body) {
        return Buffer.alloc(0);
    }

    if (maxBytes === undefined) {
        const arrayBuffer = await response.arrayBuffer();
        return Buffer.from(arrayBuffer);
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel();
                throw new Error(
                    `Response body exceeded maximum allowed size of ${maxBytes} bytes`,
                );
            }
            chunks.push(
                Buffer.from(value.buffer, value.byteOffset, value.byteLength),
            );
        }
    } finally {
        reader.releaseLock();
    }

    return Buffer.concat(chunks, totalBytes);
}

function parseErrorData(buffer: Buffer): unknown {
    if (buffer.length === 0) {
        return undefined;
    }
    const text = buffer.toString('utf8');
    if (text.trim().length === 0) {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}

function parseSuccessData<T>(
    buffer: Buffer,
    responseType: HttpResponseType,
    status: number,
    method: HttpMethod,
): T {
    if (responseType === 'buffer') {
        return buffer as unknown as T;
    }

    const isEmptyStatus =
        status === 204 || status === 205 || status === 304 || method === 'HEAD';

    if (responseType === 'text') {
        return (isEmptyStatus ? '' : buffer.toString('utf8')) as unknown as T;
    }

    if (isEmptyStatus || buffer.length === 0) {
        return undefined as T;
    }

    const text = buffer.toString('utf8');
    if (text.trim().length === 0) {
        return undefined as T;
    }

    return JSON.parse(text) as T;
}

/**
 * Execute an HTTP request using Node's fetch/undici with proxy, TLS/mTLS,
 * bounded response reading, timeout, and safe error handling.
 */
export async function httpRequest<T = unknown>(
    options: HttpRequestOptions,
): Promise<HttpResponse<T>> {
    const method: HttpMethod = options.method ?? 'GET';
    const responseType: HttpResponseType = options.responseType ?? 'json';
    const redirect: HttpRedirectMode = options.redirect ?? 'follow';
    const requestUrl = buildRequestUrl(
        options.url,
        options.baseURL,
        options.params,
    );

    const requestHeaders = new Headers();
    if (options.headers) {
        for (const [key, value] of Object.entries(options.headers)) {
            requestHeaders.set(key, value);
        }
    }

    const parsedRequestUrl = new URL(requestUrl);
    if (parsedRequestUrl.username || parsedRequestUrl.password) {
        if (!requestHeaders.has('authorization') && !options.auth) {
            const username = decodeURIComponent(parsedRequestUrl.username);
            const password = decodeURIComponent(parsedRequestUrl.password);
            const encoded = Buffer.from(`${username}:${password}`).toString(
                'base64',
            );
            requestHeaders.set('authorization', `Basic ${encoded}`);
        }
        parsedRequestUrl.username = '';
        parsedRequestUrl.password = '';
    }
    const fetchUrl = parsedRequestUrl.toString();

    if (options.auth && !requestHeaders.has('authorization')) {
        const encoded = Buffer.from(
            `${options.auth.username}:${options.auth.password}`,
        ).toString('base64');
        requestHeaders.set('authorization', `Basic ${encoded}`);
    }

    const serializedBody = serializeRequestBody(options.body, requestHeaders);
    const signal = createAbortSignal(options.timeout, options.signal);
    const dispatcher = getDispatcher(fetchUrl, {
        proxy: options.proxy,
        tls: options.tls,
    });

    const headerRecord: Record<string, string> = {};
    requestHeaders.forEach((value, key) => {
        headerRecord[key] = value;
    });

    const init: UndiciRequestInit = {
        method,
        headers: headerRecord,
        redirect,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        ...(signal !== undefined ? { signal } : {}),
        ...(dispatcher !== undefined ? { dispatcher } : {}),
    };

    const response = await undiciFetch(fetchUrl, init);
    const responseHeaders = toStandardHeaders(response.headers);
    const finalUrl = sanitizeUrl(response.url || fetchUrl);

    if (response.status >= 400) {
        const errorBuffer = await readResponseBuffer(
            response,
            options.maxBytes,
        );
        throw new HttpError({
            status: response.status,
            statusText: response.statusText,
            headers: responseHeaders,
            data: parseErrorData(errorBuffer),
            url: finalUrl,
            method,
        });
    }

    const buffer = await readResponseBuffer(response, options.maxBytes);
    const data = parseSuccessData<T>(
        buffer,
        responseType,
        response.status,
        method,
    );

    return {
        status: response.status,
        headers: responseHeaders,
        data,
        url: finalUrl,
    };
}

export type HttpShortOptions = Omit<HttpRequestOptions, 'url' | 'method'>;
export type HttpBodyShortOptions = Omit<
    HttpRequestOptions,
    'url' | 'method' | 'body'
>;

export function httpGet<T = unknown>(
    url: string,
    options?: HttpShortOptions,
): Promise<HttpResponse<T>> {
    return httpRequest<T>({ ...options, url, method: 'GET' });
}

export function httpPost<T = unknown>(
    url: string,
    body?: unknown,
    options?: HttpBodyShortOptions,
): Promise<HttpResponse<T>> {
    return httpRequest<T>({ ...options, url, method: 'POST', body });
}

export function httpPut<T = unknown>(
    url: string,
    body?: unknown,
    options?: HttpBodyShortOptions,
): Promise<HttpResponse<T>> {
    return httpRequest<T>({ ...options, url, method: 'PUT', body });
}

export function httpPatch<T = unknown>(
    url: string,
    body?: unknown,
    options?: HttpBodyShortOptions,
): Promise<HttpResponse<T>> {
    return httpRequest<T>({ ...options, url, method: 'PATCH', body });
}

export function httpDelete<T = unknown>(
    url: string,
    options?: HttpShortOptions,
): Promise<HttpResponse<T>> {
    return httpRequest<T>({ ...options, url, method: 'DELETE' });
}

export function httpHead(
    url: string,
    options?: HttpShortOptions,
): Promise<HttpResponse<void>> {
    return httpRequest<void>({ ...options, url, method: 'HEAD' });
}
