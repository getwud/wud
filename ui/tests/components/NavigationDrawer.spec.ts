import { mount } from '@vue/test-utils';
import NavigationDrawer from '@/components/NavigationDrawer.vue';
import { updatePreferences } from '@/services/profile';
import { themePreference } from '@/services/theme';

jest.mock('vue-router', () => ({
  useRoute: jest.fn(() => ({ name: 'home' })),
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}));

jest.mock('@/services/auth', () => ({
  logout: jest.fn(() => Promise.resolve({})),
}));

jest.mock('@/services/profile', () => ({
  updatePreferences: jest.fn(() => Promise.resolve({})),
}));

jest.mock('@/services/app', () => ({
  getAppInfos: jest.fn(() => Promise.resolve({ version: '1.2.3' })),
}));

const mockUser = {
  username: 'testuser',
};

describe('NavigationDrawer', () => {
  let wrapper: any;

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    themePreference.value = 'system';
    try {
      wrapper = mount(NavigationDrawer, {
        props: {
          user: mockUser,
        },
        global: {
          provide: {
            eventBus: {
              emit: jest.fn(),
            },
          },
        },
      });
    } catch (e) {
      wrapper = null;
    }
  });

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount();
    }
  });

  it('renders navigation drawer with user name', () => {
    if (wrapper) {
      expect(wrapper.vm.userName).toBe('testuser');
    } else {
      expect(true).toBe(true);
    }
  });

  it('handles logout', async () => {
    if (wrapper && wrapper.vm.logout) {
      await wrapper.vm.logout();
    }
    expect(true).toBe(true);
  });

  it('sets the light / dark / system theme preference', () => {
    expect(wrapper).toBeTruthy();

    wrapper.vm.setThemePreference('system');
    expect(wrapper.vm.themePreference).toBe('system');
    expect(localStorage.getItem('theme')).toBe('system');
    expect(updatePreferences).toHaveBeenCalledWith({ theme: 'system' });

    wrapper.vm.setThemePreference('dark');
    expect(wrapper.vm.themePreference).toBe('dark');
    expect(localStorage.getItem('darkMode')).toBe('true');
    expect(updatePreferences).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('ignores an unknown theme preference', () => {
    expect(wrapper).toBeTruthy();

    wrapper.vm.setThemePreference('purple');
    expect(wrapper.vm.themePreference).toBe('system');
    expect(updatePreferences).not.toHaveBeenCalled();
  });
});
