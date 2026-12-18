'use client';

import { useId, useOptimistic, useState, useTransition } from 'react';
import { Switch } from '@/ds';
import type { FormState } from '../actions';
import styles from './publish.module.css';

const INITIAL_STATE: FormState = { error: null, savedAt: null };

export function DirectorySetting({ id, listed, isPublished, save }: {
  id: string;
  listed: boolean;
  isPublished: boolean;
  save: (state: FormState, form: FormData) => Promise<FormState>;
}) {
  const [saved, setSaved] = useState(listed);
  const [checked, setChecked] = useOptimistic(saved);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = useId();
  const description = useId();

  function change(value: boolean) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      setChecked(value);
      const fields = new FormData();
      fields.set('id', id);
      fields.set('listedInDirectory', String(value));
      try {
        const result = await save(INITIAL_STATE, fields);
        if (result.savedAt !== null && result.error === null) {
          startTransition(() => setSaved(value));
          return;
        }
      } catch {
        // A rejected request also releases the optimistic value.
      }
      setError('無法更新賽事列表設定，請稍後再試。');
    });
  }

  return <div className={styles.directory} aria-busy={pending}>
    {!isPublished && <span id={label} className={styles.label}>列在賽事列表</span>}
    <div className={styles.switchRow}>
      <Switch checked={checked} disabled={pending} onChange={change}
        aria-labelledby={label} aria-describedby={isPublished ? undefined : description} />
      {isPublished
        ? <span id={label} className={styles.publishedSwitchLabel}>列在賽事列表</span>
        : <span className={styles.label}>公開的賽事列表看得到這場</span>}
    </div>
    {!isPublished && <p id={description}>關掉的話，只有拿到代碼或連結的人看得到</p>}
    {error && <p role="alert" className={styles.directoryError}>{error}</p>}
  </div>;
}
