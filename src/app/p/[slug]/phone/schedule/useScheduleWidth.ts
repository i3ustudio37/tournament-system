import { useSyncExternalStore } from 'react';

const WIDE = '(min-width: 40rem)';
type ScheduleWidth = 0 | 1 | null;
const serverWidth = (): ScheduleWidth => null;
function width(): ScheduleWidth {
  if (typeof window.matchMedia !== 'function') return 0;
  return window.matchMedia(WIDE).matches ? 1 : 0;
}
function subscribe(listener: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

/** Unknown during SSR/hydration: CSS chooses the first-paint rows before JS measures. */
export function useScheduleWidth() {
  return useSyncExternalStore(subscribe, width, serverWidth);
}
