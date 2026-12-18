import { useEffect } from 'react';

/** The browser may deny a screen lock; keep the board usable without it. */
export function useScreenWakeLock() {
  useEffect(() => {
    let disposed = false;
    let requesting = false;
    let lock: WakeLockSentinel | undefined;
    async function acquire() {
      if (disposed || document.hidden || requesting || (lock && !lock.released) || !navigator.wakeLock) return;
      requesting = true;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (disposed || document.hidden) await next.release();
        else lock = next;
      } catch { /* Unsupported, denied or power-saving mode. */ }
      finally { requesting = false; }
    }
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => {});
    };
  }, []);
}
