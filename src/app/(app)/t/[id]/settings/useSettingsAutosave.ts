'use client';

import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { useSerialAutosave } from '@/components/useSerialAutosave';
import { SerialAutosave, type SaveResult } from '@/lib/serial-autosave';
import { SettingsDrafts } from './SettingsDraftScope';
import type { SettingsNavigation } from './settings-navigation';

export const SettingsNavigationContext = createContext<SettingsNavigation | null>(null);

type SaveControls<T> = { latest: () => T; canWrite: () => boolean };
const alwaysCurrent = () => true;

export function useSettingsAutosave<T, Token>(
  key: string,
  value: T,
  token: Token,
  save: (value: T, token: Token, controls: SaveControls<T>) => Promise<SaveResult<T, Token>>,
  equal?: (a: T, b: T) => boolean,
) {
  const navigation = useContext(SettingsNavigationContext);
  const drafts = useContext(SettingsDrafts);
  const draftKey = navigation ? `${navigation.scope}:${key}` : key;
  const canWrite = navigation?.isCurrent ?? alwaysCurrent;
  const initialSave = (value: T, token: Token) => save(value, token, { latest: () => value, canWrite });
  const [editor] = useState(() =>
    (drafts?.get(draftKey) as SerialAutosave<T, Token> | undefined) ?? new SerialAutosave(value, token, initialSave, equal),
  );
  const state = useSerialAutosave(value, token, initialSave, equal, { editor, guard: navigation === null });

  useLayoutEffect(() => {
    state.editor.setSave((value, token) => save(value, token, {
      latest: () => state.editor.getSnapshot().value,
      canWrite,
    }));
  });
  useLayoutEffect(() => {
    const unregister = navigation?.register(state.editor);
    return () => {
      unregister?.();
      if (!drafts) return;
      state.editor.cancelQueued();
      if (state.editor.getSnapshot().block === 'confirmation') state.editor.setConfirmationOpen(false);
      if (state.editor.getSnapshot().dirty) drafts.set(draftKey, state.editor);
      else drafts.delete(draftKey);
    };
  }, [drafts, draftKey, navigation, state.editor]);

  return {
    ...state,
    coordinated: navigation !== null,
    canWrite,
    deferPointerBlur: (action: () => void) => navigation?.deferPointerBlur(action) ?? false,
    flush: () => canWrite() ? state.editor.flush() : Promise.resolve(),
  };
}
