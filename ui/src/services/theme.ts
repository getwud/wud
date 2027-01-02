import { ref } from 'vue';
import type { ThemePreference } from '@/types';

export type { ThemePreference };

export const THEME_PREFERENCES: ThemePreference[] = ['light', 'dark', 'system'];

const STORAGE_KEY = 'theme';
const LEGACY_STORAGE_KEY = 'darkMode';

/**
 * Current theme preference, shared by every view that shows or changes it
 * (side menu, profile page), so a change in one is reflected live in the others.
 */
export const themePreference = ref<ThemePreference>('system');

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as string[]).includes(value);
}

/**
 * Theme preference saved in this browser.
 * Falls back to the legacy boolean `darkMode` key, then to system.
 */
export function getStoredThemePreference(): ThemePreference {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (isThemePreference(stored)) {
    return stored;
  }
  return localStorage.getItem(LEGACY_STORAGE_KEY) === 'true' ? 'dark' : 'system';
}

/**
 * Save the theme preference in this browser and update the shared preference.
 * The legacy `darkMode` key is kept in sync for older versions.
 */
export function storeThemePreference(preference: ThemePreference): void {
  localStorage.setItem(STORAGE_KEY, preference);
  localStorage.setItem(LEGACY_STORAGE_KEY, String(preference === 'dark'));
  themePreference.value = preference;
}

/**
 * Apply a theme preference to a Vuetify theme instance.
 * 'system' lets Vuetify follow the OS color scheme, live.
 */
export function applyThemePreference(
  theme: { change: (name: string) => void },
  preference: ThemePreference,
): void {
  theme.change(preference);
}
