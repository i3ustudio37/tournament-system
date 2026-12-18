'use client';

import { useActionState, useState } from 'react';
import { Callout } from '@/components/Callout';
import { Checkbox, Button, Icon } from '@/ds';
import { updateDirectorySetting, type FormState } from './actions';
import feedback from '../../feedback.module.css';
import styles from './ResourceLayout.module.css';

const INITIAL_STATE: FormState = { error: null, savedAt: null };

export function DirectorySettingForm({ id, listed }: { id: string; listed: boolean }) {
  const [state, formAction, pending] = useActionState(updateDirectorySetting, INITIAL_STATE);
  return <DirectorySettingFields key={state.savedAt ?? 0} id={id} listed={listed}
    state={state} formAction={formAction} pending={pending} />;
}

function DirectorySettingFields({ id, listed, state, formAction, pending }: {
  id: string;
  listed: boolean;
  state: FormState;
  formAction: (formData: FormData) => void;
  pending: boolean;
}) {
  const [checked, setChecked] = useState(listed);
  return <form action={formAction} className={styles.basicForm} aria-labelledby="directory-setting-title">
    <h2 id="directory-setting-title">賽事列表</h2>
    <input type="hidden" name="id" value={id} />
    <input type="hidden" name="listedInDirectory" value={String(checked)} />
    <fieldset className={styles.policyGroup} disabled={pending}>
      <legend className="sr-only">App 搜尋設定</legend>
      <label>
        <Checkbox native tone="ink" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        <span>列在賽事列表（App 可搜尋到）
          <small>發布後才會出現在 App 列表；發布後仍可修改。取消勾選後，已公開的賽事仍可用代碼或 QR Code 開啟。</small>
        </span>
      </label>
    </fieldset>
    {state.error && <Callout tone="danger" title="賽事列表設定未儲存" body={state.error} />}
    <div className={styles.formActions}>
      <Button type="submit" variant="primary" iconLeft="save" loading={pending} disabled={checked === listed && !pending}>
        {pending ? '儲存中' : '儲存列表設定'}
      </Button>
      <span role="status" aria-live="polite">
        {state.savedAt !== null && <span className={`${styles.formSaved} ${feedback.saved}`}><Icon name="check" size={16} /> 已儲存</span>}
      </span>
    </div>
  </form>;
}
