'use client';

/**
 * 賽事設定「報名與頒獎」（#14 計畫 §4.4）：報名期限、報名連結、聯絡人 0–3、
 * 費用、頒獎名額規則。
 *
 * 和「基本資料」分開存：寫的是 `tournament_rules`，有自己的 revision CAS。存檔
 * 成功後記住新的 revision，同一頁可以連續存；別的分頁或裝置先存過就顯示衝突
 * 訊息，請使用者重新整理。發布後仍可改。
 *
 * 輸入框是受控的，存檔失敗時打的字不會被清掉。所有文字都經 React 文字節點輸出；
 * 報名連結只在通過 https 檢查時才做成連結，`href` 用 `new URL()` 的結果。
 */

import { useState, useTransition } from 'react';

import { Button, Field, Icon, IconButton, Input } from '@/ds';
import { Callout } from '@/components/Callout';
import type { AwardTier } from '@/lib/rules/awards';
import {
  awardRulePreview,
  initialRegistrationDraft,
  registrationFieldPrefix,
  registrationValues,
  safeRegistrationHref,
  type AwardRowDraft,
  type ContactDraft,
  type RegistrationDraft,
} from '@/lib/rules/registration-draft';
import { AWARD_LIMITS, REGISTRATION_LIMITS, type RegistrationInput } from '@/lib/rules/validate';

import { saveRegistration } from './registration-actions';
import feedback from '../../feedback.module.css';
import styles from './ResourceLayout.module.css';

export interface RegistrationFormProps {
  tournamentId: string;
  /** The rules row's revision, or `null` when the tournament has no rules row yet. */
  revision: number | null;
  registration: RegistrationInput | null;
  awardRule: AwardTier[] | null;
  /** The rules are public and the 「報名注意事項」 chapter is not hidden. */
  registrationPublic: boolean;
  /** The rules are public and the 「獎勵」 chapter is not hidden. */
  awardsPublic: boolean;
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'error'; message: string; field: string | null; conflict: boolean };

