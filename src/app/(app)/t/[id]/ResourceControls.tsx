'use client';

/**
 * Small client boundaries for the resource mutations on the overview.
 * The page remains a Server Component: these forms only hold action state and
 * receive their initial values as serialisable props.
 */

import { useActionState, useRef, useState } from 'react';

import { Checkbox, Button, Card, Field, Icon, IconButton, Input } from '@/ds';
import { Callout } from '@/components/Callout';
import { HintDisclosure } from '@/components/HintDisclosure';
import { ClockInput } from '@/components/ClockInput';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import type { Court, EventDay } from '@/lib/divisions/types';
import {
  BREAK_LABEL_MAX_LENGTH,
  COURT_NAME_MAX_LENGTH,
  DEFAULT_COURT_NAME_PREFIX,
} from '@/lib/divisions/validate';
import { formatResourceClock } from '@/lib/schedule-prerequisites';
import { LIMITS } from '@/lib/stages/config';
import { FIRST_EVENT_DAY_DATE, LAST_EVENT_DAY_DATE, MAX_EVENT_DAYS } from '@/lib/divisions/validate';
import { formatEventDate } from '@/lib/tournaments/format';
import { publishedSettingsPolicy } from '@/lib/published-settings';

import {
  addCourts,
  addEventDay,
  deleteCourt,
  deleteEventDay,
  editEventDay,
  type ResourceWriteState,
} from './resource-actions';
import feedback from '../../feedback.module.css';
import styles from './ResourceLayout.module.css';
import { CourtNameForm } from './ResourceAutosave';

const INITIAL_STATE: ResourceWriteState = { error: null, savedAt: null };

function ActionStatus({ savedAt, notice }: { savedAt: number | null; notice?: string | null }) {
  return (
    <span
      role="status"
      aria-live="polite"
      className={styles.actionStatus}
    >
      {/* Render the inner span only when there is text, so `.actionStatus:empty` still hides idle rows. */}
      {(notice || savedAt !== null) && <span key={savedAt} className={`${styles.actionStatusText} ${savedAt !== null ? feedback.saved : ''}`}>
        <Icon name="check" size={14} />
        {notice ?? '已儲存'}
      </span>}
    </span>
  );
}

function ResourceError({ message }: { message: string | null }) {
  return message ? <Callout tone="danger" title="設定未儲存" body={message} /> : null;
}

interface BreakDraft {
  key: string;
  start: string;
  minutes: string;
  label: string;
}

