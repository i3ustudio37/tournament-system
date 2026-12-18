import { useSyncExternalStore } from 'react';

import {
  publicRoundRobinViewStorageKey,
  readRoundRobinView,
  writeRoundRobinView,
  type PublicRoundRobinStoredView,
} from '@/lib/public/bracket-view';

/**
 * The visitor's 圖／表／列表 (or, from 64rem, 圖＋表) choice, shared by every round-robin group on the
 * board so switching one switches them all.
 *
 * localStorage keeps it across reloads. Where storage cannot be read the
 * groups open on their defaults; where a write is refused the choice still
 * applies on this page, kept in memory, and the next load opens on the
 * defaults again.
 */
const listeners = new Set<() => void>();
const unsaved = new Map<string, PublicRoundRobinStoredView>();

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function writeStoredRoundRobinView(basePath: string, view: PublicRoundRobinStoredView) {
  const key = publicRoundRobinViewStorageKey(basePath);

  if (writeRoundRobinView(storage(), key, view)) unsaved.delete(key);
  else unsaved.set(key, view);
  for (const listener of listeners) listener();
}

/** The remembered view, unchecked against the group; null on the server and before hydration. */
export function useStoredRoundRobinView(basePath: string): PublicRoundRobinStoredView | null {
  const key = publicRoundRobinViewStorageKey(basePath);

  return useSyncExternalStore(
    subscribe,
    () => unsaved.get(key) ?? readRoundRobinView(storage(), key),
    () => null,
  );
}
