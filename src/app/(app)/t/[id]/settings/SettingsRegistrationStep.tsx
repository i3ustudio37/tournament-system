'use client';

import { useState, type FocusEvent } from 'react';
import { Callout, Badge, Button, Card, Checkbox, Field, Icon, IconButton, Input } from '@/ds';
import { useSettingsAutosave } from './useSettingsAutosave';
import { SettingsReloadAction, settingsConflictMessage } from './SettingsReloadAction';
import type { AwardTier } from '@/lib/rules/awards';
import {
  awardRulePreview,
  initialRegistrationDraft,
  initialRegistrationPeriodDraft,
  registrationFieldPrefix,
  registrationPeriodValues,
  registrationValues,
  safeRegistrationHref,
  type AwardRowDraft,
  type ContactDraft,
  type RegistrationDraft,
  type RegistrationPeriodDraft,
} from '@/lib/rules/registration-draft';
import {
  AWARD_LIMITS,
  REGISTRATION_LIMITS,
  validateAwardRule,
  validateRegistrationInput,
  validateRegistrationPeriod,
  type RegistrationInput,
} from '@/lib/rules/validate';
import { FIRST_EVENT_DAY_DATE, LAST_EVENT_DAY_DATE } from '@/lib/divisions/validate';
import { isRegistrationComplete } from '@/lib/settings-steps';
import { saveRegistration } from '../registration-actions';
import type { AutosavePhase } from './SettingsBasicStep';
import styles from './SettingsWorkspace.module.css';

interface RegistrationAutosaveValue {
  draft: TimedRegistrationDraft;
  errorField: string | null;
  conflict: boolean;
}

type TimedRegistrationDraft = RegistrationDraft & RegistrationPeriodDraft;

function timedRegistrationValues(draft: TimedRegistrationDraft) {
  const { url, contacts, entryFee, awardRule } = registrationValues(draft);
  return { url, contacts, entryFee, awardRule, ...registrationPeriodValues(draft) };
}

function checkRegistration(values: ReturnType<typeof timedRegistrationValues>) {
  const { opensAt, opensImmediately, closesAt } = values;
  const period = validateRegistrationPeriod({ opensAt, opensImmediately, closesAt });
  if (!period.ok) return period;

  const registration = validateRegistrationInput({
    url: values.url.trim(),
    contacts: values.contacts.map((contact) => ({
      name: contact.name.trim(),
      phone: contact.phone.trim(),
      email: contact.email.trim(),
    })),
    entryFee: values.entryFee.trim(),
  });
  if (!registration.ok) return registration;
  return { ok: true as const, value: { ...registration.value, period: period.value } };
}

function sameDraft(a: RegistrationAutosaveValue, b: RegistrationAutosaveValue): boolean {
  return JSON.stringify(timedRegistrationValues(a.draft)) === JSON.stringify(timedRegistrationValues(b.draft));
}