export function EventDayFields({
  day,
  idPrefix,
  disabled,
}: {
  day: EventDay;
  idPrefix: string;
  disabled: boolean;
}) {
  const [breaks, setBreaks] = useState<BreakDraft[]>(() =>
    day.breaks.map((entry, index) => ({
      key: `${idPrefix}-existing-${index}`,
      start: formatResourceClock(entry.startMinute),
      minutes: String(entry.durationMinutes),
      label: entry.label ?? '',
    })),
  );
  const nextBreakKey = useRef(day.breaks.length);

  const updateBreak = (key: string, field: keyof Omit<BreakDraft, 'key'>, value: string) => {
    setBreaks((current) => current.map((entry) => (
      entry.key === key ? { ...entry, [field]: value } : entry
    )));
  };

  const addBreak = () => {
    setBreaks((current) => {
      if (current.length >= 16) return current;

      const key = `${idPrefix}-new-${nextBreakKey.current}`;
      nextBreakKey.current += 1;

      return [
        ...current,
        { key, start: '', minutes: '', label: '' },
      ];
    });
  };

  const removeBreak = (key: string) => {
    setBreaks((current) => current.filter((entry) => entry.key !== key));
  };

  return (
    <div className={styles.breakSection}>
      <fieldset
        disabled={disabled}
        className={styles.breakList}
        aria-describedby={`${idPrefix}-break-hint`}
      >
        <legend style={{ font: 'var(--fw-bold) var(--fs-2xs)/1 var(--font-mono)', color: 'var(--text-muted)' }}>
          休息時段 {breaks.length}／16
        </legend>
        <span id={`${idPrefix}-break-hint`} style={{ color: 'var(--text-subtle)', fontSize: 'var(--fs-xs)' }}>
          每段 5–240 分鐘；名稱留空為「休息」。
          <HintDisclosure label="休息時段的規則">
            必須在比賽時間內，且各段不得重疊。
          </HintDisclosure>
        </span>

        {breaks.length === 0 ? (
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>尚未設定休息時段。</span>
        ) : (
          <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
            {breaks.map((entry, index) => (
              <fieldset key={entry.key} className={styles.breakRow}>
                <legend style={{ font: 'var(--fw-semibold) var(--fs-xs)/1 var(--font-sans)' }}>
                  第 {index + 1} 段休息
                </legend>
                <div className={styles.breakFields}>
                  <Field label="開始" htmlFor={`${entry.key}-start`} required hint="例如 1200 或 12:00">
                    <ClockInput
                      id={`${entry.key}-start`}
                      aria-label={`第 ${index + 1} 段開始`}
                      name="breakStart"
                      maxLength={5}
                      value={entry.start}
                      onChange={(event) => updateBreak(entry.key, 'start', event.target.value)}
                      onValueChange={(value) => updateBreak(entry.key, 'start', value)}
                      required
                    />
                  </Field>
                  <Field
                    label="分鐘"
                    htmlFor={`${entry.key}-minutes`}
                    required
                    hint={`${LIMITS.breakMinutes.min}–${LIMITS.breakMinutes.max} 分鐘`}
                  >
                    <Input
                      id={`${entry.key}-minutes`}
                      aria-label={`第 ${index + 1} 段分鐘`}
                      name="breakMinutes"
                      type="number"
                      inputMode="numeric"
                      min={LIMITS.breakMinutes.min}
                      max={LIMITS.breakMinutes.max}
                      step={1}
                      value={entry.minutes}
                      onChange={(event) => updateBreak(entry.key, 'minutes', event.target.value)}
                      required
                    />
                  </Field>
                  <Field
                    label="名稱"
                    htmlFor={`${entry.key}-label`}
                    hint="選填，留空為「休息」"
                  >
                    <Input
                      id={`${entry.key}-label`}
                      aria-label={`第 ${index + 1} 段名稱`}
                      name="breakLabel"
                      maxLength={BREAK_LABEL_MAX_LENGTH}
                      value={entry.label}
                      onChange={(event) => updateBreak(entry.key, 'label', event.target.value)}
                      placeholder="午休"
                    />
                  </Field>
                  <IconButton
                    icon="trash-2"
                    variant="ghost"
                    size="sm"
                    type="button"
                    onClick={() => removeBreak(entry.key)}
                    aria-label={`移除第 ${index + 1} 段休息`}
                  />
                </div>
              </fieldset>
            ))}
          </div>
        )}

        <Button
          type="button"
          variant="secondary"
          size="sm"
          iconLeft="plus"
          onClick={addBreak}
          disabled={breaks.length >= 16}
          aria-label={breaks.length >= 16 ? '休息時段已達 16 段上限' : '新增休息時段'}
        >
          新增休息時段
        </Button>
      </fieldset>
    </div>
  );
}

