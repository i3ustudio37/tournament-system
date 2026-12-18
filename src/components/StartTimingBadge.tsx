'use client';

import { useCallback, useContext, useSyncExternalStore } from 'react';
import { inOverdueWindow, type OverdueWindow, type StartTiming } from '@/lib/ui/start-timing';
import { getServerNow, subscribeOverdueWindow } from '@/lib/ui/server-clock';
import { StartTimingClockContext } from './StartTimingClockProvider';
import { StatusBadge } from './StatusBadge';

export interface StartTimingBadgeProps {
  timing: StartTiming;
  overdueWindow: OverdueWindow | null;
}

function TimingLabel({ timing }: { timing: StartTiming }) {
  return timing === null ? null : <span data-start-timing><StatusBadge status={timing} /></span>;
}

function OverdueBadge({ window, renderedAt }: { window: OverdueWindow; renderedAt: number }) {
  const subscribe = useCallback((notify: () => void) => subscribeOverdueWindow(window, notify), [window]);
  const getSnapshot = useCallback(() => getServerNow() ?? renderedAt, [renderedAt]);
  const getServerSnapshot = useCallback(() => renderedAt, [renderedAt]);
  const now = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return <TimingLabel timing={inOverdueWindow(window, now) ? 'overdue' : null} />;
}

export function StartTimingBadge({ timing, overdueWindow }: StartTimingBadgeProps) {
  const renderedAt = useContext(StartTimingClockContext);
  // Invalid readAt retains P1's static timing and never subscribes to a clock.
  return overdueWindow === null || renderedAt === null
    ? <TimingLabel timing={timing} />
    : <OverdueBadge window={overdueWindow} renderedAt={renderedAt} />;
}
