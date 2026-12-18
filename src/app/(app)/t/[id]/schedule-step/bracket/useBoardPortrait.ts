/* Source: src/app/(board)/board/[id]/charts/useBoardPortrait.ts @ d96ea36a */
import { useSyncExternalStore } from 'react';

// Viewport breakpoints match the board's portrait-only CSS boundary.
// eslint-disable-next-line no-restricted-syntax
const portraitQuery = '(max-width: 1023px), (min-width: 1024px) and (max-width: 1250px) and (orientation: portrait)';
const portraitMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(portraitQuery) : null;
function subscribePortrait(onChange: () => void) {
  const media = portraitMedia();
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}
const readPortrait = () => portraitMedia()?.matches ?? false;
const serverPortrait = () => false;

export function useBoardPortrait() {
  return useSyncExternalStore(subscribePortrait, readPortrait, serverPortrait);
}
