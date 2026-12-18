import { useSyncExternalStore } from 'react';

const WIDE = '(min-width: 40rem)';
const serverWidth = () => false;
const width = () => typeof window.matchMedia === 'function' && window.matchMedia(WIDE).matches;

function subscribe(listener: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

/** SSR 與水合先用手機內容；寬度改變只切換呈現，保留階段／小組選擇。 */
export function useRankWidth() {
  return useSyncExternalStore(subscribe, width, serverWidth);
}
