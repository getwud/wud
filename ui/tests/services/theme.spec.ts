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
    themePreference.value = 'system';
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
    it('defaults to system', () => {
      expect(getStoredThemePreference()).toBe('system');
    });

    it('returns the saved preference', () => {
      localStorage.setItem('theme', 'light');
      expect(getStoredThemePreference()).toBe('light');

      localStorage.setItem('theme', 'dark');
      expect(getStoredThemePreference()).toBe('dark');
    });

    it('falls back to the legacy darkMode key', () => {
      localStorage.setItem('darkMode', 'true');
      expect(getStoredThemePreference()).toBe('dark');
    });

    it('falls back to system when legacy darkMode is false', () => {
      localStorage.setItem('darkMode', 'false');
      expect(getStoredThemePreference()).toBe('system');
    });

    it('ignores an invalid saved value', () => {
      localStorage.setItem('theme', 'purple');
      expect(getStoredThemePreference()).toBe('system');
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
      storeThemePreference('dark');
      expect(themePreference.value).toBe('dark');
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