export function RegistrationForm(props: RegistrationFormProps) {
  const { tournamentId, registrationPublic, awardsPublic } = props;
  const [revision, setRevision] = useState(props.revision);
  const [draft, setDraft] = useState<RegistrationDraft>(() => initialRegistrationDraft(props.registration, props.awardRule));
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const [pending, startSave] = useTransition();
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const errorField = state.kind === 'error' ? state.field : null;
  const conflict = state.kind === 'error' && state.conflict;
  const preview = awardRulePreview(draft.awardRows);
  const href = safeRegistrationHref(draft.url.trim());

  const edit = (update: (current: RegistrationDraft) => RegistrationDraft) => {
    setDraft(update);
    if (state.kind !== 'error' || !state.conflict) setState({ kind: 'idle' });
  };
  const setContact = (index: number, field: keyof ContactDraft, value: string) => edit((current) => ({
    ...current,
    contacts: current.contacts.map((contact, n) => (n === index ? { ...contact, [field]: value } : contact)),
  }));
  const setAward = (index: number, field: keyof AwardRowDraft, value: string) => edit((current) => ({
    ...current,
    awardRows: current.awardRows.map((row, n) => (n === index ? { ...row, [field]: value } : row)),
  }));
  const addContact = () => {
    setFocusKey(`contacts.${draft.contacts.length}.name`);
    edit((current) => current.contacts.length >= REGISTRATION_LIMITS.maxContacts ? current
      : { ...current, contacts: [...current.contacts, { name: '', phone: '', email: '' }] });
  };
  const addAward = () => {
    setFocusKey(`awardRule.${draft.awardRows.length}.minTeams`);
    edit((current) => current.awardRows.length >= AWARD_LIMITS.maxTiers ? current
      : { ...current, awardRows: [...current.awardRows, { minTeams: '', places: '' }] });
  };
  const removeContact = (index: number) => edit((current) => ({ ...current, contacts: current.contacts.filter((_c, n) => n !== index) }));
  const removeAward = (index: number) => edit((current) => ({ ...current, awardRows: current.awardRows.filter((_r, n) => n !== index) }));

  const submit = () => {
    if (pending || conflict) return;
    const values = registrationValues(draft);
    startSave(async () => {
      const result = await saveRegistration(tournamentId, revision, values);
      if (result.ok) {
        setRevision(result.revision);
        setState({ kind: 'saved' });
      } else {
        setState({ kind: 'error', message: result.error, field: result.field ?? null, conflict: result.conflict === true });
      }
    });
  };

  const invalid = (field: string) => errorField === field;
  const exposure = registrationPublic
    ? '規程已公開：這些資料（含聯絡人電話與 Email）正顯示在規程的「報名注意事項」章。'
    : '規程公開後，這些資料會顯示在規程的「報名注意事項」章；隱藏該章則不公開。';

  return (
    <form className={styles.basicForm} onSubmit={(event) => { event.preventDefault(); submit(); }}
      aria-labelledby="registration-heading">
      <div className={styles.unitHeading}>
        <h2 id="registration-heading" className={styles.formTitle}>報名與頒獎</h2>
        <p className={styles.meta}>選填 · 發布後仍可修改 · {exposure}</p>
      </div>

      <div className={styles.basicFields}>
        <Field label="報名期限" htmlFor="registration-deadline" hint="選填 · 最後一天">
          <Input id="registration-deadline" type="date" value={draft.deadline} invalid={invalid('deadline')}
            aria-invalid={invalid('deadline')} onChange={(event) => edit((current) => ({ ...current, deadline: event.target.value }))} />
        </Field>
        <Field label="費用" htmlFor="registration-fee" hint={`選填 · 一行文字，最多 ${REGISTRATION_LIMITS.maxFee} 字`}>
          <Input id="registration-fee" value={draft.entryFee} maxLength={REGISTRATION_LIMITS.maxFee}
            placeholder="每隊報名費 600 元" invalid={invalid('entryFee')} aria-invalid={invalid('entryFee')}
            onChange={(event) => edit((current) => ({ ...current, entryFee: event.target.value }))} />
        </Field>
      </div>

      <Field label="報名連結" htmlFor="registration-url"
        hint={`選填 · 只接受 https:// 開頭的網址，最多 ${REGISTRATION_LIMITS.maxUrl} 字`}>
        <Input id="registration-url" type="url" inputMode="url" value={draft.url} maxLength={REGISTRATION_LIMITS.maxUrl}
          placeholder="https://forms.example.com/…" invalid={invalid('url')} aria-invalid={invalid('url')}
          onChange={(event) => edit((current) => ({ ...current, url: event.target.value }))} />
      </Field>
      {href !== null && <p className={styles.meta}>
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={styles.registrationLink}>
          開啟連結確認 <Icon name="external-link" size={14} />
        </a>
      </p>}

      <fieldset className={styles.unitGroup}>
        <legend>聯絡人</legend>
        <p className={styles.meta}>
          選填 · 最多 {REGISTRATION_LIMITS.maxContacts} 位 · 姓名必填，電話與 Email 選填 · 會公開顯示在規程（規程公開且「報名注意事項」章沒有隱藏時）
        </p>
        {draft.contacts.length > 0 && <ol className={styles.registrationRows}>
          {draft.contacts.map((contact, index) => {
            const label = `第 ${index + 1} 位聯絡人`;
            const id = (field: keyof ContactDraft) => `registration-contacts-${index}-${field}`;
            return <li key={index} className={styles.registrationRow}>
              <Input id={id('name')} value={contact.name} maxLength={REGISTRATION_LIMITS.maxContactName} placeholder="姓名"
                aria-label={`${label}姓名`} autoFocus={focusKey === `contacts.${index}.name`}
                invalid={invalid(`contacts.${index}.name`) || invalid(`contacts.${index}`)} aria-invalid={invalid(`contacts.${index}.name`)}
                onChange={(event) => setContact(index, 'name', event.target.value)} />
              <Input id={id('phone')} type="tel" value={contact.phone} maxLength={30} placeholder="電話"
                aria-label={`${label}電話`} invalid={invalid(`contacts.${index}.phone`)} aria-invalid={invalid(`contacts.${index}.phone`)}
                onChange={(event) => setContact(index, 'phone', event.target.value)} />
              <Input id={id('email')} type="email" value={contact.email} maxLength={REGISTRATION_LIMITS.maxEmail} placeholder="Email"
                aria-label={`${label} Email`} invalid={invalid(`contacts.${index}.email`)} aria-invalid={invalid(`contacts.${index}.email`)}
                onChange={(event) => setContact(index, 'email', event.target.value)} />
              <IconButton icon="x" variant="ghost" size="sm" type="button" onClick={() => removeContact(index)}
                aria-label={`移除${label}`} />
            </li>;
          })}
        </ol>}
        <div className={styles.unitAdd}>
          <Button type="button" variant="ghost" size="sm" iconLeft="plus" onClick={addContact}
            disabled={draft.contacts.length >= REGISTRATION_LIMITS.maxContacts}>新增聯絡人</Button>
          {draft.contacts.length >= REGISTRATION_LIMITS.maxContacts
            && <span className={styles.meta}>已達 {REGISTRATION_LIMITS.maxContacts} 位上限</span>}
        </div>
      </fieldset>

      <fieldset className={styles.unitGroup}>
        <legend>頒獎名額規則</legend>
        <p className={styles.meta}>
          選填 · 最多 {AWARD_LIMITS.maxTiers} 級 · 依各組參賽隊數決定取前幾名；隊數要一級比一級多，名額不得少於前一級
          {awardsPublic ? ' · 規程已公開，會顯示在「獎勵」章' : ''}
        </p>
        {draft.awardRows.length > 0 && <ol className={styles.registrationRows}>
          {draft.awardRows.map((row, index) => {
            const label = `第 ${index + 1} 級`;
            return <li key={index} className={styles.awardRow}>
              <span>參賽達</span>
              <Input type="number" inputMode="numeric" min={1} max={AWARD_LIMITS.maxTeams} step={1} value={row.minTeams}
                aria-label={`${label}參賽隊數`} autoFocus={focusKey === `awardRule.${index}.minTeams`}
                invalid={invalid(`awardRule.${index}.minTeams`)} aria-invalid={invalid(`awardRule.${index}.minTeams`)}
                onChange={(event) => setAward(index, 'minTeams', event.target.value)} />
              <span>隊 → 取前</span>
              <Input type="number" inputMode="numeric" min={1} max={AWARD_LIMITS.maxPlaces} step={1} value={row.places}
                aria-label={`${label}取前幾名`} invalid={invalid(`awardRule.${index}.places`)}
                aria-invalid={invalid(`awardRule.${index}.places`)}
                onChange={(event) => setAward(index, 'places', event.target.value)} />
              <span>名</span>
              <IconButton icon="x" variant="ghost" size="sm" type="button" onClick={() => removeAward(index)}
                aria-label={`移除頒獎名額${label}`} />
            </li>;
          })}
        </ol>}
        <div className={styles.unitAdd}>
          <Button type="button" variant="ghost" size="sm" iconLeft="plus" onClick={addAward}
            disabled={draft.awardRows.length >= AWARD_LIMITS.maxTiers}>新增一級</Button>
          {draft.awardRows.length >= AWARD_LIMITS.maxTiers && <span className={styles.meta}>已達 {AWARD_LIMITS.maxTiers} 級上限</span>}
        </div>
        <p className={styles.meta} aria-live="polite">
          預覽：{preview.ok ? preview.text : `${registrationFieldPrefix(preview.field)}${preview.message}`}
        </p>
      </fieldset>

      {state.kind === 'error' && <Callout tone="danger" role="alert"
        title={state.conflict ? '報名與頒獎未儲存：資料已被修改' : '報名與頒獎未儲存'}
        body={`${state.field ? registrationFieldPrefix(state.field) : ''}${state.message}`} />}

      <div className={styles.formActions}>
        <Button type="submit" variant="primary" iconLeft="save" loading={pending} disabled={conflict}>
          {pending ? '儲存中' : '儲存報名與頒獎'}
        </Button>
        <span role="status" aria-live="polite" className={styles.meta}>
          {state.kind === 'saved' && <span className={`${styles.formSaved} ${feedback.saved}`}><Icon name="check" size={16} /> 已儲存</span>}
        </span>
      </div>
    </form>
  );
}
