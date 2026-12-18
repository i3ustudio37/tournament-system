/** What is applied to the page: `<html data-theme>` is always one of these. */
export type Theme = 'light' | 'dark';

/** What the visitor chose. No record, or anything unreadable, follows the system. */
export type ThemePreference = 'system' | Theme;

export const THEME_STORAGE_KEY = 'bocce-theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function resolveThemePreference(value: string | null | undefined): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** `systemDark` only matters when the preference is `system`. */
export function resolveTheme(value: string | null | undefined, systemDark = false): Theme {
  const preference = resolveThemePreference(value);

  if (preference === 'system') return systemDark ? 'dark' : 'light';

  return preference;
}

/** The part of `MediaQueryList` that theme syncing reads. */
export interface ThemeMediaQuery {
  matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

/** The slice of `window` that theme syncing needs; injectable for tests. */
export interface ThemeEnvironment {
  root: { dataset: { theme?: string } };
  storage: Pick<Storage, 'getItem'> | null;
  matchMedia: ((query: string) => ThemeMediaQuery) | null;
}

export function browserThemeEnvironment(): ThemeEnvironment {
  let storage: Storage | null = null;

  try {
    storage = window.localStorage;
  } catch {
    // Blocked storage behaves like an empty one.
  }

  return {
    root: document.documentElement,
    storage,
    matchMedia: typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null,
  };
}

export function systemPrefersDark(environment: Pick<ThemeEnvironment, 'matchMedia'>): boolean {
  try {
    return environment.matchMedia?.(DARK_QUERY).matches === true;
  } catch {
    return false;
  }
}

export function readThemePreference(storage: ThemeEnvironment['storage']): ThemePreference {
  try {
    return resolveThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

/**
 * Applies the saved preference to `<html>` and, while the preference is
 * `system`, follows the device when it switches between light and dark.
 * Returns the cleanup. The inline script in the root layout does the same
 * work before first paint; this is the copy for pages where that script did
 * not run (see `ThemeRecovery`).
 */
export function startThemeSync(environment: ThemeEnvironment): () => void {
  const apply = () => {
    environment.root.dataset.theme = resolveTheme(
      readThemePreference(environment.storage),
      systemPrefersDark(environment),
    );
  };

  apply();

  let query: ThemeMediaQuery | null = null;

  try {
    query = environment.matchMedia?.(DARK_QUERY) ?? null;
  } catch {
    // No media query support: the theme stays where apply() put it.
  }

  query?.addEventListener('change', apply);

  return () => query?.removeEventListener('change', apply);
}
