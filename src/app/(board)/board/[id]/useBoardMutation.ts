'use client';

import { createContext, useContext, useEffect, useRef, useState, useTransition } from 'react';

const REFRESH_TIMEOUT = 10_000;
interface Operation {
  id: number;
  finish: () => void;
  timer?: ReturnType<typeof setTimeout>;
}
export const BoardLoadFailed = createContext(false);

export function useBoardMutation(refresh: () => void) {
  const loadFailed = useContext(BoardLoadFailed);
  const [busy, setBusy] = useState(false);
  const [rendered, setRendered] = useState(0);
  const [refreshPending, startRefresh] = useTransition();
  const sequence = useRef(0);
  const active = useRef<Operation | null>(null);

  useEffect(() => {
    const operation = active.current;
    if (operation?.id === rendered && !refreshPending && !loadFailed) operation.finish();
  }, [rendered, refreshPending, loadFailed]);
  useEffect(() => () => {
    clearTimeout(active.current?.timer);
    active.current = null;
  }, []);

  function run(request: () => Promise<boolean>, onSuccess: () => void, onError: () => void) {
    if (active.current) return;
    const operation: Operation = {
      id: ++sequence.current,
      finish() {
        release();
        onSuccess();
      },
    };
    function release() {
      clearTimeout(operation.timer);
      active.current = null;
      setBusy(false);
    }
    active.current = operation;
    setBusy(true);
    void (async () => {
      try {
        const saved = await request();
        if (active.current !== operation) return;
        if (!saved) { release(); return; }
        operation.timer = setTimeout(() => {
          operation.finish();
          refresh();
        }, REFRESH_TIMEOUT);
        // This state update commits in the same transition as the router payload.
        // Keep the action outside it so the timeout can release the UI independently.
        startRefresh(() => {
          refresh();
          setRendered(operation.id);
        });
      } catch {
        if (active.current !== operation) return;
        release();
        onError();
      }
    })();
  }
  return { pending: busy, run };
}
