'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

/**
 * `LiveStatus` is the only code on the page that knows whether the HTTP link to
 * the server is up, and the page mounts exactly one of it. The phone header
 * reads that fact from here instead of running a second poll.
 */
interface LiveShare {
  offline: boolean;
  setOffline: (offline: boolean) => void;
  pause: LivePause;
  setPause: (pause: LivePause) => void;
}

interface LivePause {
  paused: boolean;
  resume: () => void;
}

const DEFAULT_PAUSE: LivePause = { paused: false, resume: () => {} };
const LiveShareContext = createContext<LiveShare | null>(null);

export function PhoneLiveProvider({ children }: { children?: ReactNode }) {
  const [offline, setOffline] = useState(false);
  const [pause, setPause] = useState(DEFAULT_PAUSE);
  const value = useMemo(() => ({ offline, setOffline, pause, setPause }), [offline, pause]);

  return <LiveShareContext.Provider value={value}>{children}</LiveShareContext.Provider>;
}

/** Called by `LiveStatus`; a no-op where there is no provider (organizer preview). */
export function usePublishOffline(offline: boolean): void {
  const setOffline = useContext(LiveShareContext)?.setOffline;

  useEffect(() => {
    setOffline?.(offline);
  }, [setOffline, offline]);
}

export function useLiveOffline(): boolean {
  return useContext(LiveShareContext)?.offline ?? false;
}

export function usePublishPause(paused: boolean, resume: () => void): void {
  const setPause = useContext(LiveShareContext)?.setPause;

  useEffect(() => {
    setPause?.({ paused, resume });
  }, [setPause, paused, resume]);
}

export function useLivePause(): LivePause {
  return useContext(LiveShareContext)?.pause ?? DEFAULT_PAUSE;
}
