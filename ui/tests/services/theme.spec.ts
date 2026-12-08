import {
  applyThemePreference,
  getStoredThemePreference,
  isThemePreference,
  storeThemePreference,
  themePreference,
} from '@/services/theme';

describe('theme service', () => {
  beforeEach(() => {
    localStorage.clear();
    themePreference.value = 'light';
  });

  describe('isThemePreference', () => {
    it('accepts light, dark and system', () => {
      expect(isThemePreference('light')).toBe(true);
      expect(isThemePreference('dark')).toBe(true);
      expect(isThemePreference('system')).toBe(true);
    });

    it('rejects anything else', () => {
      expect(isThemePreference('purple')).toBe(false);
      expect(isThemePreference(undefined)).toBe(false);
      expect(isThemePreference(true)).toBe(false);
    });
  });

  describe('getStoredThemePreference', () => {
    it('defaults to light', () => {
      expect(getStoredThemePreference()).toBe('light');
    });

    it('returns the saved preference', () => {
      localStorage.setItem('theme', 'system');
      expect(getStoredThemePreference()).toBe('system');
    });

    it('falls back to the legacy darkMode key', () => {
      localStorage.setItem('darkMode', 'true');
      expect(getStoredThemePreference()).toBe('dark');
    });

    it('ignores an invalid saved value', () => {
      localStorage.setItem('theme', 'purple');
      expect(getStoredThemePreference()).toBe('light');
    });
  });

  describe('storeThemePreference', () => {
    it('saves the preference and keeps the legacy key in sync', () => {
      storeThemePreference('dark');
      expect(localStorage.getItem('theme')).toBe('dark');
      expect(localStorage.getItem('darkMode')).toBe('true');

      storeThemePreference('system');
      expect(localStorage.getItem('theme')).toBe('system');
      expect(localStorage.getItem('darkMode')).toBe('false');
    });

    it('updates the shared preference', () => {
      storeThemePreference('system');
      expect(themePreference.value).toBe('system');
    });
  });

  describe('applyThemePreference', () => {
    it('hands the preference to the theme instance', () => {
      const theme = { change: jest.fn() };
      applyThemePreference(theme, 'system');
      expect(theme.change).toHaveBeenCalledWith('system');
    });
  });
});
