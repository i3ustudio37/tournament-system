'use client';

import { useActionState, useState } from 'react';
import { Button, Field, Input } from '@/ds';
import { NAME_MAX_LENGTH, VENUE_MAX_LENGTH } from '@/lib/tournaments/validate';
import { createTournament, type FormState } from './actions';
import { FormError } from './FormError';
import styles from './TournamentList.module.css';

const INITIAL_STATE: FormState = { error: null, savedAt: null };

export function CreateTournamentForm({ onCancel }: { onCancel?: () => void }) {
  const [state, formAction, pending] = useActionState(createTournament, INITIAL_STATE);
  // Preserve the original success reset; counters and fields reset together.
  return <CreateFields key={state.savedAt ?? 0} state={state} action={formAction} pending={pending} onCancel={onCancel} />;
}

function CreateFields({ state, action, pending, onCancel }: {
  state: FormState;
  action: (data: FormData) => void;
  pending: boolean;
  onCancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [venue, setVenue] = useState('');
  const [missingName, setMissingName] = useState(false);
  const nameError = missingName || state.error === '請輸入賽事名稱。' ? '請輸入賽事名稱' : undefined;
  const errorId = state.error !== null ? 'create-error' : undefined;

  return <form action={action} className={styles.createForm} aria-busy={pending}
    onSubmit={(event) => { if (pending) event.preventDefault(); }}>
    <div className={styles.createFields}>
      <Field label="賽事名稱" htmlFor="name" required>
        <Input id="name" name="name" maxLength={NAME_MAX_LENGTH} value={name}
          placeholder="例如：2027 春季社區盃" required autoFocus disabled={pending}
          invalid={Boolean(nameError)} aria-invalid={Boolean(nameError)}
          aria-describedby={[nameError ? 'name-error' : 'name-hint', errorId].filter(Boolean).join(' ')}
          onInvalid={() => setMissingName(true)}
          onChange={(event) => { setName(event.currentTarget.value); setMissingName(false); }} />
        {nameError ? <span id="name-error" className={styles.fieldError}>{nameError}</span>
          : <span id="name-hint" className={styles.hint}>必填 · 最多 {NAME_MAX_LENGTH} 字 · 目前 {name.length} 字</span>}
      </Field>
      <Field label="地點" htmlFor="venue">
        <Input id="venue" name="venue" maxLength={VENUE_MAX_LENGTH} value={venue}
          placeholder="例如：新竹市立體育館" disabled={pending} aria-describedby="venue-hint"
          onChange={(event) => setVenue(event.currentTarget.value)} />
        <span id="venue-hint" className={styles.hint}>選填 · 最多 {VENUE_MAX_LENGTH} 字 · 目前 {venue.length} 字</span>
      </Field>
    </div>
    {state.error !== null && <div id="create-error"><FormError message={state.error} /></div>}
    <div className={styles.createActions}>
      <p>建立後會進入該賽事的「賽事設定」。</p>
      {onCancel && <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>取消</Button>}
      <Button type="submit" variant="primary" iconLeft="plus" loading={pending} disabled={pending}>
        {pending ? '建立中…' : '建立'}
      </Button>
    </div>
  </form>;
}
