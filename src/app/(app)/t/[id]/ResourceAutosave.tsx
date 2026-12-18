'use client';

import { Button, Icon } from '@/ds';
import { Callout } from '@/components/Callout';
import { useSerialAutosave } from '@/components/useSerialAutosave';
import type { AutosaveSnapshot } from '@/lib/serial-autosave';
import type { Court } from '@/lib/divisions/types';
import { COURT_NAME_MAX_LENGTH } from '@/lib/divisions/validate';
import { renameCourt } from './resource-actions';
import feedback from '../../feedback.module.css';
import styles from './ResourceLayout.module.css';

const INITIAL = { error: null, savedAt: null };
function SaveStatus<T>({ state, retry, discard, quietIdle = false, disabled = false }: { state: AutosaveSnapshot<T> & { leaveMessage: string | null }; retry: () => void; discard: () => void; quietIdle?: boolean; disabled?: boolean }) {
  // Compact rows (courts) already say「名稱自動儲存」once in the card header.
  const message = state.error ?? state.leaveMessage ?? state.notice ?? ({ idle: quietIdle ? '' : '輸入完成後自動儲存', draft: '尚未儲存', saving: '儲存中…', saved: '已儲存', error: '無法儲存' }[state.phase]);
  return <div className={styles.saveStatus}>
    {state.phase === 'error' ? <Callout tone="danger" title="無法儲存" body={message}
      action={<div className={styles.retryActions}>
        <Button type="button" variant="secondary" iconLeft="refresh-cw" onClick={retry} disabled={disabled}>重試儲存</Button>
        <Button type="button" variant="ghost" onClick={() => { discard(); window.location.reload(); }} disabled={disabled}>重新整理</Button>
      </div>} /> : <span role="status" aria-live="polite">
      {/* Stable live region; only the keyed child remounts so 已儲存 fades in. Empty when idle so :empty rules still hide it. */}
      {message && <span key={state.phase} className={`${styles.saveStatusText} ${state.phase === 'saved' ? feedback.saved : ''}`}>
        <Icon className={state.phase === 'saving' ? feedback.spinner : undefined} name={state.phase === 'saving' ? 'loader-circle' : state.phase === 'saved' ? 'check' : 'info'} size={14} />{message}
      </span>}
    </span>}
    {state.phase === 'error' && <>
      <small>重新整理會捨棄尚未儲存的輸入。</small>
    </>}
    {state.leaveMessage && state.error && <span>{state.leaveMessage}</span>}
  </div>;
}

export function CourtNameForm({ tournamentId, court }: { tournamentId: string; court: Court }) {
  const state = useSerialAutosave(court.name ?? '', court.name ?? '', async (value, expectedName) => {
    const data = new FormData();
    data.set('tournamentId', tournamentId); data.set('courtId', court.id);
    data.set('name', value); data.set('expectedName', expectedName);
    const result = await renameCourt(INITIAL, data);
    return result.error || result.savedName === undefined
      ? { ok: false, error: result.error ?? '無法確認儲存結果，請重新整理。' }
      : { ok: true, token: result.savedName ?? '', value: result.savedName ?? '' };
  });
  return <form onSubmit={(event) => { event.preventDefault(); void state.editor.flush(); }} className={styles.courtName}>
    <div className={styles.courtRow}>
      <span className={styles.courtNo} aria-hidden="true">{court.courtNo}</span>
      <label className={styles.srOnly} htmlFor={`resource-court-${court.id}`}>場地 {court.courtNo} 名稱</label>
      <input id={`resource-court-${court.id}`} className={styles.courtNameInput} value={state.value} maxLength={COURT_NAME_MAX_LENGTH} placeholder="未命名"
        onChange={(event) => state.editor.edit(event.target.value)} onBlur={() => void state.editor.flush()} />
    </div>
    <SaveStatus state={state} retry={() => void state.editor.flush()} discard={state.editor.discard} quietIdle />
  </form>;
}
