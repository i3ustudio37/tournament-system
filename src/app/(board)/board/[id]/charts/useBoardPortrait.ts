import { useSyncExternalStore } from 'react';

// Viewport breakpoints match the board's portrait-only CSS boundary.
// eslint-disable-next-line no-restricted-syntax
const portraitQuery = '(max-width: 1023px), (min-width: 1024px) and (max-width: 1250px) and (orientation: portrait)';
// Match the narrow layout's viewport rule in charts.module.css.
// eslint-disable-next-line no-restricted-syntax
const narrowQuery = '(max-width: 1023px)';

function boardMedia(query: string) {
  const getMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
  return {
    subscribe(onChange: () => void) {
      const media = getMedia();
      media?.addEventListener('change', onChange);
      return () => media?.removeEventListener('change', onChange);
    },
    read: () => getMedia()?.matches ?? false,
  };
}

const portrait = boardMedia(portraitQuery);
const narrow = boardMedia(narrowQuery);
const serverMedia = () => false;

export function useBoardPortrait() {
  return useSyncExternalStore(portrait.subscribe, portrait.read, serverMedia);
}

export function useNarrowBoard() {
  return useSyncExternalStore(narrow.subscribe, narrow.read, serverMedia);
}