function EventDayControls({
  tournamentId, revision, day, deleteDisabled, structureFieldsDisabled,
}: {
  tournamentId: string;
  revision: number;
  day: EventDay;
  deleteDisabled: boolean;
  structureFieldsDisabled: boolean;
}) {
  const [editState, editAction, editPending] = useActionState(editEventDay, INITIAL_STATE);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteEventDay, INITIAL_STATE);
  const [deletingSince, setDeletingSince] = useState<number | null | undefined>(undefined);
  const deleteOpen = deletingSince !== undefined && (deleteState.savedAt === deletingSince || deleteState.error !== null);

  return <Card className={styles.eventDayCard} padding="var(--space-4)">
    <form action={editAction} key={`edit-${revision}`} className={styles.eventDayForm}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="eventDayId" value={day.id} />
      {structureFieldsDisabled && <>
        <input type="hidden" name="date" value={day.date} />
        <input type="hidden" name="start" value={formatResourceClock(day.startMinute)} />
        <input type="hidden" name="end" value={formatResourceClock(day.endMinute)} />
        {day.breaks.map((entry, index) => <div key={`break-${day.id}-${index}`} hidden>
          <input type="hidden" name="breakStart" value={formatResourceClock(entry.startMinute)} />
          <input type="hidden" name="breakMinutes" value={entry.durationMinutes} />
          <input type="hidden" name="breakLabel" value={entry.label ?? ''} />
        </div>)}
      </>}
      <div className={styles.eventDayRow}>
        <div className={styles.eventDayInfo}>
          <span className={styles.label}>第 {day.dayOrder} 天</span>
          <Field label="日期" htmlFor={`resource-edit-day-${day.id}-date`} required>
            <Input id={`resource-edit-day-${day.id}-date`} name="date" type="date" defaultValue={day.date}
              min={FIRST_EVENT_DAY_DATE} max={LAST_EVENT_DAY_DATE} required disabled={structureFieldsDisabled} />
          </Field>
        </div>
        <Field label="開始時間" htmlFor={`resource-edit-day-${day.id}-start`} required>
          <ClockInput id={`resource-edit-day-${day.id}-start`} name="start" maxLength={5}
            defaultValue={formatResourceClock(day.startMinute)} required disabled={structureFieldsDisabled} />
        </Field>
        <Field label="結束時間" htmlFor={`resource-edit-day-${day.id}-end`} required>
          <ClockInput id={`resource-edit-day-${day.id}-end`} name="end" allowEndOfDay maxLength={5}
            defaultValue={formatResourceClock(day.endMinute)} required disabled={structureFieldsDisabled} />
        </Field>
        <Button type="submit" variant="secondary" iconLeft="save" loading={editPending} disabled={structureFieldsDisabled}>儲存此日</Button>
        <IconButton icon="trash-2" variant="ghost" size="sm" type="button"
          disabled={deleteDisabled} aria-label={`刪除第 ${day.dayOrder} 天 ${formatEventDate(day.date)}`}
          onClick={() => setDeletingSince(deleteState.savedAt)} />
      </div>
      <EventDayFields day={day} idPrefix={`resource-edit-day-${day.id}`} disabled={structureFieldsDisabled} />
      <div className={styles.eventDayStatus}>
        <ActionStatus savedAt={editState.savedAt} notice={editState.notice} />
        <ActionStatus savedAt={deleteState.savedAt} notice={deleteState.notice} />
      </div>
      <ResourceError message={editState.error} />
    </form>
    <form action={deleteAction}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="eventDayId" value={day.id} />
      <ConfirmDialog variant="sheet" nativeCheckbox open={deleteOpen && !deleteDisabled} level={1} title="刪除比賽日"
        body={`確定要刪除第 ${day.dayOrder} 天（${formatEventDate(day.date)}）嗎？`}
        impacts={['這一天的組別分配會一併刪除', '清除所有尚未開始的場次（含已鎖定場次）', '若有比分或進行中的比賽，刪除會被阻擋', '無法復原']}
        confirmType="submit" confirmLabel="刪除比賽日" confirmIcon="trash-2" danger
        busy={deletePending} error={deleteState.error} onClose={() => setDeletingSince(undefined)} />
    </form>
  </Card>;
}

