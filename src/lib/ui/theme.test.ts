import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from '@/ds';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  resolveTheme,
  resolveThemePreference,
  startThemeSync,
  type ThemeEnvironment,
} from './theme';

vi.mock('@/ds', () => ({
  IconButton: vi.fn((props) => createElement('button', {
    'aria-label': props['aria-label'],
    'data-icon': props.icon,
  })),
}));

const layout = readFileSync(new URL('../../app/layout.tsx', import.meta.url), 'utf8');
const script = layout.match(/THEME_INIT_SCRIPT = `([\s\S]*?)`/)?.[1];

/** A device whose light / dark setting can be flipped while the page is open. */
function fakeSystem(dark: boolean) {
  const handlers = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_name: string, handler: () => void) => handlers.add(handler),
    removeEventListener: (_name: string, handler: () => void) => handlers.delete(handler),
  };
  return {
    query,
    handlers,
    matchMedia: vi.fn((text: string) => {
      expect(text).toBe('(prefers-color-scheme: dark)');
      return query;
    }),
    switchTo(next: boolean) {
      query.matches = next;
      for (const handler of [...handlers]) handler();
    },
  };
}

function startPage(savedTheme: string | null, storageUnavailable = false, systemDark = false) {
  const root = { dataset: { theme: 'light' } };
  const events = new Map<string, () => void>();
  const system = fakeSystem(systemDark);
  const storage = {
    getItem: vi.fn((key: string) => {
      expect(key).toBe('bocce-theme');
      if (storageUnavailable) throw new Error('Storage unavailable');
      return savedTheme;
    }),
    setItem: vi.fn(),
  };
  expect(script).toBeDefined();
  runInNewContext(script!, {
    document: { documentElement: root },
    localStorage: storage,
    window: {
      matchMedia: system.matchMedia,
      addEventListener: (name: string, handler: () => void) => events.set(name, handler),
    },
  });
  return { root, events, storage, system };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('theme initialization and printing', () => {
  it.each([
    [null, false, 'light'],
    ['light', false, 'light'],
    ['dark', false, 'dark'],
    ['system', false, 'light'],
    ['', false, 'light'],
    ['sepia', false, 'light'],
    // No record, system, or anything unreadable follows the device.
    [null, true, 'dark'],
    ['system', true, 'dark'],
    ['', true, 'dark'],
    ['sepia', true, 'dark'],
    // An explicit choice ignores the device.
    ['light', true, 'light'],
    ['dark', false, 'dark'],
  ])('loads saved theme %s with system dark=%s as %s before hydration', (saved, systemDark, expected) => {
    expect(startPage(saved, false, systemDark).root.dataset.theme).toBe(expected);
    expect(resolveTheme(saved, systemDark)).toBe(expected);
  });

  it('follows the system when storage cannot be read', () => {
    expect(startPage('dark', true).root.dataset.theme).toBe('light');
    expect(startPage('dark', true, true).root.dataset.theme).toBe('dark');
    expect(resolveTheme(undefined)).toBe('light');
    expect(resolveTheme(undefined, true)).toBe('dark');
  });

  it('resolves the stored preference to system, light or dark', () => {
    expect(resolveThemePreference(null)).toBe('system');
    expect(resolveThemePreference('system')).toBe('system');
    expect(resolveThemePreference('light')).toBe('light');
    expect(resolveThemePreference('dark')).toBe('dark');
    expect(resolveThemePreference('x')).toBe('system');
  });

  it.each([
    [null, true, 'dark'],
    ['system', true, 'dark'],
    [null, false, 'light'],
  ])('with record %s follows a system switch (dark=%s first)', (saved, systemDark, first) => {
    const page = startPage(saved, false, systemDark);
    expect(page.root.dataset.theme).toBe(first);
    page.system.switchTo(!systemDark);
    expect(page.root.dataset.theme).toBe(systemDark ? 'light' : 'dark');
    page.system.switchTo(systemDark);
    expect(page.root.dataset.theme).toBe(first);
  });

  it.each(['light', 'dark'])('keeps an explicit %s choice when the system switches', (saved) => {
    const page = startPage(saved, false, saved === 'dark');
    page.system.switchTo(saved !== 'dark');
    expect(page.root.dataset.theme).toBe(saved);
    page.system.switchTo(saved === 'dark');
    expect(page.root.dataset.theme).toBe(saved);
  });

  it('still prints light and restores the followed system theme afterwards', () => {
    const page = startPage(null, false, true);
    page.events.get('beforeprint')?.();
    expect(page.root.dataset.theme).toBe('light');
    // A system switch during printing must not repaint the paper.
    page.system.switchTo(false);
    expect(page.root.dataset.theme).toBe('light');
    page.events.get('afterprint')?.();
    expect(page.root.dataset.theme).toBe('light');
    page.system.switchTo(true);
    expect(page.root.dataset.theme).toBe('dark');
  });

  it('survives a browser without matchMedia', () => {
    const root = { dataset: { theme: 'light' } };
    runInNewContext(script!, {
      document: { documentElement: root },
      localStorage: { getItem: () => 'dark' },
      window: { addEventListener: () => undefined },
    });
    expect(root.dataset.theme).toBe('dark');
  });

  it.each(['light', 'dark'])('prints light and restores the %s screen without saving', (theme) => {
    const page = startPage(theme);
    page.events.get('beforeprint')?.();
    expect(page.root.dataset.theme).toBe('light');
    // Repeated print preparation must not overwrite the original screen theme.
    page.events.get('beforeprint')?.();
    page.events.get('afterprint')?.();
    expect(page.root.dataset.theme).toBe(theme);
    page.events.get('afterprint')?.();
    expect(page.root.dataset.theme).toBe(theme);
    expect(page.storage.setItem).not.toHaveBeenCalled();
  });
});

describe('ThemeToggle', () => {
  function renderToggle() {
    const markup = renderToStaticMarkup(createElement(ThemeToggle));
    const props = vi.mocked(IconButton).mock.lastCall?.[0];
    expect(props).toBeDefined();
    expect(props?.variant).toBe('ghost');
    expect(props?.size).toBe('sm');
    expect(props?.type).toBe('button');
    expect(markup).toContain('切換為深色模式');
    expect(markup).toContain('moon');
    return () => Reflect.apply(props!.onClick!, undefined, []);
  }

  it('renders a stable light snapshot without browser globals', () => {
    renderToggle();
  });

  it.each(['light', 'dark'])('toggles the actual %s document theme and persists it', (theme) => {
    const root = { dataset: { theme } };
    const setItem = vi.fn();
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('localStorage', { setItem });
    const click = renderToggle();
    const expected = theme === 'light' ? 'dark' : 'light';
    click();
    expect(root.dataset.theme).toBe(expected);
    expect(setItem).toHaveBeenLastCalledWith('bocce-theme', expected);
    click();
    expect(root.dataset.theme).toBe(theme);
    expect(setItem).toHaveBeenLastCalledWith('bocce-theme', theme);
  });

  it('from following a dark system, one click sets the opposite explicit value', () => {
    // No record: the page follows the system and `data-theme` is the resolved dark.
    const root = { dataset: { theme: 'dark' } };
    const setItem = vi.fn();
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('localStorage', { setItem });
    const click = renderToggle();
    click();
    expect(root.dataset.theme).toBe('light');
    expect(setItem).toHaveBeenLastCalledWith('bocce-theme', 'light');
  });

  it('still changes the visible theme when storage cannot be written', () => {
    const root = { dataset: { theme: 'light' } };
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('Storage unavailable'); } });
    expect(renderToggle()).not.toThrow();
    expect(root.dataset.theme).toBe('dark');
  });
});

describe('startThemeSync (pages where the inline script did not run)', () => {
  function environment(saved: string | null | 'throws', systemDark: boolean) {
    const system = fakeSystem(systemDark);
    const root = { dataset: {} as { theme?: string } };
    const env: ThemeEnvironment = {
      root,
      storage: { getItem: () => {
        if (saved === 'throws') throw new Error('Storage unavailable');
        return saved;
      } },
      matchMedia: system.matchMedia,
    };
    return { env, root, system };
  }

  it.each([
    [null, true, 'dark'],
    ['system', true, 'dark'],
    ['throws', true, 'dark'],
    [null, false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
  ] as const)('record %s with system dark=%s applies %s', (saved, systemDark, expected) => {
    const { env, root } = environment(saved, systemDark);
    startThemeSync(env);
    expect(root.dataset.theme).toBe(expected);
  });

  it('follows the system until cleaned up', () => {
    const { env, root, system } = environment(null, false);
    const stop = startThemeSync(env);
    system.switchTo(true);
    expect(root.dataset.theme).toBe('dark');
    stop();
    expect(system.handlers.size).toBe(0);
    system.switchTo(false);
    expect(root.dataset.theme).toBe('dark');
  });
});
