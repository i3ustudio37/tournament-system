'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchRevision } from '@/lib/board/poll';
import type { BoardData } from '@/lib/board/model';
import { CONFIRMATION_TIMEOUT, reconcileWrite, type RecoveryEntries, type RecoveryEntry, type Submission } from '@/lib/board/write-recovery';

interface Query {
  floor?: number;
  timer: ReturnType<typeof setTimeout>;
  records: RecoveryEntry[];
  resolve: (snapshot: BoardData | null) => void;
  promise: Promise<BoardData | null>;
}

export function useWriteRecovery(serverData: BoardData, loadFailed: boolean, revisionUrl: string, refresh: () => void, confirmConnection: () => void, notify: (message: string, ids: readonly string[]) => void) {
  const [entries, setEntries] = useState<RecoveryEntries>(() => new Map());
  const current = useRef(entries);
  const sequence = useRef(0);
  const active = useRef<Query | null>(null);
  const latest = useRef<BoardData | null>(null);
  const mounted = useRef(false);

  const publish = useCallback((next: RecoveryEntries) => {
    current.current = next;
    setEntries(next);
  }, []);

  const finish = useCallback((query: Query, snapshot: BoardData | null) => {
    if (active.current !== query) return;
    active.current = null;
    clearTimeout(query.timer);
    const next = new Map(current.current);
    const messages: string[] = [];
    const completed: string[] = [];
    for (const original of query.records) {
      const entry = next.get(original.id);
      if (!entry || entry.group !== original.group) continue;
      if (snapshot === null) {
        next.set(entry.id, { ...entry, phase: 'unavailable' });
        continue;
      }
      const outcome = reconcileWrite(entry, snapshot);
      if (outcome.phase === 'complete') {
        next.delete(entry.id);
        messages.push(outcome.message);
        completed.push(entry.id);
      } else next.set(entry.id, { ...entry, phase: outcome.phase, snapshot });
    }
    if (snapshot !== null) confirmConnection();
    publish(next);
    if (messages.length) notify([...new Set(messages)].join('、'), completed);
    query.resolve(snapshot);
  }, [publish, notify, confirmConnection]);

  useEffect(() => {
    latest.current = loadFailed ? null : serverData;
    const query = active.current;
    if (query?.floor !== undefined && !loadFailed && serverData.revision >= query.floor) finish(query, serverData);
  }, [finish, loadFailed, serverData]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const query = active.current;
      if (!query) return;
      active.current = null;
      clearTimeout(query.timer);
      query.resolve(null);
    };
  }, []);

  function add(submissions: Submission[], group = ++sequence.current) {
    const next = new Map(current.current);
    for (const submission of submissions) next.set(submission.id, { ...submission, phase: 'waiting', group });
    publish(next);
    return group;
  }

  function remove(ids: readonly string[]) {
    const next = new Map(current.current);
    let changed = false;
    for (const id of ids) changed = next.delete(id) || changed;
    if (changed) publish(next);
  }

  const check = useCallback(function checkWrites(ids?: readonly string[]): Promise<BoardData | null> {
    const records = [...current.current.values()].filter((entry) => ids ? ids.includes(entry.id) : entry.phase === 'waiting' || entry.phase === 'unavailable');
    const running = active.current;
    if (running) {
      const extra = records.filter((entry) => !running.records.some((record) => record.id === entry.id && record.group === entry.group));
      if (!extra.length) return running.promise;
      return running.promise.then(() => mounted.current ? checkWrites(ids ?? extra.map(({ id }) => id)) : null);
    }
    if (!records.length) return Promise.resolve(null);
    const next = new Map(current.current);
    for (const entry of records) next.set(entry.id, { ...entry, phase: 'checking' });
    let resolve!: Query['resolve'];
    const promise = new Promise<BoardData | null>((done) => { resolve = done; });
    const timer = setTimeout(() => finish(query, null), CONFIRMATION_TIMEOUT);
    const query: Query = { timer, records, resolve, promise };
    active.current = query;
    publish(next);
    void fetchRevision(revisionUrl).then((floor) => {
      if (active.current !== query) return;
      query.floor = floor;
      refresh();
      const snapshot = latest.current;
      if (snapshot && snapshot.revision >= floor) finish(query, snapshot);
    }).catch(() => finish(query, null));
    return promise;
  }, [finish, publish, refresh, revisionUrl]);

  function rejectRetry(ids: readonly string[]) {
    const next = new Map(current.current);
    for (const id of ids) {
      const entry = next.get(id);
      if (entry) next.set(id, { ...entry, phase: 'waiting', forceReview: true });
    }
    publish(next);
    void check(ids);
  }

  return { entries, add, remove, check, rejectRetry };
}
