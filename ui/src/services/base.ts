export interface ApiFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  redirect?: RequestRedirect;
  checkOk?: boolean;
  defaultError?: string | ((response: Response) => string);
  parseJson?: boolean;
}

export interface ProviderIconItem {
  id?: string;
  type?: string;
  name?: string;
  configuration?: {
    icon?: string;
    [key: string]: unknown;
  };
}

export function url(path: string): string {
  const basePath =
    (window as Window & { __WUD_BASE_PATH__?: string }).__WUD_BASE_PATH__ ||
    "/";
  return `${basePath}/${path}`.replace(/\/\//g, "/");
}

export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const {
    method,
    headers,
    body,
    redirect,
    checkOk = false,
    defaultError,
    parseJson = true,
  } = options;

  const init: RequestInit = {
    credentials: "include",
  };

  if (method) {
    init.method = method;
  }

  if (redirect) {
    init.redirect = redirect;
  }

  if (body !== undefined) {
    init.headers = {
      "Content-Type": "application/json",
      ...headers,
    };
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  } else if (headers) {
    init.headers = headers;
  }

  const response = await fetch(url(path), init);

  if (checkOk && !response.ok) {
    const fallback =
      typeof defaultError === "function"
        ? defaultError(response)
        : defaultError ||
          response.statusText ||
          `Server returned HTTP ${response.status}`;
    let errorBody: unknown = null;
    if (typeof response.json === "function") {
      errorBody = await response.json().catch(() => null);
    }
    const errorMessage =
      errorBody && typeof errorBody === "object"
        ? (errorBody as { error?: string; message?: string }).error ||
          (errorBody as { error?: string; message?: string }).message
        : undefined;
    throw new Error(errorMessage || fallback);
  }

  if (!parseJson) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

export function resolveProviderIcon(
  provider: string,
  iconMap: Record<string, string>,
  defaultIcon: string,
  options?: {
    item?: ProviderIconItem;
    cache?: ProviderIconItem[];
    caseInsensitive?: boolean;
  },
): string {
  if (options?.item?.configuration?.icon) {
    return options.item.configuration.icon;
  }

  if (provider && options?.cache && options.cache.length > 0) {
    const cached = options.cache.find(
      (entry) =>
        entry &&
        (entry.id === provider || `${entry.type}.${entry.name}` === provider) &&
        entry.configuration?.icon,
    );
    if (cached?.configuration?.icon) {
      return cached.configuration.icon;
    }
  }

  if (!provider) {
    return defaultIcon;
  }

  const rawKey = provider.split(".")[0];
  const key = options?.caseInsensitive ? rawKey.toLowerCase() : rawKey;
  return Object.prototype.hasOwnProperty.call(iconMap, key)
    ? iconMap[key]
    : defaultIcon;
}