function AddEventDayForm({
  tournamentId,
  revision,
  nextDate,
  addDisabled,
}: {
  tournamentId: string;
  revision: number;
  nextDate: string | null;
  addDisabled: boolean;
}) {
  const [state, action, pending] = useActionState(addEventDay, INITIAL_STATE);

  return (
    <Card padding="var(--space-5)" style={{ scrollMarginTop: 'var(--space-6)' }}>
      <form action={action} key={state.savedAt ?? 0} className={styles.addDayForm}>
        <input type="hidden" name="tournamentId" value={tournamentId} />

        <input type="hidden" name="revision" value={revision} />
        <Field label="日期" htmlFor="resource-day-date" required>
          <Input id="resource-day-date" name="date" type="date" defaultValue={nextDate ?? ''}
            min={FIRST_EVENT_DAY_DATE} max={LAST_EVENT_DAY_DATE} required disabled={addDisabled} />
        </Field>

        <div
          style={{
            display: 'grid',
            gap: 'var(--space-4)',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, calc(var(--space-32) * 1.25)), 1fr))',
          }}
        >
          <Field label="開始時間" htmlFor="resource-day-start" required hint="例如 0900 或 09:00。">
            <ClockInput
              id="resource-day-start"
              name="start"
              maxLength={5}
              placeholder="09:00"
              required
              disabled={addDisabled}
            />
          </Field>

          <Field label="結束時間" htmlFor="resource-day-end" required hint="可輸入 2400 表示 24:00。">
            <ClockInput
              id="resource-day-end"
              name="end"
              allowEndOfDay
              maxLength={5}
              placeholder="18:00 或 24:00"
              required
              disabled={addDisabled}
            />
          </Field>
        </div>

        <fieldset
          disabled={addDisabled}
          style={{
            display: 'grid',
            gap: 'var(--space-3)',
            border: 'var(--border-w) solid var(--border)',
            borderRadius: 'var(--radius-md)',
            padding: 'var(--space-4)',
            minInlineSize: 0,
          }}
        >
          <legend style={{ font: 'var(--fw-bold) var(--fs-2xs)/1 var(--font-mono)', color: 'var(--text-muted)' }}>
            可選休息時段
          </legend>
          <label
            htmlFor="resource-day-break-enabled"
            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-muted)' }}
          >
            <Checkbox native tone="ink" id="resource-day-break-enabled" name="breakEnabled" value="on" />
            設定一段休息
          </label>
          <div
            style={{
              display: 'grid',
              gap: 'var(--space-4)',
              gridTemplateColumns:
                'repeat(auto-fit, minmax(min(100%, calc(var(--space-32) * 1.25)), 1fr))',
            }}
          >
            <Field label="休息開始" htmlFor="resource-day-break-start" hint="勾選後必填。">
              <ClockInput
                id="resource-day-break-start"
                name="breakStart"
                maxLength={5}
                placeholder="12:00"
              />
            </Field>
            <Field label="休息分鐘" htmlFor="resource-day-break-minutes" hint="5–240 分鐘。">
              <Input
                id="resource-day-break-minutes"
                name="breakMinutes"
                type="number"
                min={LIMITS.breakMinutes.min}
                max={LIMITS.breakMinutes.max}
                step={1}
                placeholder="60"
              />
            </Field>
            <Field label="休息名稱" htmlFor="resource-day-break-label" hint="留空為「休息」。">
              <Input
                id="resource-day-break-label"
                name="breakLabel"
                maxLength={BREAK_LABEL_MAX_LENGTH}
                placeholder="午休"
              />
            </Field>
          </div>
        </fieldset>

        <ResourceError message={state.error} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <Button
            type="submit"
            variant="secondary"
            iconLeft="plus"
            loading={pending}
            disabled={addDisabled}
          >
            {pending ? '新增中' : '新增比賽日'}
          </Button>
          <ActionStatus savedAt={state.savedAt} />
        </div>
      </form>
    </Card>
  );
}

function AddCourtForm({ tournamentId, addDisabled }: { tournamentId: string; addDisabled: boolean }) {
  const [state, action, pending] = useActionState(addCourts, INITIAL_STATE);

  return (
    <form action={action} key={state.savedAt ?? 0} className={styles.addCourtForm} style={{ scrollMarginTop: 'var(--space-6)' }}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <div className={styles.addCourtRow}>
        <label htmlFor="resource-add-court-count">新增</label>
        <div className={styles.addCourtCount}>
          <Input
            id="resource-add-court-count"
            name="count"
            type="number"
            min={1}
            max={LIMITS.courts.max}
            defaultValue={1}
            required
            aria-label="新增場地數量"
            aria-describedby="resource-add-court-hint"
            disabled={addDisabled}
          />
        </div>
        <span aria-hidden="true">面，</span>
        <label htmlFor="resource-add-court-name">名稱</label>
        <div className={styles.addCourtName}>
          <Input
            id="resource-add-court-name"
            name="name"
            maxLength={COURT_NAME_MAX_LENGTH}
            placeholder={DEFAULT_COURT_NAME_PREFIX}
            aria-describedby="resource-add-court-hint"
            disabled={addDisabled}
          />
        </div>
        <span id="resource-add-court-hint" className={styles.meta}>
          ＋ 編號（留空用「{DEFAULT_COURT_NAME_PREFIX}」，一次 1–{LIMITS.courts.max} 面）
        </span>
        <Button
          type="submit"
          variant="secondary"
          iconLeft="plus"
          loading={pending}
          className={styles.addCourtSubmit}
          disabled={addDisabled}
        >
          {pending ? '新增中' : '新增場地'}
        </Button>
      </div>
      <ResourceError message={state.error} />
      <div className={styles.eventDayStatus}>
        <ActionStatus savedAt={state.savedAt} />
      </div>
    </form>
  );
}

