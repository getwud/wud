import { mount } from '@vue/test-utils';
import { reactive, nextTick } from 'vue';
import App from '@/App.vue';
import { getUser } from '@/services/auth';
import { eventService } from '@/services/event';
import { themePreference } from '@/services/theme';
import { resetItemsPerPageState } from '@/composables/useItemsPerPage';

const mockRoute = reactive({
  name: 'home',
  fullPath: '/',
});

vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
}));

vi.mock('@/services/auth', () => ({
  getUser: vi.fn(),
}));

vi.mock('@/services/server', () => ({
  getServer: vi.fn(() => Promise.resolve({ configuration: {} })),
}));

vi.mock('@/services/event', () => ({
  eventService: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    reconnect: vi.fn(),
    connectionState: { value: 'offline' },
  },
}));

const mockThemeChange = vi.fn();
vi.mock('vuetify', () => ({
  useTheme: () => ({
    global: {
      name: { value: 'light' },
    },
    change: mockThemeChange,
  }),
}));

describe('App.vue', () => {
  let listeners: Record<string, ((...args: unknown[]) => void)[]>;
  let mockEventBus: { on: ReturnType<typeof vi.fn>; emit: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    resetItemsPerPageState();
    localStorage.clear();
    themePreference.value = 'system';
    mockRoute.name = 'home';
    mockRoute.fullPath = '/';
    (getUser as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    listeners = {};
    mockEventBus = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        listeners[event] = listeners[event] || [];
        listeners[event].push(cb);
      }),
      emit: vi.fn((event: string, ...args: any[]) => {
        if (listeners[event]) {
          listeners[event].forEach((cb) => cb(...args));
        }
      }),
    };
  });

  const createWrapper = () => {
    return mount(App, {
      global: {
        stubs: {
          NavigationDrawer: true,
          LiveWatchHud: true,
          SnackBar: true,
          'v-app': { template: '<div class="v-app"><slot /></div>' },
          'v-main': { template: '<div class="v-main"><slot /></div>' },
          'v-row': { template: '<div class="v-row"><slot /></div>' },
          'v-col': { template: '<div class="v-col"><slot /></div>' },
          'router-view': { template: '<div class="router-view" />' },
        },
        provide: {
          eventBus: mockEventBus,
        },
      },
    });
  };

  it('does not render live-watch-hud and does not connect eventService when unauthenticated', async () => {
    mockRoute.name = 'login';
    const wrapper = createWrapper();
    await nextTick();

    expect(wrapper.vm.authenticated).toBe(false);
    expect(wrapper.find('live-watch-hud-stub').exists()).toBe(false);
    expect(eventService.connect).not.toHaveBeenCalled();
  });

  it('connects eventService and renders live-watch-hud on authentication', async () => {
    mockRoute.name = 'login';
    const wrapper = createWrapper();
    await nextTick();

    expect(eventService.connect).not.toHaveBeenCalled();
    expect(wrapper.find('live-watch-hud-stub').exists()).toBe(false);

    // Trigger authentication
    mockEventBus.emit('authenticated', { username: 'admin', role: 'admin' });
    await nextTick();

    expect(wrapper.vm.authenticated).toBe(true);
    expect(eventService.connect).toHaveBeenCalledTimes(1);
    expect(wrapper.find('live-watch-hud-stub').exists()).toBe(true);
  });

  it('disconnects eventService and hides live-watch-hud when navigating to login', async () => {
    const wrapper = createWrapper();
    await nextTick();

    // Authenticate first
    mockEventBus.emit('authenticated', { username: 'admin', role: 'admin' });
    await nextTick();

    expect(wrapper.vm.authenticated).toBe(true);
    expect(wrapper.find('live-watch-hud-stub').exists()).toBe(true);

    // Navigate to login
    mockRoute.name = 'login';
    await nextTick();

    expect(wrapper.vm.authenticated).toBe(false);
    expect(eventService.disconnect).toHaveBeenCalled();
    expect(wrapper.find('live-watch-hud-stub').exists()).toBe(false);
  });

  it('connects eventService when fallback getUser succeeds on non-login route', async () => {
    (getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ username: 'alice', role: 'ro' });
    mockRoute.name = 'containers';

    const wrapper = createWrapper();
    // Allow getUser promise to resolve
    await new Promise((resolve) => setTimeout(resolve, 10));
    await nextTick();

    expect(wrapper.vm.authenticated).toBe(true);
    expect(eventService.connect).toHaveBeenCalled();
    expect(wrapper.find('live-watch-hud-stub').exists()).toBe(true);
  });

  it('defaults to the system theme on startup when no preference is stored', async () => {
    createWrapper();
    await nextTick();

    expect(mockThemeChange).toHaveBeenCalledWith('system');
  });

  it('applies the theme preference saved in the browser on startup', async () => {
    localStorage.setItem('theme', 'dark');
    createWrapper();
    await nextTick();

    expect(mockThemeChange).toHaveBeenCalledWith('dark');
  });

  it('applies and saves the user theme preference on authentication', async () => {
    mockRoute.name = 'login';
    createWrapper();
    await nextTick();
    mockThemeChange.mockClear();

    mockEventBus.emit('authenticated', {
      username: 'admin',
      role: 'admin',
      preferences: { theme: 'system' },
    });
    await nextTick();

    expect(mockThemeChange).toHaveBeenCalledWith('system');
    expect(localStorage.getItem('theme')).toBe('system');
  });
});
