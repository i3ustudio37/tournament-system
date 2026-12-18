'use client';

import { createContext, Suspense, use, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/ds';

export type RulesContent =
  | { status: 'absent' | 'failed' }
  | { status: 'available'; desktop: ReactNode; phone: ReactNode };

export interface RulesStream {
  initial: Promise<RulesContent>;
  retryRulesAction: () => Promise<RulesContent>;
}

export const RulesStreamContext = createContext<{ read: Promise<RulesContent>; absent: boolean } | null>(null);
const RetryRulesContext = createContext<(() => void) | null>(null);

export function PublicRulesStream({ stream, children }: { stream: RulesStream; children: ReactNode }) {
  const { initial, retryRulesAction } = stream;
  const [attempt, setAttempt] = useState({ initial, read: initial, absent: false });
  const { initial: previousInitial, read } = attempt;

  useEffect(() => {
    let active = true;
    void read.then(({ status }) => {
      if (!active || status === 'failed') return;
      const absent = status === 'absent';
      setAttempt((current) => current.read === read && current.absent !== absent
        ? { ...current, absent } : current);
    }, () => {});
    return () => { active = false; };
  }, [read]);

  useEffect(() => {
    if (previousInitial === initial) return;

    // A scoreboard refresh can arrive while the first read or a retry is in progress.
    // Keep its own deadline and let the spectator decide when to retry a failure.
    let active = true;
    void Promise.all([read, initial]).then(([shown, fresh]) => {
      if (!active) return;
      setAttempt((current) => {
        if (current.initial !== previousInitial || current.read !== read) return current;
        if (shown.status === 'failed' || fresh.status === 'failed') return { ...current, initial };
        // Publish the availability together with the new read to avoid reinserting a hidden tab.
        return { initial, read: initial, absent: fresh.status === 'absent' };
      });
    }, () => {});
    return () => { active = false; };
  }, [previousInitial, initial, read]);

  function retry() {
    const read = retryRulesAction().catch((): RulesContent => ({ status: 'failed' }));
    setAttempt((current) => ({ ...current, initial, read }));
  }

  return (
    <RulesStreamContext.Provider value={attempt}>
      <RetryRulesContext.Provider value={retry}>{children}</RetryRulesContext.Provider>
    </RulesStreamContext.Provider>
  );
}

export function RulesStreamPanel({ layout }: { layout: 'desktop' | 'phone' }) {
  const source = use(RulesStreamContext);
  if (source === null) return null;

  return (
    <Suspense fallback={<p role="status">載入競賽規程中</p>}>
      <RulesResult read={source.read} layout={layout} />
    </Suspense>
  );
}

function RulesResult({ read, layout }: {
  read: Promise<RulesContent>;
  layout: 'desktop' | 'phone';
}) {
  const retry = use(RetryRulesContext);
  const result = use(read);
  const { status } = result;

  if (status === 'available') return result[layout];
  if (status === 'absent') return null;

  return (
    <div>
      <p role="status">無法載入競賽規程</p>
      <Button type="button" variant="secondary" size="sm" onClick={retry ?? undefined}>重試</Button>
    </div>
  );
}
