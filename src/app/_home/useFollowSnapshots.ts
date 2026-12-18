'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createFollowReader, type FollowLive } from '@/lib/public/follow-reader';
import { joinTournament } from '@/lib/public/follows';
import { updateFollows, useFollows } from '../p/[slug]/follow-store';

export function useFollowSnapshots() {
  const state = useFollows();
  const [live, setLive] = useState<Record<string, FollowLive>>({});
  const reader = useMemo(() => createFollowReader({ publish: setLive, rename(code, name) {
    updateFollows((current) => {
      const entry = current.tournaments.find((t) => t.code === code);
      return entry && entry.name !== name ? joinTournament(current, code, name).state : current;
    });
  } }), []);
  const codesKey = state.tournaments.map((t) => t.code).join('|');
  const refreshAll = useCallback(() => reader.refresh(codesKey ? codesKey.split('|') : []), [reader, codesKey]);
  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshAll(); }, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshAll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { reader.invalidate(); window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [refreshAll, reader]);
  return { state, live, refreshAll };
}
