import { apiFetch, resolveProviderIcon, url } from '@/services/base';

describe('Base Service', () => {
  afterEach(() => {
    delete (window as Window & { __WUD_BASE_PATH__?: string }).__WUD_BASE_PATH__;
    vi.restoreAllMocks();
  });

  describe('url', () => {
    it('should prefix path with / when no basepath is configured', () => {
      expect(url('auth/strategies')).toBe('/auth/strategies');
    });

    it('should join basepath without trailing slash and path correctly', () => {
      (window as Window & { __WUD_BASE_PATH__?: string }).__WUD_BASE_PATH__ = '/wud';
      expect(url('auth/strategies')).toBe('/wud/auth/strategies');
    });

    it('should join basepath with trailing slash and path correctly', () => {
      (window as Window & { __WUD_BASE_PATH__?: string }).__WUD_BASE_PATH__ = '/wud/';
      expect(url('auth/strategies')).toBe('/wud/auth/strategies');
    });
  });

  describe('apiFetch', () => {
    beforeEach(() => {
      global.fetch = vi.fn();
    });

    it('performs a GET request with credentials included and parses JSON', async () => {
      const payload = { ok: true };
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue(payload),
      });

      const result = await apiFetch<typeof payload>('api/app');

      expect(global.fetch).toHaveBeenCalledWith('/api/app', { credentials: 'include' });
      expect(result).toEqual(payload);
    });

    it('serializes JSON body and merges custom headers for POST/PUT requests', async () => {
      const payload = { id: '1' };
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue(payload),
      });

      const result = await apiFetch<typeof payload>('api/users', {
        method: 'POST',
        headers: { Authorization: 'Basic abc' },
        body: { username: 'alice' },
      });

      expect(global.fetch).toHaveBeenCalledWith('/api/users', {
        credentials: 'include',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Basic abc',
        },
        body: JSON.stringify({ username: 'alice' }),
      });
      expect(result).toEqual(payload);
    });

    it('passes string body directly and supports headers without body', async () => {
      (global.fetch as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue({ ok: 1 }) })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue({ ok: 2 }) });

      await apiFetch('api/raw', { method: 'PUT', body: '{"raw":true}' });
      expect(global.fetch).toHaveBeenNthCalledWith(1, '/api/raw', {
        credentials: 'include',
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '{"raw":true}',
      });

      await apiFetch('api/headers-only', {
        method: 'POST',
        headers: { 'X-Custom': '1' },
        redirect: 'manual',
      });
      expect(global.fetch).toHaveBeenNthCalledWith(2, '/api/headers-only', {
        credentials: 'include',
        method: 'POST',
        redirect: 'manual',
        headers: { 'X-Custom': '1' },
      });
    });

    it('returns undefined without parsing JSON for void/204 responses', async () => {
      const jsonSpy = vi.fn();
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        status: 204,
        json: jsonSpy,
      });

      const result = await apiFetch<void>('api/users/1', {
        method: 'DELETE',
        checkOk: true,
        parseJson: false,
      });

      expect(global.fetch).toHaveBeenCalledWith('/api/users/1', {
        credentials: 'include',
        method: 'DELETE',
      });
      expect(jsonSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });

    it('throws json.error when checkOk is true and response is not ok', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        json: vi.fn().mockResolvedValue({ error: 'Invalid payload' }),
      });

      await expect(
        apiFetch('api/users', { method: 'POST', body: {}, checkOk: true, defaultError: 'Fallback' }),
      ).rejects.toThrow('Invalid payload');
    });

    it('throws json.message when json.error is absent', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 422,
        statusText: 'Unprocessable Entity',
        json: vi.fn().mockResolvedValue({ message: 'Validation failed' }),
      });

      await expect(
        apiFetch('api/containers/1/snooze', { method: 'POST', checkOk: true }),
      ).rejects.toThrow('Validation failed');
    });

    it('falls back to defaultError string, function, statusText, or HTTP status on non-JSON errors', async () => {
      (global.fetch as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          json: vi.fn().mockRejectedValue(new Error('not json')),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
          json: vi.fn().mockResolvedValue(null),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          statusText: '',
          json: vi.fn().mockResolvedValue({}),
        });

      await expect(
        apiFetch('api/a', { checkOk: true, defaultError: 'Custom fallback' }),
      ).rejects.toThrow('Custom fallback');

      await expect(
        apiFetch('api/b', {
          checkOk: true,
          defaultError: (res) => `HTTP ${res.status}: ${res.statusText}`,
        }),
      ).rejects.toThrow('HTTP 403: Forbidden');

      await expect(apiFetch('api/c', { checkOk: true })).rejects.toThrow('Bad Gateway');

      await expect(apiFetch('api/d', { checkOk: true })).rejects.toThrow('Server returned HTTP 503');
    });
  });

  describe('resolveProviderIcon', () => {
    const iconMap = {
      docker: 'logos:docker-icon',
      slack: 'logos:slack-icon',
    };

    it('prefers item.configuration.icon over cache and map', () => {
      expect(
        resolveProviderIcon('docker.local', iconMap, 'mdi-default', {
          item: { configuration: { icon: 'custom:icon' } },
          cache: [{ id: 'docker.local', configuration: { icon: 'cached:icon' } }],
        }),
      ).toBe('custom:icon');
    });

    it('resolves icon from cache by id or type.name', () => {
      const cache = [
        { id: 'custom.one', type: 'custom', name: 'one', configuration: { icon: 'mdi:one' } },
        { id: 'other-id', type: 'custom', name: 'two', configuration: { icon: 'mdi:two' } },
      ];
      expect(resolveProviderIcon('custom.one', iconMap, 'mdi-default', { cache })).toBe('mdi:one');
      expect(resolveProviderIcon('custom.two', iconMap, 'mdi-default', { cache })).toBe('mdi:two');
    });

    it('resolves from map with optional case-insensitivity and falls back safely', () => {
      expect(resolveProviderIcon('', iconMap, 'mdi-default')).toBe('mdi-default');
      expect(resolveProviderIcon('docker.main', iconMap, 'mdi-default')).toBe('logos:docker-icon');
      expect(resolveProviderIcon('SLACK.ops', iconMap, 'mdi-default', { caseInsensitive: true })).toBe(
        'logos:slack-icon',
      );
      expect(resolveProviderIcon('SLACK.ops', iconMap, 'mdi-default')).toBe('mdi-default');
      expect(resolveProviderIcon('toString', iconMap, 'mdi-default')).toBe('mdi-default');
    });
  });
});
