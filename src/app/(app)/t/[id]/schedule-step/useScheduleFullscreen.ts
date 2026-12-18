import { useSyncExternalStore, type RefObject } from 'react';

function subscribe(onChange: () => void) {
  document.addEventListener('fullscreenchange', onChange);
  return () => document.removeEventListener('fullscreenchange', onChange);
}

const unavailable = () => 'unavailable' as const;

export function useScheduleFullscreen(section: RefObject<HTMLElement | null>) {
  const state = useSyncExternalStore(subscribe, () => {
    if (!document.fullscreenEnabled || typeof document.exitFullscreen !== 'function' ||
      typeof HTMLElement.prototype.requestFullscreen !== 'function') return 'unavailable';
    return document.fullscreenElement && document.fullscreenElement === section.current ? 'active' : 'available';
  }, unavailable);

  return {
    supported: state !== 'unavailable',
    active: state === 'active',
    async toggle() {
      const element = section.current;
      if (!element || state === 'unavailable') return;
      try {
        if (document.fullscreenElement === element) await document.exitFullscreen();
        else await element.requestFullscreen();
      } catch {
        // The browser may deny the request. Fullscreen state follows the actual transition.
      }
    },
  };
}