function CourtControls({
  tournamentId,
  revision,
  court,
  deleteDisabled,
}: {
  tournamentId: string;
  revision: number;
  court: Court;
  deleteDisabled: boolean;
}) {
  const [deleteState, deleteAction, deletePending] = useActionState(deleteCourt, INITIAL_STATE);
  const [deletingSince, setDeletingSince] = useState<number | null | undefined>(undefined);
  const deleteOpen =
    deletingSince !== undefined && (deleteState.savedAt === deletingSince || deleteState.error !== null);

  const openDelete = () => setDeletingSince(deleteState.savedAt);
  const closeDelete = () => setDeletingSince(undefined);

  return (
    <div className={styles.courtItem}>
      <div style={{ display: 'grid', gap: 'var(--space-1)' }}>
        <div className={styles.courtItemRow}>
          <CourtNameForm tournamentId={tournamentId} court={court} />
          <IconButton
            icon="trash-2"
            variant="ghost"
            size="sm"
            disabled={deleteDisabled}
            aria-label={`刪除場地 ${court.courtNo}${court.name ? `「${court.name}」` : ''}`}
            onClick={openDelete}
          />
        </div>
        <ActionStatus savedAt={deleteState.savedAt} notice={deleteState.notice} />

        <form action={deleteAction} key={`delete-${revision}`}>
          <input type="hidden" name="tournamentId" value={tournamentId} />
          <input type="hidden" name="courtId" value={court.id} />
          <input type="hidden" name="revision" value={revision} />
          <ConfirmDialog variant="sheet" nativeCheckbox
            open={deleteOpen && !deleteDisabled} level={1} title={`刪除場地 ${court.courtNo}`}
            body={`確定要刪除場地 ${court.courtNo}${court.name ? `「${court.name}」` : ''} 嗎？`}
            impacts={['清除未開始的場次，較高場地號碼會往前遞補', '若有比分或進行中的比賽，刪除會被阻擋', '無法復原']}
            confirmType="submit" confirmLabel="刪除場地" confirmIcon="trash-2" danger
            busy={deletePending} error={deleteState.error} onClose={closeDelete} />
        </form>
      </div>
    </div>
  );
}

export function ResourceControls({
  tournamentId,
  revision,
  nextDate,
  hasDays,
  courts,
  days,
  isPublished = false,
  view = 'all',
}: {
  tournamentId: string;
  revision: number;
  nextDate: string | null;
  hasDays: boolean;
  courts: readonly Court[];
  days: readonly EventDay[];
  isPublished?: boolean;
  view?: 'resources' | 'all';
}) {
  const resourcePolicy = publishedSettingsPolicy('resources', isPublished);

  return (
    <div aria-label="賽事資源管理" className={styles.managementGrid} data-view={view}>
      <section id="event-days" className={view === 'resources' ? styles.managementPanel : styles.managementColumn}>
        {view === 'resources' && <div className={styles.panelHeader}>
          <h2>比賽日與休息時段</h2><span>{days.length} 天</span>
        </div>}
        <div className={view === 'resources' ? styles.managementList : styles.managementStack}>
          {days.map((day) => (
            <EventDayControls
              key={`${day.id}:${revision}`}
              tournamentId={tournamentId}
              revision={revision}
              day={day}
              deleteDisabled={resourcePolicy.deleteDisabled}
              structureFieldsDisabled={resourcePolicy.structureFieldsDisabled}
            />
          ))}
          <details className={styles.addDetails} open={!hasDays}>
            <summary><Icon name="plus" size={16} /> 新增比賽日</summary>
            <AddEventDayForm
              tournamentId={tournamentId}
              nextDate={nextDate}
              revision={revision}
              addDisabled={resourcePolicy.addDisabled || days.length >= MAX_EVENT_DAYS}
            />
          </details>
        </div>
        <p className={styles.panelNote}>修改開放時間或休息時段可能清除未開始的場次；有比分或進行中的比賽會擋住修改。</p>
      </section>
      <section id="courts" className={view === 'resources' ? styles.managementPanel : styles.managementColumn}>
        {view === 'resources' && <div className={styles.panelHeader}>
          <h2>場地 <span className={styles.panelCount}>{courts.length}／{LIMITS.courts.max}</span></h2>
          <span>點名稱即可修改，自動儲存</span>
        </div>}
        {courts.length === 0 && <EmptyState icon="map-pin" title="尚無場地" body="至少需要 1 個場地才能產生賽程。" />}
        <div className={view === 'resources' ? styles.courtsList : styles.managementStack}>
          {courts.map((court) => (
            <CourtControls
              key={court.id}
              tournamentId={tournamentId}
              revision={revision}
              court={court}
              deleteDisabled={resourcePolicy.deleteDisabled}
            />
          ))}
        </div>
        <AddCourtForm tournamentId={tournamentId} addDisabled={resourcePolicy.addDisabled} />
        <p className={styles.panelNote}>刪除場地會清除未開始的場次並重新編號；有比分或進行中的場次會擋住刪除。</p>
      </section>
    </div>
  );
}