export function SettingsRegistrationStep({
  tournamentId,
  revision: initialRevision,
  registration,
  awardRule,
  registrationPublic,
  specimenMode = false,
  onStatusChange,
  onLiveCompleteChange,
}: {
  tournamentId: string;
  revision: number | null;
  registration: RegistrationInput | null;
  awardRule: AwardTier[] | null;
  registrationPublic: boolean;
  awardsPublic: boolean;
  specimenMode?: boolean;
  onStatusChange?: (phase: AutosavePhase) => void;
  onLiveCompleteChange?: (done: boolean) => void;
}) {
  const [errorDetail, setErrorDetail] = useState<{ field: string | null; conflict: boolean } | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);

  const initialValue: RegistrationAutosaveValue = {
    draft: { ...initialRegistrationDraft(registration, awardRule), ...initialRegistrationPeriodDraft(registration) },
    errorField: null,
    conflict: false,
  };

  const state = useSettingsAutosave<RegistrationAutosaveValue, number | null>(
    'form',
    initialValue,
    initialRevision,
    async (value, currentToken) => {
      const values = timedRegistrationValues(value.draft);

      const regCheck = checkRegistration(values);
      if (!regCheck.ok) {
        setErrorDetail({ field: regCheck.field, conflict: false });
        return { ok: false, error: `${registrationFieldPrefix(regCheck.field)}${regCheck.message}` };
      }

      const awardCheck = validateAwardRule(values.awardRule);
      if (!awardCheck.ok) {
        setErrorDetail({ field: awardCheck.field, conflict: false });
        return { ok: false, error: `${registrationFieldPrefix(awardCheck.field)}${awardCheck.message}` };
      }

      if (specimenMode) {
        setErrorDetail(null);
        onLiveCompleteChange?.(isRegistrationComplete(regCheck.value, awardCheck.value));
        const nextToken = (currentToken ?? 0) + 1;
        return { ok: true, token: nextToken, value: { ...value, errorField: null, conflict: false } };
      }

      const result = await saveRegistration(tournamentId, currentToken, values);
      if (result.ok) {
        setErrorDetail(null);
        onLiveCompleteChange?.(isRegistrationComplete(regCheck.value, awardCheck.value));
        return { ok: true, token: result.revision, value: { ...value, errorField: null, conflict: false } };
      }

      setErrorDetail({ field: result.field ?? null, conflict: result.conflict === true });
      return {
        ok: false,
        block: result.conflict ? 'conflict' : undefined,
        error: `${result.field ? registrationFieldPrefix(result.field) : ''}${result.error}`,
      };
    },
    sameDraft,
  );

  const draft = state.value.draft;
  const conflict = state.block === 'conflict';
  const errorField = state.phase === 'error' ? errorDetail?.field ?? null : null;
  const invalid = (field: string) => errorField === field;

  const preview = awardRulePreview(draft.awardRows);
  const href = safeRegistrationHref(draft.url.trim());
  const currentValues = timedRegistrationValues(draft);
  const regPreview = checkRegistration(currentValues);
  const awardPreview = validateAwardRule(currentValues.awardRule);
  const done = isRegistrationComplete(
    regPreview.ok ? regPreview.value : registration,
    awardPreview.ok ? awardPreview.value : awardRule,
  );

  const flushNow = () => {
    if (conflict) return;
    if (!state.editor.getSnapshot().dirty) {
      onStatusChange?.('idle');
      return;
    }
    onStatusChange?.('saving');
    void state.flush().then(() => {
      onStatusChange?.(state.editor.getSnapshot().phase);
    });
  };

  const flushAfterField = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) flushNow();
  };

  const editDraft = (update: (current: TimedRegistrationDraft) => TimedRegistrationDraft) => {
    const nextDraft = update(state.editor.getSnapshot().value.draft);
    if (!conflict) setErrorDetail(null);
    state.editor.edit({ draft: nextDraft, errorField: null, conflict: false });
    onStatusChange?.('draft');
    return nextDraft;
  };

  const setContact = (index: number, field: keyof ContactDraft, value: string) => {
    editDraft((current) => ({
      ...current,
      contacts: current.contacts.map((contact, n) => (n === index ? { ...contact, [field]: value } : contact)),
    }));
  };

  const setAward = (index: number, field: keyof AwardRowDraft, value: string) => {
    editDraft((current) => ({
      ...current,
      awardRows: current.awardRows.map((row, n) => (n === index ? { ...row, [field]: value } : row)),
    }));
  };

  const addContact = () => {
    if (draft.contacts.length >= REGISTRATION_LIMITS.maxContacts) return;
    setFocusKey(`contacts.${draft.contacts.length}.name`);
    editDraft((current) => ({
      ...current,
      contacts: [...current.contacts, { name: '', phone: '', email: '' }],
    }));
  };

  const removeContact = (index: number) => {
    editDraft((current) => ({
      ...current,
      contacts: current.contacts.filter((_c, n) => n !== index),
    }));
    queueMicrotask(flushNow);
  };

  const addAward = () => {
    if (draft.awardRows.length >= AWARD_LIMITS.maxTiers) return;
    setFocusKey(`awardRule.${draft.awardRows.length}.minTeams`);
    editDraft((current) => ({
      ...current,
      awardRows: [...current.awardRows, { minTeams: '', places: '' }],
    }));
  };

  const removeAward = (index: number) => {
    editDraft((current) => ({
      ...current,
      awardRows: current.awardRows.filter((_r, n) => n !== index),
    }));
    queueMicrotask(flushNow);
  };

  return (
    <div className={styles.content}>
      <div className={styles.pageHeader}>
        <h2>報名與頒獎</h2>
        <Badge tone={done ? 'success' : 'neutral'} variant="soft" size="md">
          {done && <Icon name="check" size={14} />}
          <span>{done ? '完成' : '選填'}</span>
        </Badge>
        <span className={styles.spacer} />
      </div>

      <Card className={styles.card} padding="0">
        <form
          className={`${styles.cardBody} ${styles.formGrid}`}
          onSubmit={(event) => {
            event.preventDefault();
            flushNow();
          }}
          onBlur={flushAfterField}
        >
          <Field label="報名開始" htmlFor="settings-reg-opens-date" onBlur={flushAfterField}>
            <div className={styles.twoColFields}>
              <Input id="settings-reg-opens-date" type="date" min={FIRST_EVENT_DAY_DATE} max={LAST_EVENT_DAY_DATE}
                value={draft.opensDate} disabled={draft.opensImmediately} invalid={invalid('opensAt')}
                onChange={(event) => editDraft((current) => ({ ...current, opensDate: event.target.value, opensTime: current.opensTime || '00:00' }))} />
              <Input aria-label="報名開始時間" type="time" step={60}
                value={draft.opensTime} disabled={draft.opensImmediately || draft.opensDate === ''} invalid={invalid('opensAt')}
                onChange={(event) => editDraft((current) => ({ ...current, opensTime: event.target.value }))} />
            </div>
            <Checkbox label="即日起" checked={draft.opensImmediately} onChange={(opensImmediately) => {
              editDraft((current) => ({ ...current, opensImmediately, opensDate: '', opensTime: opensImmediately ? '' : '00:00' }));
              queueMicrotask(flushNow);
            }} />
          </Field>

          <Field label="報名期限" htmlFor="settings-reg-deadline" onBlur={flushAfterField}>
            <div className={styles.twoColFields}>
              <Input id="settings-reg-deadline" type="date" min={FIRST_EVENT_DAY_DATE} max={LAST_EVENT_DAY_DATE}
                value={draft.closesDate} invalid={invalid('closesAt')}
                onChange={(event) => editDraft((current) => ({ ...current, closesDate: event.target.value, closesTime: current.closesTime || '23:59' }))} />
              <Input aria-label="報名期限時間" type="time" step={60} value={draft.closesTime}
                disabled={draft.closesDate === ''} invalid={invalid('closesAt')}
                onChange={(event) => editDraft((current) => ({ ...current, closesTime: event.target.value }))} />
            </div>
          </Field>

          <Field label="費用" htmlFor="settings-reg-fee">
              <Input
                id="settings-reg-fee"
                value={draft.entryFee}
                maxLength={REGISTRATION_LIMITS.maxFee}
                placeholder="每隊報名費 600 元"
                invalid={invalid('entryFee')}
                aria-invalid={invalid('entryFee')}
                onChange={(event) => editDraft((current) => ({ ...current, entryFee: event.target.value }))}
                onBlur={flushNow}
              />
          </Field>

          <Field label="報名連結" htmlFor="settings-reg-url">
            <Input
              id="settings-reg-url"
              type="url"
              inputMode="url"
              value={draft.url}
              maxLength={REGISTRATION_LIMITS.maxUrl}
              placeholder="https://forms.example.com/…"
              invalid={invalid('url')}
              aria-invalid={invalid('url')}
              onChange={(event) => editDraft((current) => ({ ...current, url: event.target.value }))}
              onBlur={flushNow}
            />
          </Field>

          {href !== null && (
            <div>
              <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={styles.autoBlockLink}>
                開啟連結確認 <Icon name="external-link" size={14} />
              </a>
            </div>
          )}

          <div className={styles.field}>
            <span className={styles.fieldLabel}>聯絡人</span>
            {registrationPublic && <span className={styles.inlineNote}>會顯示在公開頁</span>}
            {draft.contacts.map((contact, index) => {
              const label = `第 ${index + 1} 位聯絡人`;
              return (
                <div key={index} className={styles.breakExtraRow}>
                  <Input
                    id={`settings-reg-contact-${index}-name`}
                    value={contact.name}
                    maxLength={REGISTRATION_LIMITS.maxContactName}
                    placeholder="姓名"
                    aria-label={`${label}姓名`}
                    autoFocus={focusKey === `contacts.${index}.name`}
                    invalid={invalid(`contacts.${index}.name`) || invalid(`contacts.${index}`)}
                    aria-invalid={invalid(`contacts.${index}.name`)}
                    onChange={(event) => setContact(index, 'name', event.target.value)}
                  />
                  <Input
                    id={`settings-reg-contact-${index}-phone`}
                    type="tel"
                    value={contact.phone}
                    maxLength={30}
                    placeholder="電話"
                    aria-label={`${label}電話`}
                    invalid={invalid(`contacts.${index}.phone`)}
                    aria-invalid={invalid(`contacts.${index}.phone`)}
                    onChange={(event) => setContact(index, 'phone', event.target.value)}
                  />
                  <Input
                    id={`settings-reg-contact-${index}-email`}
                    type="email"
                    value={contact.email}
                    maxLength={REGISTRATION_LIMITS.maxEmail}
                    placeholder="Email"
                    aria-label={`${label} Email`}
                    invalid={invalid(`contacts.${index}.email`)}
                    aria-invalid={invalid(`contacts.${index}.email`)}
                    onChange={(event) => setContact(index, 'email', event.target.value)}
                  />
                  <IconButton
                    icon="x"
                    variant="ghost"
                    size="sm"
                    type="button"
                    aria-label={`移除${label}`}
                    onClick={() => removeContact(index)}
                  />
                </div>
              );
            })}
            <div className={styles.breakActions}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                iconLeft="plus"
                disabled={draft.contacts.length >= REGISTRATION_LIMITS.maxContacts}
                onClick={addContact}
              >
                新增聯絡人
              </Button>
              {draft.contacts.length >= REGISTRATION_LIMITS.maxContacts && (
                <span className={styles.breakHint}>已達 {REGISTRATION_LIMITS.maxContacts} 位上限</span>
              )}
            </div>
          </div>

          <div className={styles.field}>
            <span className={styles.fieldLabel}>頒獎名額規則</span>
            {draft.awardRows.map((row, index) => {
              const label = `第 ${index + 1} 級`;
              return (
                <div key={index} className={styles.addCourtsBar}>
                  <span>參賽達</span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={AWARD_LIMITS.maxTeams}
                    step={1}
                    value={row.minTeams}
                    className={styles.addCountInput}
                    aria-label={`${label}參賽隊數`}
                    autoFocus={focusKey === `awardRule.${index}.minTeams`}
                    invalid={invalid(`awardRule.${index}.minTeams`)}
                    aria-invalid={invalid(`awardRule.${index}.minTeams`)}
                    onChange={(event) => setAward(index, 'minTeams', event.target.value)}
                  />
                  <span>隊 → 取前</span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={AWARD_LIMITS.maxPlaces}
                    step={1}
                    value={row.places}
                    className={styles.addCountInput}
                    aria-label={`${label}取前幾名`}
                    invalid={invalid(`awardRule.${index}.places`)}
                    aria-invalid={invalid(`awardRule.${index}.places`)}
                    onChange={(event) => setAward(index, 'places', event.target.value)}
                  />
                  <span>名</span>
                  <IconButton
                    icon="x"
                    variant="ghost"
                    size="sm"
                    type="button"
                    aria-label={`移除頒獎名額${label}`}
                    onClick={() => removeAward(index)}
                  />
                </div>
              );
            })}
            <div className={styles.breakActions}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                iconLeft="plus"
                disabled={draft.awardRows.length >= AWARD_LIMITS.maxTiers}
                onClick={addAward}
              >
                新增一級
              </Button>
              {draft.awardRows.length >= AWARD_LIMITS.maxTiers && (
                <span className={styles.breakHint}>已達 {AWARD_LIMITS.maxTiers} 級上限</span>
              )}
            </div>
            {draft.awardRows.length > 0 && (
              <p className={styles.breakHint} aria-live="polite">
                預覽：{preview.ok ? preview.text : `${registrationFieldPrefix(preview.field)}${preview.message}`}
              </p>
            )}
          </div>

          {state.phase === 'error' && state.error && (
            <Callout
              tone="danger"
              role="alert"
              title={conflict ? '報名與頒獎未儲存：資料已被修改' : '報名與頒獎未儲存'}
              body={conflict ? settingsConflictMessage(state.error) : state.error}
              action={conflict ? <SettingsReloadAction /> : undefined}
            />
          )}
        </form>
      </Card>
    </div>
  );
}
