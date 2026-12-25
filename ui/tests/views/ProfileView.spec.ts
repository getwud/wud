import { flushPromises, mount } from '@vue/test-utils';
import ProfileView from '@/views/ProfileView.vue';
import * as profileService from '@/services/profile';
import { storeThemePreference, themePreference } from '@/services/theme';

vi.mock('@/services/profile', () => ({
  getProfile: vi.fn(),
  updatePreferences: vi.fn(),
  updatePassword: vi.fn(),
  revokeOtherSessions: vi.fn(),
  listTokens: vi.fn(),
  createToken: vi.fn(),
  deleteToken: vi.fn(),
}));

const mockProfile: any = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  provider: 'local',
  preferences: { theme: 'dark' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

const mockTokens: any[] = [
  {
    id: 'tok1',
    name: 'Home Assistant',
    scopes: ['read', 'write'],
    expiresAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

describe('ProfileView.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    themePreference.value = 'system';
    (profileService.getProfile as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockProfile });
    (profileService.listTokens as ReturnType<typeof vi.fn>).mockResolvedValue([...mockTokens]);
    (profileService.updatePreferences as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockProfile });
    (profileService.updatePassword as ReturnType<typeof vi.fn>).mockResolvedValue({ message: 'Success' });
    (profileService.revokeOtherSessions as ReturnType<typeof vi.fn>).mockResolvedValue({
      message: 'Other sessions revoked successfully',
      revokedCount: 2,
    });
    (profileService.createToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      token: { id: 'tok2', name: 'CI', scopes: ['read'] },
      rawSecret: 'wud_secret123',
    });
    (profileService.deleteToken as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  it('loads profile and tokens on mount', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;
    await vm.loadProfileData();

    expect(vm.profile.username).toBe('admin');
    expect(vm.tokens).toHaveLength(1);
    expect(vm.selectedTheme).toBe('dark');
  });

  it('updates theme preferences', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;

    await vm.onThemeChange('light');
    expect(profileService.updatePreferences).toHaveBeenCalledWith({ theme: 'light' });
  });

  it('saves the system theme preference', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;
    await flushPromises(); // let the initial profile load finish first

    await vm.onThemeChange('system');
    expect(profileService.updatePreferences).toHaveBeenCalledWith({ theme: 'system' });
    expect(localStorage.getItem('theme')).toBe('system');
  });

  it('shows the system theme preference from the profile', async () => {
    (profileService.getProfile as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockProfile,
      preferences: { theme: 'system' },
    });
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;
    await vm.loadProfileData();

    expect(vm.selectedTheme).toBe('system');
  });

  it('applies and saves the profile theme preference when loading', async () => {
    (profileService.getProfile as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockProfile,
      preferences: { theme: 'system' },
    });
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;
    await vm.loadProfileData();

    expect(themePreference.value).toBe('system');
    expect(localStorage.getItem('theme')).toBe('system');
  });

  it('reflects a theme change made elsewhere (side menu) live', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;
    await vm.loadProfileData();
    expect(vm.selectedTheme).toBe('dark');

    storeThemePreference('system');
    expect(vm.selectedTheme).toBe('system');
  });

  it('submits password change', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;

    vm.currentPassword = 'oldPassword';
    vm.newPassword = 'newPassword123';
    vm.confirmPassword = 'newPassword123';

    await vm.submitPasswordChange();
    expect(profileService.updatePassword).toHaveBeenCalledWith('oldPassword', 'newPassword123');
  });

  it('submits password change with revokeTokens enabled and reloads tokens', async () => {
    (profileService.listTokens as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;

    vm.currentPassword = 'oldPassword';
    vm.newPassword = 'newPassword123';
    vm.confirmPassword = 'newPassword123';
    vm.revokeTokensOnPasswordChange = true;

    await vm.submitPasswordChange();
    expect(profileService.updatePassword).toHaveBeenCalledWith(
      'oldPassword',
      'newPassword123',
      { revokeTokens: true },
    );
    expect(vm.revokeTokensOnPasswordChange).toBe(false);
    expect(profileService.listTokens).toHaveBeenCalled();
  });

  it('signs out other active sessions and closes dialog', async () => {
    const emit = vi.fn();
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit },
        },
      },
    });
    const vm = wrapper.vm as any;

    vm.revokeSessionsDialog = true;
    await vm.submitRevokeOtherSessions();

    expect(profileService.revokeOtherSessions).toHaveBeenCalled();
    expect(vm.revokeSessionsDialog).toBe(false);
    expect(emit).toHaveBeenCalledWith('notify', 'Signed out 2 other sessions', 'success');
  });

  it('creates API token and displays secret dialog', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;

    vm.openCreateTokenDialog();
    expect(vm.createTokenDialog).toBe(true);

    vm.newToken = { name: 'CI Token', scopes: ['read'], expiration: 'never' };
    await vm.submitCreateToken();

    expect(profileService.createToken).toHaveBeenCalledWith({
      name: 'CI Token',
      scopes: ['read'],
      expiresAt: null,
    });
    expect(vm.createTokenDialog).toBe(false);
    expect(vm.showSecretDialog).toBe(true);
    expect(vm.generatedSecret).toBe('wud_secret123');
  });

  it('revokes an API token', async () => {
    const wrapper = mount(ProfileView, {
      global: {
        provide: {
          eventBus: { emit: vi.fn() },
        },
      },
    });
    const vm = wrapper.vm as any;

    vm.openDeleteTokenDialog(mockTokens[0]);
    expect(vm.deleteTokenDialog).toBe(true);

    await vm.submitDeleteToken();
    expect(profileService.deleteToken).toHaveBeenCalledWith('tok1');
    expect(vm.deleteTokenDialog).toBe(false);
  });
});
