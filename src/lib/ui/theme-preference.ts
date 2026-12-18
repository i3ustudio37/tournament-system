import {
  THEME_STORAGE_KEY,
  browserThemeEnvironment,
  readThemePreference,
  resolveTheme,
  systemPrefersDark,
  type ThemePreference,
} from './theme';

/**
 * The visitor's light / dark / system choice as a store for the settings page.
 *
 * `localStorage` (`bocce-theme`) is the one source, shared with the header's
 * `ThemeToggle` and the inline script in the root layout. When the browser
 * refuses the write, the choice is kept in memory so this visit still shows
 * and applies it; the next visit then follows the system again.
 */
const listeners = new Set<() => void>();
let unsaved: ThemePreference | null = null;

function notify() {
  for (const listener of listeners) listener();
}

export function currentThemePreference(): ThemePreference {
  if (unsaved !== null) return unsaved;

  return readThemePreference(browserThemeEnvironment().storage);
}

export function setThemePreference(preference: ThemePreference): void {
  const environment = browserThemeEnvironment();

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    unsaved = null;
  } catch {
    unsaved = preference;
  }

  environment.root.dataset.theme = resolveTheme(preference, systemPrefersDark(environment));
  notify();
}

export function subscribeThemePreference(listener: () => void): () => void {
  listeners.add(listener);
  // The header toggle writes `data-theme` and storage without telling this store.
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('storage', listener);

  return () => {
    listeners.delete(listener);
    observer.disconnect();
    window.removeEventListener('storage', listener);
  };
}

export function serverThemePreference(): ThemePreference {
  return 'system';
}
