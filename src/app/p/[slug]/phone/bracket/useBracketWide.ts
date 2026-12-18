import { useSyncExternalStore } from 'react';

const WIDE = '(min-width: 40rem)';
const serverWide = () => false;
const wide = () => window.matchMedia?.(WIDE).matches ?? false;

function subscribe(listener: () => void) {
  const query = window.matchMedia?.(WIDE);
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
}

/** 伺服器與水合先用手機版；旋轉時保留階段與圖／表偏好。 */
export function useBracketWide() {
  return useSyncExternalStore(subscribe, wide, serverWide);
}
