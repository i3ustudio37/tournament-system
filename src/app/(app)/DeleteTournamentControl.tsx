'use client';

import { useActionState, useState } from 'react';
import { IconButton } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import type { FormState } from './actions';
import { submitDelete } from './delete-submit';

const INITIAL_STATE: FormState = { error: null, savedAt: null };

export function DeleteTournamentControl({ id, name, onDeleted }: {
  id: string;
  name: string;
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(async (previous: FormState, form: FormData) => {
    // An uncertain delete must be checked by refreshing, never retried here.
    if (previous.error !== null) return previous;
    const result = await submitDelete(previous, form);
    if (result.savedAt !== null) onDeleted?.();
    return result;
  }, INITIAL_STATE);
  const dialogOpen = open && state.savedAt === null;
  const confirmationAction = state.error !== null
    ? { confirmType: 'button' as const, onConfirm: () => window.location.reload(), confirmLabel: '重新整理列表', confirmIcon: 'rotate-cw' }
    : { confirmType: 'submit' as const, confirmLabel: '刪除賽事', confirmIcon: 'trash-2', danger: true };

  return <>
    <IconButton type="button" icon="trash-2" variant="ghost" size="md"
      aria-label={`刪除 ${name}`} title={`刪除 ${name}`} disabled={pending} onClick={() => setOpen(true)} />
    <form action={formAction} aria-busy={pending}
      onSubmit={(event) => { if (pending || state.error !== null) event.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      <ConfirmDialog variant="sheet" nativeCheckbox open={dialogOpen} level={1} resetKey={id} title="刪除賽事"
        body={`確定要刪除「${name}」嗎？`}
        impacts={[
          '一起刪除：隊伍、賽制階段、參賽名單、所有場次與比賽記錄（含已輸入的比分）',
          '同時刪除比賽日、場地與組別設定',
          '無法復原',
        ]}
        {...confirmationAction}
        busy={pending} error={state.error} onClose={() => setOpen(false)} />
    </form>
  </>;
}
