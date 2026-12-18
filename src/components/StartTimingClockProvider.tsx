'use client';

import { createContext, useEffect, type ReactNode } from 'react';
import { observeServerTime } from '@/lib/ui/server-clock';

export const StartTimingClockContext = createContext<number | null>(null);

export function StartTimingClockProvider({ renderedAt, children }: {
  renderedAt: string;
  children: ReactNode;
}) {
  const parsed = Date.parse(renderedAt);
  const renderedAtMs = Number.isFinite(parsed) ? parsed : null;
  useEffect(() => {
    if (renderedAtMs !== null) observeServerTime(renderedAtMs);
  }, [renderedAtMs]);
  return <StartTimingClockContext.Provider value={renderedAtMs}>{children}</StartTimingClockContext.Provider>;
}
