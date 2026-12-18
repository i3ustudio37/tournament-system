'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { SerialAutosave, type SaveResult } from '@/lib/serial-autosave';

export function useSerialAutosave<T, Token>(
  value: T,
  token: Token,
  save: (value: T, token: Token) => Promise<SaveResult<T, Token>>,
  equal?: (a: T, b: T) => boolean,
  options?: { editor: SerialAutosave<T, Token>; guard: boolean },
) {
  const [editor] = useState(() => options?.editor ?? new SerialAutosave(value, token, save, equal));
  const guard = options?.guard ?? true;
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const [leaveMessage, setLeaveMessage] = useState<string | null>(null);
  useEffect(() => { editor.sync(value, token); }, [editor, value, token]);
  useEffect(() => {
    if (!guard || !snapshot.dirty) return;
    const unload = (event: BeforeUnloadEvent) => { if (editor.getSnapshot().dirty) event.preventDefault(); };
    const navigate = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || link.getAttribute('target') === '_blank' || link.hasAttribute('download')) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveMessage('尚有未儲存的修改，請先完成儲存，或重新整理後再離開。');
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', navigate, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', navigate, true);
    };
  }, [editor, guard, snapshot.dirty]);
  return { ...snapshot, editor, leaveMessage: snapshot.dirty ? leaveMessage : null };
}
