// @vitest-environment jsdom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeRecovery } from '@/components/ThemeRecovery';
import {
  currentThemePreference,
  setThemePreference,
  subscribeThemePreference,
} from './theme-preference';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function stubSystem(initialDark: boolean) {
  const handlers = new Set<() => void>();
  const query = {
    matches: initialDark,
    addEventListener: (_name: string, handler: () => void) => handlers.add(handler),
    removeEventListener: (_name: string, handler: () => void) => handlers.delete(handler),
  };
  vi.stubGlobal('matchMedia', vi.fn(() => query));
  return {
    handlers,
    switchTo(dark: boolean) {
      query.matches = dark;
      for (const handler of [...handlers]) handler();
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete window.__bocceThemeReady;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ThemeRecovery', () => {
  function mount() {
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(createElement(ThemeRecovery)));
    return () => act(() => root.unmount());
  }

  it.each([
    [null, true, 'dark'],
    ['system', true, 'dark'],
    [null, false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
  ])('record %s with system dark=%s recovers as %s', (saved, systemDark, expected) => {
    if (saved !== null) localStorage.setItem('bocce-theme', saved);
    stubSystem(systemDark);
    const unmount = mount();
    expect(document.documentElement.dataset.theme).toBe(expected);
    unmount();
  });

  it('follows the system while mounted and stops after unmount', () => {
    const system = stubSystem(false);
    const unmount = mount();
    expect(document.documentElement.dataset.theme).toBe('light');
    system.switchTo(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    unmount();
    expect(system.handlers.size).toBe(0);
  });

  it('treats unreadable storage as following the system', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    stubSystem(true);
    const unmount = mount();
    expect(document.documentElement.dataset.theme).toBe('dark');
    unmount();
  });

  it('does nothing when the inline script already ran', () => {
    window.__bocceThemeReady = true;
    document.documentElement.dataset.theme = 'light';
    localStorage.setItem('bocce-theme', 'dark');
    stubSystem(true);
    const unmount = mount();
    expect(document.documentElement.dataset.theme).toBe('light');
    unmount();
  });
});

describe('theme preference store (settings page)', () => {
  it('defaults to system and reads the stored record', () => {
    stubSystem(false);
    expect(currentThemePreference()).toBe('system');
    localStorage.setItem('bocce-theme', 'dark');
    expect(currentThemePreference()).toBe('dark');
    localStorage.setItem('bocce-theme', 'nonsense');
    expect(currentThemePreference()).toBe('system');
  });

  it('writes the preference, applies the resolved theme and tells subscribers', () => {
    stubSystem(true);
    const listener = vi.fn();
    const stop = subscribeThemePreference(listener);
    setThemePreference('light');
    expect(localStorage.getItem('bocce-theme')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(listener).toHaveBeenCalled();
    setThemePreference('system');
    expect(localStorage.getItem('bocce-theme')).toBe('system');
    expect(document.documentElement.dataset.theme).toBe('dark');
    setThemePreference('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    stop();
  });

  it('keeps the choice for this visit when storage refuses the write', () => {
    stubSystem(false);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    setThemePreference('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(currentThemePreference()).toBe('dark');
    vi.restoreAllMocks();
    // A later successful write takes over again.
    setThemePreference('system');
    expect(currentThemePreference()).toBe('system');
  });

  it('reads system when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    expect(currentThemePreference()).toBe('system');
  });
});
