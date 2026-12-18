'use client';

import { useLayoutEffect, useRef } from 'react';
import { isAllocationRevision } from '@/lib/divisions/allocation-revision';
import { useDivisionDraftState, type DivisionDraftRegistry } from '@/lib/divisions/draft-scope';
import type { ResourceWriteState } from '../resource-actions';

interface Draft<T> {
  value: T;
  saved: T;
  editor: string | null;
  submittedInput: T | null;
  confirmed: boolean;
  confirmedRevision: number | null;
  error: string | null;
  validation: { message: string; field?: string } | null;
}

interface Intent<T> {
  value: T;
  input: T;
  send: (value: T) => Promise<ResourceWriteState | null>;
}

export function useDivisionMetadata<T>(
  registry: DivisionDraftRegistry, key: string, editor: string, initial: T, snapshotRevision: number,
  getSavedRevision: () => number, equal: (a: T, b: T) => boolean,
) {
  const dirty = (state: Draft<T>) => !equal(state.saved, state.value);
  const retained = (entry: Draft<T>) =>
    dirty(entry) || entry.editor !== null || entry.error !== null || entry.validation !== null;
  const { store, state } = useDivisionDraftState<Draft<T>>(registry, key, editor, () => ({
    value: initial, saved: initial, editor: null, submittedInput: null,
    confirmed: false, confirmedRevision: null, error: null, validation: null,
  }), retained, (entry) => entry.confirmedRevision !== null && entry.confirmedRevision > snapshotRevision);
  // Settlement predates some RSC refreshes. Keep its baseline until a complete,
  // accepted snapshot catches up, without counting the saved value as a draft.
  useLayoutEffect(() => {
    const now = store.get();
    if (retained(now) || (now.confirmedRevision !== null && now.confirmedRevision > snapshotRevision)) return;
    if (!equal(now.saved, initial) || now.confirmedRevision !== null) {
      store.set({ ...now, saved: initial, value: initial, confirmedRevision: null });
    }
  });
  const intent = useRef<Intent<T> | null>(null);

  const update = (patch: Partial<Draft<T>>) => store.set({ ...store.get(), ...patch });

  const drain = async () => {
    try {
      while (intent.current) {
        const { value, input, send } = intent.current;
        intent.current = null;
        if (!equal(store.get().saved, value)) {
          const result = await send(value);
          if (!result || result.error) {
            intent.current = null;
            update({ error: result?.error ?? null });
            return;
          }
          update({
            saved: value, confirmed: true,
            confirmedRevision: isAllocationRevision(result.revision) ? result.revision : getSavedRevision(),
          });
        }
        if (Object.is(store.get().value, input) && !Object.is(input, value)) update({ value });
      }
    } finally {
      store.finishWork();
      update({ editor: null, submittedInput: null });
    }
  };

  const submit = (value: T, send: Intent<T>['send']) => {
    const { value: input, saved, submittedInput, editor: previousEditor } = store.get();
    if (previousEditor && (previousEditor !== editor || Object.is(input, submittedInput))) return store.getWork();
    if (!previousEditor && equal(value, saved)) {
      update({ value, error: null });
      return;
    }
    intent.current = { value, input, send };
    update({ editor, submittedInput: input, error: null });
    return store.startWork(drain, () => { intent.current = null; });
  };

  return {
    ...state, submit,
    read: () => store.get().value,
    navigation: () => {
      const now = store.get();
      return {
        blocked: now.error !== null || now.validation !== null,
        ready: now.editor !== null ? !Object.is(now.value, now.submittedInput) : dirty(now),
        work: store.getWork(),
      };
    },
    setValidation: (validation: Draft<T>['validation']) => update({ validation }),
    edit: (value: T) => {
      if (store.get().editor && store.get().editor !== editor) return false;
      if (Object.is(store.get().value, value)) return false;
      update({ value, error: null, validation: null, confirmed: false });
      return true;
    },
    discard: () => {
      if (!store.getWork()) update({ value: store.get().saved, error: null, validation: null, confirmed: false });
    },
    dirty: dirty(state),
    busy: state.editor !== null,
    resuming: state.editor !== null && state.editor !== editor,
  };
}
