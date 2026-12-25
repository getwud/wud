import { registerServiceWorker } from '@/registerServiceWorker';

describe('registerServiceWorker', () => {
  const originalBasePath = (window as any).__WUD_BASE_PATH__;

  afterEach(() => {
    (window as any).__WUD_BASE_PATH__ = originalBasePath;
    vi.restoreAllMocks();
  });

  it('does not register service worker outside production mode', () => {
    const addEventListenerSpy = vi.spyOn(window, 'addEventListener');
    registerServiceWorker();
    expect(addEventListenerSpy).not.toHaveBeenCalledWith('load', expect.any(Function));
  });
});
