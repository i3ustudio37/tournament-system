import { useSyncExternalStore } from 'react';

/** iPad on iPadOS 13+ identifies as a Mac, so only iPhone (and iPod touch) count. */
export function isIphoneUserAgent(userAgent: string): boolean {
  return /iPhone|iPod/.test(userAgent);
}

const NEVER = () => () => {};

/** False on the server and during hydration; the settings layer only mounts afterwards. */
export function useIsIphone(): boolean {
  return useSyncExternalStore(NEVER, () => isIphoneUserAgent(window.navigator.userAgent), () => false);
}

/** False on the server and during hydration, true afterwards (no effect, no extra render pass). */
export function useHydrated(): boolean {
  return useSyncExternalStore(NEVER, () => true, () => false);
}

/**
 * "Now" for relative wording such as 「更新於 …」. The server and the hydration
 * pass use the time the data was read, so the HTML matches; afterwards it is
 * the device clock, to the minute.
 */
export function useClientNow(readAt: string): Date {
  const minute = useSyncExternalStore(NEVER, () => Math.floor(Date.now() / 60_000), () => null);

  return minute === null ? new Date(readAt) : new Date(minute * 60_000);
}

/**
 * The device clock in whole seconds, for judging things that expire (the 24-hour
 * announcement card). The server and the hydration pass use the time the data was
 * read, so the HTML matches; afterwards every render re-reads the clock, so a new
 * snapshot is judged at the time it arrives. No timer: a card that expires between
 * two refreshes goes away at the next one.
 */
export function useClientNowMs(readAt: string): number {
  const second = useSyncExternalStore(NEVER, () => Math.ceil(Date.now() / 1000), () => null);

  return second === null ? Date.parse(readAt) : second * 1000;
}
