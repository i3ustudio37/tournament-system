'use client';

import type { OverdueWindow } from './start-timing';

const HOUR_MS = 3_600_000;
// This module belongs to one document (including bfcache restores). A full
// navigation creates a new module instance and a new performance time origin.
let lowerBoundBase: number | null = null;
let snapshot: number | null = null;
let timeout: ReturnType<typeof setTimeout> | null = null;
const subscribers = new Set<{ after: number; before: number; notify: () => void }>();

/** Cached between notifications, as required by useSyncExternalStore. */
export function getServerNow(): number | null {
  return snapshot;
}

function recalculate(broadcast: boolean) {
  if (timeout !== null) clearTimeout(timeout);
  timeout = null;
  const previous = snapshot;
  snapshot = lowerBoundBase === null ? null : lowerBoundBase + performance.now();
  let boundary = Infinity;
  for (const { after, before, notify } of subscribers) {
    // Subscription changes need no broadcast when every displayed label stays
    // the same. Still notify a crossed boundary during a long mounting batch.
    const wasOverdue = previous !== null && previous > after && previous < before;
    const overdue = snapshot !== null && snapshot > after && snapshot < before;
    if (broadcast || wasOverdue !== overdue) notify();
    if (snapshot !== null) {
      if (after >= snapshot) boundary = Math.min(boundary, after);
      if (before > snapshot) boundary = Math.min(boundary, before);
    }
  }
  if (snapshot === null || subscribers.size === 0) return;
  if (Number.isFinite(boundary)) {
    timeout = setTimeout(publish, Math.min(HOUR_MS, Math.max(0, boundary - snapshot) + 1_000));
  }
}

function publish() { recalculate(true); }

/** Each server render supplies another lower bound; older bounds cannot win. */
export function observeServerTime(renderedAtMs: number) {
  const base = renderedAtMs - performance.now();
  lowerBoundBase = lowerBoundBase === null ? base : Math.max(lowerBoundBase, base);
  publish();
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') publish();
}

export function subscribeOverdueWindow(window: OverdueWindow, notify: () => void) {
  const subscriber = { after: Date.parse(window.after), before: Date.parse(window.before), notify };
  subscribers.add(subscriber);
  if (subscribers.size === 1) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    globalThis.window.addEventListener('pageshow', publish);
  }
  recalculate(false);
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      if (timeout !== null) clearTimeout(timeout);
      timeout = null;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      globalThis.window.removeEventListener('pageshow', publish);
    } else {
      recalculate(false);
    }
  };
}
