'use client';

import { useSyncExternalStore } from 'react';
import { IconButton } from '@/ds';
import { resolveTheme } from '@/lib/ui/theme';

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  return () => observer.disconnect();
}

function getTheme() {
  return resolveTheme(document.documentElement.dataset.theme);
}

function getServerTheme() {
  return resolveTheme('light');
}

export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribe, getTheme, getServerTheme);

  function toggleTheme() {
    const nextTheme = getTheme() === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = nextTheme;
    try {
      localStorage.setItem('bocce-theme', nextTheme);
    } catch {
      // The in-page choice still works when browser storage is unavailable.
    }
  }

  return (
    <IconButton
      type="button"
      icon={theme === 'light' ? 'moon' : 'sun'}
      aria-label={theme === 'light' ? '切換為深色模式' : '切換為淺色模式'}
      variant="ghost"
      size="sm"
      onClick={toggleTheme}
    />
  );
}
