'use client';

import { useId, useRef, useState } from 'react';
import { Callout, Badge, Button, Card, Field, Icon, IconButton, Input } from '@/ds';
import { ClockInput } from '@/components/ClockInput';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useSettingsAutosave } from './useSettingsAutosave';
import { SettingsReloadAction, settingsConflictMessage } from './SettingsReloadAction';
import type { EventDay } from '@/lib/divisions/types';
import {
  addCalendarDays, BREAK_LABEL_MAX_LENGTH, eventDayDateError, FIRST_EVENT_DAY_DATE, LAST_EVENT_DAY_DATE, MAX_EVENT_DAYS,
  validateEventDayInput, validateEventDaySequence, validateExistingEventDayInput,
} from '@/lib/divisions/validate';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import { saveBarTarget, useSaveBarReveal } from '@/lib/reveal-above-save-bar';
import { formatResourceClock } from '@/lib/schedule-prerequisites';
import { formatSettingsDayDate, isDaysComplete } from '@/lib/settings-steps';
import { LIMITS } from '@/lib/stages/config';
import { withLockedMatchImpact } from '@/lib/stages/schedule-edit-model';
import { addEventDay, deleteEventDay, editEventDay, type ResourceWriteState } from '../resource-actions';
import { extractClearedMatchesNotice, type AutosavePhase } from './SettingsBasicStep';
import { useResourceRevisions } from './useResourceRevisions';
import styles from './SettingsWorkspace.module.css';

const INITIAL_ACTION: ResourceWriteState = { error: null, savedAt: null };
const UNCONFIRMED_SAVE = '無法確認儲存結果，請重新整理。';

interface DayBreakDraft {
  key: string;
  start: string;
  minutes: string;
  label: string;
}

interface DayDraft {
  date: string;
  start: string;
  end: string;
  breaks: DayBreakDraft[];
}

function initialDayDraft(day: EventDay): DayDraft {
  return {
    date: day.date,
    start: formatResourceClock(day.startMinute),
    end: formatResourceClock(day.endMinute),
    breaks: day.breaks.map((entry, index) => ({
      key: `existing-${day.id}-${index}`,
      start: formatResourceClock(entry.startMinute),
      minutes: String(entry.durationMinutes),
      label: entry.label ?? '',
    })),
  };
}

function sameDayDraft(a: DayDraft, b: DayDraft): boolean {
  if (a.date !== b.date || a.start !== b.start || a.end !== b.end || a.breaks.length !== b.breaks.length) {
    return false;
  }
  return a.breaks.every((entry, index) => {
    const other = b.breaks[index];
    return entry.start === other.start && entry.minutes === other.minutes && entry.label === other.label;
  });
}

function validateDayDraft(draft: DayDraft) {
  return validateExistingEventDayInput({
    start: draft.start,
    end: draft.end,
    breakStarts: draft.breaks.map((entry) => entry.start),
    breakMinutes: draft.breaks.map((entry) => entry.minutes),
    breakLabels: draft.breaks.map((entry) => entry.label),
  });
}

function DayCard({
  tournamentId,
  revision,
  day,
  days,
  structureFieldsDisabled,
  deleteDisabled,
  unstartedMatchCount,
  lockedMatchCount,
  specimenMode,
  revisions,
  onStatusChange,
  onLiveDayCountChange,
}: {
  tournamentId: string;
  revision: number;
  day: EventDay;
  days: readonly EventDay[];
  structureFieldsDisabled: boolean;
  deleteDisabled: boolean;
  unstartedMatchCount: number;
  lockedMatchCount?: number;
  specimenMode: boolean;
  revisions: ReturnType<typeof useResourceRevisions>;
  onStatusChange?: (phase: AutosavePhase, notice?: string | null) => void;
  onLiveDayCountChange?: (delta: number) => void;
}) {
  const [pendingConfirmDraft, setPendingConfirmDraft] = useState<DayDraft | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const breakId = useId();
  const nextBreakSeq = useRef(0);
  const confirmedDraft = useRef<DayDraft | null>(null);

  const serverDraft = initialDayDraft(day);

  const state = useSettingsAutosave<DayDraft, number>(
    day.id,
    serverDraft,
    revision,
    async (value, currentToken, { canWrite }) => {
      const dateError = eventDayDateError(value.date, days, day.id);
      if (dateError !== null) return { ok: false, error: dateError };
      const validated = validateDayDraft(value);
      if (!validated.ok) {
        return { ok: false, error: validated.error };
      }

      const confirmed = confirmedDraft.current === value;
      confirmedDraft.current = null;
      if (unstartedMatchCount > 0 && !confirmed && !specimenMode) {
        setConfirmError(null);
        setPendingConfirmDraft(value);
        return { ok: false, block: 'confirmation', error: '修改比賽日會清除尚未開始的賽程，請先確認。' };
      }

      if (specimenMode) {
        return { ok: true, token: currentToken + 1, value };
      }

      let started = false;
      const result = await revisions.enqueue(async () => {
        if (!canWrite()) return { error: UNCONFIRMED_SAVE, savedAt: null };
        started = true;
        const submittedRevision = revisions.latest(currentToken, day.id);
        const data = new FormData();
        data.set('tournamentId', tournamentId);
        data.set('revision', String(submittedRevision));
        data.set('eventDayId', day.id);
        data.set('date', value.date);
        data.set('start', value.start);
        data.set('end', value.end);
        for (const entry of value.breaks) {
          data.append('breakStart', entry.start);
          data.append('breakMinutes', entry.minutes);
          data.append('breakLabel', entry.label);
        }

        const result = await editEventDay(INITIAL_ACTION, data);
        if (result.error) return result;
        if (result.revision === undefined) return { error: UNCONFIRMED_SAVE, savedAt: null };
        revisions.acknowledgeWrite(submittedRevision, result.revision, day.id);
        return result;
      });
      if (!started) return { ok: false, canceled: true };
      if (result.error || result.revision === undefined) {
        return { ok: false, error: result.error ?? UNCONFIRMED_SAVE, block: result.conflict ? 'conflict' : undefined };
      }
      return { ok: true, token: result.revision, value, notice: extractClearedMatchesNotice(result.notice) };
    },
    sameDayDraft,
  );

  const flushDay = (immediateDraft?: DayDraft) => {
    if (structureFieldsDisabled || !state.canWrite()) return;
    if (immediateDraft) {
      state.editor.edit(immediateDraft);
    }
    if (!state.editor.getSnapshot().dirty) {
      reportAutosave?.('idle');
      return;
    }

    const saving = state.flush();
    reportAutosave?.(state.editor.getSnapshot().phase);
    void saving.then(() => {
      const after = state.editor.getSnapshot();
      reportAutosave?.(after.phase, after.notice);
    });
  };

  const handleConfirmDayEdit = async () => {
    if (!pendingConfirmDraft || confirmBusy || !state.canWrite()) return;
    const current = state.editor.getSnapshot();
    if (!current.dirty || current.block === 'conflict') return;
    if (pendingConfirmDraft !== current.value) {
      setPendingConfirmDraft(current.value);
      return;
    }
    setConfirmBusy(true);
    setConfirmError(null);
    confirmedDraft.current = pendingConfirmDraft;
    reportAutosave?.('saving');

    if (current.block === 'confirmation') await state.editor.confirm();
    else await state.flush();
    const after = state.editor.getSnapshot();
    confirmedDraft.current = null;
    setConfirmBusy(false);

    if (after.block === 'confirmation') return;
    if (after.phase === 'error' && after.block !== 'conflict') {
      setConfirmError(after.error ?? '無法儲存');
    } else {
      setPendingConfirmDraft(null);
    }
    reportAutosave?.(after.phase, after.notice);
  };

  const handleDeleteDay = async () => {
    if (deleteRevision === null || deleteDisabled || deleteBusy) return;
    if (specimenMode) {
      setDeleteRevision(null);
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    onStatusChange?.('saving');

    try {
      const result = await revisions.enqueueDeletion(deleteRevision, day.id, (submittedRevision) => {
        const data = new FormData();
        data.set('tournamentId', tournamentId);
        data.set('revision', String(submittedRevision));
        data.set('eventDayId', day.id);
        return deleteEventDay(INITIAL_ACTION, data);
      });
      if (result.error) {
        setDeleteError(result.error);
        onStatusChange?.('error');
      } else {
        setDeleteRevision(null);
        onLiveDayCountChange?.(-1);
        onStatusChange?.('saved', extractClearedMatchesNotice(result.notice));
      }
    } catch {
      setDeleteError('無法刪除比賽日，請稍後再試。');
      onStatusChange?.('error');
    } finally {
      setDeleteBusy(false);
    }
  };

  const reportAutosave = state.coordinated ? undefined : onStatusChange;

  const updateBreakField = (key: string, field: keyof Omit<DayBreakDraft, 'key'>, value: string) => {
    const nextBreaks = state.value.breaks.map((entry) => (
      entry.key === key ? { ...entry, [field]: value } : entry
    ));
    state.editor.edit({ ...state.value, breaks: nextBreaks });
    reportAutosave?.('draft');
  };

  const toggleHasBreak = (checked: boolean) => {
    if (structureFieldsDisabled) return;
    if (!checked) {
      const nextDraft: DayDraft = { ...state.value, breaks: [] };
      flushDay(nextDraft);
      return;
    }
    nextBreakSeq.current += 1;
    const nextDraft: DayDraft = {
      ...state.value,
      breaks: [
        {
          key: `new-${breakId}-${nextBreakSeq.current}`,
          start: '12:00',
          minutes: '60',
          label: '午休',
        },
      ],
    };
    state.editor.edit(nextDraft);
    reportAutosave?.('draft');
    const validated = validateDayDraft(nextDraft);
    if (validated.ok && unstartedMatchCount === 0) {
      flushDay(nextDraft);
    }
  };

  const addBreak = () => {
    if (structureFieldsDisabled || state.value.breaks.length >= 16) return;
    nextBreakSeq.current += 1;
    const nextDraft: DayDraft = {
      ...state.value,
      breaks: [
        ...state.value.breaks,
        {
          key: `new-${breakId}-${nextBreakSeq.current}`,
          start: '15:00',
          minutes: '30',
          label: '休息',
        },
      ],
    };
    state.editor.edit(nextDraft);
    reportAutosave?.('draft');
  };

  const removeBreak = (key: string) => {
    if (structureFieldsDisabled) return;
    const nextDraft: DayDraft = {
      ...state.value,
      breaks: state.value.breaks.filter((entry) => entry.key !== key),
    };
    flushDay(nextDraft);
  };

  const hasBreaks = state.value.breaks.length > 0;
  const firstBreak = state.value.breaks[0] ?? null;
  const awaitingConfirm = state.dirty && state.block !== 'conflict'
    && (state.block === 'confirmation' || state.block === 'confirmation-dismissed' || pendingConfirmDraft !== null);

  const requestReveal = useSaveBarReveal((request: { draft: DayDraft; day: EventDay; revision: number }) => {
    if (request.day !== day || request.revision !== revision || !state.canWrite() || structureFieldsDisabled
      || pendingConfirmDraft !== null || !awaitingConfirm || state.block !== 'confirmation-dismissed'
      || state.value !== request.draft) return null;

    const form = document.getElementById(`settings-day-${day.id}-start`)?.closest('form');
    return saveBarTarget(form?.querySelector<HTMLElement>('[data-f6-day-row]'));
  });

  return (
    <Card className={styles.card} padding="0">
      <div className={styles.cardHeader}>
        <h3>第 {day.dayOrder} 天</h3>
        <span className={styles.spacer} />
        <Button
            iconLeft="x"
            iconSize={14}
            variant="ghost"
            size="sm"
            type="button"
            disabled={deleteDisabled}
            aria-label={`刪除第 ${day.dayOrder} 天 ${formatSettingsDayDate(day.date)}`}
            onClick={() => {
              setDeleteError(null);
              setDeleteRevision(revision);
            }}
          >
            刪除
        </Button>
      </div>

      <form
        className={styles.cardBody}
        onSubmit={(event) => {
          event.preventDefault();
          flushDay();
        }}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (unstartedMatchCount > 0 && !specimenMode && state.deferPointerBlur(flushDay)) return;
          flushDay();
        }}
      >
        <div className={styles.dayGrid}>
          <Field label="日期" htmlFor={`settings-day-${day.id}-date`} required>
            <Input
              id={`settings-day-${day.id}-date`}
              type="date"
              aria-label={`第 ${day.dayOrder} 天日期`}
              min={FIRST_EVENT_DAY_DATE}
              max={LAST_EVENT_DAY_DATE}
              value={state.value.date}
              disabled={structureFieldsDisabled}
              onChange={(event) => {
                state.editor.edit({ ...state.value, date: event.target.value });
                reportAutosave?.('draft');
              }}
            />
          </Field>

          <Field label="開始時間" htmlFor={`settings-day-${day.id}-start`} required>
            <ClockInput
              id={`settings-day-${day.id}-start`}
              value={state.value.start}
              maxLength={5}
              disabled={structureFieldsDisabled}
              onChange={(event) => {
                state.editor.edit({ ...state.value, start: event.target.value });
                reportAutosave?.('draft');
              }}
              onValueChange={(value) => {
                state.editor.edit({ ...state.value, start: value });
              }}
            />
          </Field>

          <Field label="結束時間" htmlFor={`settings-day-${day.id}-end`} required>
            <ClockInput
              id={`settings-day-${day.id}-end`}
              value={state.value.end}
              allowEndOfDay
              maxLength={5}
              disabled={structureFieldsDisabled}
              onChange={(event) => {
                state.editor.edit({ ...state.value, end: event.target.value });
                reportAutosave?.('draft');
              }}
              onValueChange={(value) => {
                state.editor.edit({ ...state.value, end: value });
              }}
            />
          </Field>

          <div className={styles.breakBox}>
            <div className={styles.breakMainRow}>
              <label
                htmlFor={`settings-day-${day.id}-has-break`}
                className={styles.breakCheckLabel}
                data-disabled={structureFieldsDisabled}
              >
                <span className={styles.inkCheckbox} data-checked={hasBreaks}>
                  <input
                    id={`settings-day-${day.id}-has-break`}
                    type="checkbox"
                    checked={hasBreaks}
                    disabled={structureFieldsDisabled}
                    onChange={(event) => toggleHasBreak(event.target.checked)}
                  />
                  {hasBreaks && <Icon name="check" size={14} strokeWidth={3} />}
                </span>
                <span>中午休息</span>
              </label>

              {firstBreak && (
                <>
                  <Field label="開始" htmlFor={`settings-day-${day.id}-break-0-start`}>
                    <ClockInput
                      id={`settings-day-${day.id}-break-0-start`}
                      value={firstBreak.start}
                      maxLength={5}
                      disabled={structureFieldsDisabled}
                      onChange={(event) => updateBreakField(firstBreak.key, 'start', event.target.value)}
                      onValueChange={(value) => updateBreakField(firstBreak.key, 'start', value)}
                    />
                  </Field>

                  <Field label="時長" htmlFor={`settings-day-${day.id}-break-0-minutes`}>
                    <div className={styles.minutesControl}>
                      <Input
                        id={`settings-day-${day.id}-break-0-minutes`}
                        type="number"
                        inputMode="numeric"
                        min={LIMITS.breakMinutes.min}
                        max={LIMITS.breakMinutes.max}
                        step={1}
                        value={firstBreak.minutes}
                        disabled={structureFieldsDisabled}
                        onChange={(event) => updateBreakField(firstBreak.key, 'minutes', event.target.value)}
                      />
                      <span className={styles.minutesUnit} aria-hidden="true">分鐘</span>
                    </div>
                  </Field>

                  <Field label="名稱" htmlFor={`settings-day-${day.id}-break-0-label`}>
                    <Input
                      id={`settings-day-${day.id}-break-0-label`}
                      value={firstBreak.label}
                      maxLength={BREAK_LABEL_MAX_LENGTH}
                      placeholder="午休"
                      disabled={structureFieldsDisabled}
                      onChange={(event) => updateBreakField(firstBreak.key, 'label', event.target.value)}
                    />
                  </Field>
                </>
              )}
            </div>

            {state.value.breaks.slice(1).map((entry, offset) => {
              const index = offset + 1;
              return (
                <div key={entry.key} className={styles.breakExtraRow}>
                  <Field label={`第 ${index + 1} 段開始`} htmlFor={`settings-day-${day.id}-break-${index}-start`}>
                    <ClockInput
                      id={`settings-day-${day.id}-break-${index}-start`}
                      value={entry.start}
                      maxLength={5}
                      disabled={structureFieldsDisabled}
                      onChange={(event) => updateBreakField(entry.key, 'start', event.target.value)}
                      onValueChange={(value) => updateBreakField(entry.key, 'start', value)}
                    />
                  </Field>

                  <Field label="時長" htmlFor={`settings-day-${day.id}-break-${index}-minutes`}>
                    <div className={styles.minutesControl}>
                      <Input
                        id={`settings-day-${day.id}-break-${index}-minutes`}
                        type="number"
                        inputMode="numeric"
                        min={LIMITS.breakMinutes.min}
                        max={LIMITS.breakMinutes.max}
                        step={1}
                        value={entry.minutes}
                        disabled={structureFieldsDisabled}
                        onChange={(event) => updateBreakField(entry.key, 'minutes', event.target.value)}
                      />
                      <span className={styles.minutesUnit} aria-hidden="true">分鐘</span>
                    </div>
                  </Field>

                  <Field label="名稱" htmlFor={`settings-day-${day.id}-break-${index}-label`}>
                    <Input
                      id={`settings-day-${day.id}-break-${index}-label`}
                      value={entry.label}
                      maxLength={BREAK_LABEL_MAX_LENGTH}
                      placeholder="休息"
                      disabled={structureFieldsDisabled}
                      onChange={(event) => updateBreakField(entry.key, 'label', event.target.value)}
                    />
                  </Field>

                  <IconButton
                    icon="trash-2"
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={structureFieldsDisabled}
                    aria-label={`移除第 ${index + 1} 段休息`}
                    onClick={() => removeBreak(entry.key)}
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
                disabled={structureFieldsDisabled || state.value.breaks.length >= 16}
                onClick={addBreak}
              >
                新增休息時段
              </Button>
              <span className={styles.breakHint}>{state.value.breaks.length}／16 段</span>
            </div>
          </div>
        </div>

        {((state.phase === 'error' && state.error && !awaitingConfirm) || awaitingConfirm) && (
          <div className={styles.dayCardFooter}>
            {state.phase === 'error' && state.error && !awaitingConfirm && (
              <Callout
                tone="danger"
                role="alert"
                title="比賽日未儲存"
                body={state.block === 'conflict' ? settingsConflictMessage(state.error) : state.error}
                action={state.block === 'conflict' ? <SettingsReloadAction /> : undefined}
              />
            )}
            {awaitingConfirm && (
              <div className={styles.dayPendingNotice} data-f6-day-row>
                <span className={styles.inlineNote}>有修改尚未儲存</span>
                <div className={styles.bottomActions}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setPendingConfirmDraft(null);
                      setConfirmError(null);
                      state.editor.discard();
                      reportAutosave?.('idle');
                    }}
                  >
                    捨棄修改
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setConfirmError(null);
                      state.editor.setConfirmationOpen(true);
                      setPendingConfirmDraft(state.editor.getSnapshot().value);
                    }}
                  >
                    確認並儲存
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </form>

      <ConfirmDialog
        variant="sheet" nativeCheckbox
        open={pendingConfirmDraft !== null && !structureFieldsDisabled}
        level={1}
        title={`修改第 ${day.dayOrder} 天（${formatSettingsDayDate(day.date)}）`}
        impacts={withLockedMatchImpact([
          `目前有 ${unstartedMatchCount.toLocaleString('zh-TW')} 場尚未開始的賽程會一併清除`,
          '若有比分或進行中的比賽，無法修改',
          '修改後請回「賽程」步驟重新產生',
        ], lockedMatchCount)}
        confirmType="button"
        confirmLabel="清除並儲存"
        confirmIcon="save"
        danger
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void handleConfirmDayEdit()}
        onClose={() => {
          if (!confirmBusy) {
            if (pendingConfirmDraft !== null && !structureFieldsDisabled) {
              requestReveal({ draft: pendingConfirmDraft, day, revision });
            }
            setPendingConfirmDraft(null);
            state.editor.setConfirmationOpen(false);
            reportAutosave?.('draft');
          }
        }}
      />

      <ConfirmDialog
          variant="sheet" nativeCheckbox
          open={deleteRevision !== null && !deleteDisabled}
          level={1}
          title="刪除比賽日"
          body={`確定要刪除第 ${day.dayOrder} 天（${formatSettingsDayDate(day.date)}）嗎？`}
          impacts={withLockedMatchImpact([
            '這一天的組別分配會一併刪除',
            ...(unstartedMatchCount > 0
              ? [`一併清除 ${unstartedMatchCount.toLocaleString('zh-TW')} 場尚未開始的賽程`]
              : []),
            '若有比分或進行中的比賽，刪除會被阻擋',
            '無法復原',
          ], lockedMatchCount)}
          confirmType="button"
          confirmLabel="刪除比賽日"
          confirmIcon="trash-2"
          danger
          busy={deleteBusy}
          error={deleteError}
          onConfirm={() => void handleDeleteDay()}
          onClose={() => {
            if (!deleteBusy) setDeleteRevision(null);
          }}
      />
    </Card>
  );
}

export function SettingsDaysStep({
  tournamentId,
  revision,
  days: serverDays,
  nextDate: serverNextDate,
  isPublished,
  unstartedMatchCount,
  lockedMatchCount,
  specimenMode = false,
  onStatusChange,
  onLiveDayCountChange,
}: {
  tournamentId: string;
  revision: number;
  days: readonly EventDay[];
  nextDate: string | null;
  isPublished: boolean;
  unstartedMatchCount: number;
  lockedMatchCount?: number;
  specimenMode?: boolean;
  onStatusChange?: (phase: AutosavePhase, notice?: string | null) => void;
  onLiveDayCountChange?: (count: number) => void;
}) {
  const policy = publishedSettingsPolicy('resources', isPublished);
  const revisions = useResourceRevisions(tournamentId, revision);
  const visibleDays = serverDays.filter((day) => !revisions.isDeleted(day.id, revision));
  const days = visibleDays.length === serverDays.length ? visibleDays
    : visibleDays.map((day, index) => day.dayOrder === index + 1 ? day : { ...day, dayOrder: index + 1 });
  const remainingSequence = days.length === serverDays.length ? null : validateEventDaySequence(days);
  const suggestedDate = remainingSequence === null ? serverNextDate : remainingSequence.ok ? remainingSequence.nextDate : null;
  const [addedDates, setAddedDates] = useState<readonly { date: string; revision: number }[]>([]);
  const datesPendingRefresh = addedDates.filter((day) => day.revision > revision);
  const dateRows = [...days, ...datesPendingRefresh.map(({ date }) => ({ id: date, date }))];
  const latestDate = datesPendingRefresh.length > 0 ? dateRows.map(({ date }) => date).sort().at(-1) : undefined;
  const nextDate = latestDate === undefined ? suggestedDate : addCalendarDays(latestDate, 1);
  const hasDays = days.length > 0;
  const [addOpen, setAddOpen] = useState(!hasDays);
  const [newDate, setNewDate] = useState<string | null>(null);
  const [newStart, setNewStart] = useState('09:00');
  const [newEnd, setNewEnd] = useState('18:00');
  const [newBreakEnabled, setNewBreakEnabled] = useState(true);
  const [newBreakStart, setNewBreakStart] = useState('12:00');
  const [newBreakMinutes, setNewBreakMinutes] = useState('60');
  const [newBreakLabel, setNewBreakLabel] = useState('午休');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addConflict, setAddConflict] = useState(false);
  const candidateDate = newDate ?? nextDate ?? '';
  const addDisabled = policy.addDisabled || dateRows.length >= MAX_EVENT_DAYS;

  const done = isDaysComplete(days.length);

  const handleAddDay = async () => {
    if (addBusy || addDisabled) return;

    setAddConflict(false);
    const dateError = eventDayDateError(candidateDate, dateRows);
    if (dateError !== null) {
      setAddError(dateError);
      onStatusChange?.('error');
      return;
    }
    const validated = validateEventDayInput({
      date: candidateDate,
      start: newStart,
      end: newEnd,
      breakEnabled: newBreakEnabled,
      breakStart: newBreakStart,
      breakMinutes: newBreakMinutes,
      breakLabel: newBreakLabel,
    });
    if (!validated.ok) {
      setAddError(validated.error);
      onStatusChange?.('error');
      return;
    }

    if (specimenMode) {
      setAddOpen(false);
      setAddError(null);
      return;
    }

    setAddBusy(true);
    setAddError(null);
    onStatusChange?.('saving');

    const data = new FormData();
    data.set('tournamentId', tournamentId);
    data.set('date', candidateDate);
    data.set('start', newStart);
    data.set('end', newEnd);
    if (newBreakEnabled) {
      data.set('breakEnabled', 'on');
      data.set('breakStart', newBreakStart);
      data.set('breakMinutes', newBreakMinutes);
      data.set('breakLabel', newBreakLabel);
    }

    try {
      const result = await revisions.enqueue(async () => {
        const submittedRevision = revisions.latest(revision);
        data.set('revision', String(submittedRevision));
        const result = await addEventDay(INITIAL_ACTION, data);
        if (!result.error && result.revision !== undefined) {
          revisions.acknowledgeWrite(submittedRevision, result.revision);
        }
        return result;
      });
      if (result.error) {
        setAddError(result.conflict ? settingsConflictMessage(result.error) : result.error);
        setAddConflict(result.conflict === true);
        onStatusChange?.('error');
      } else {
        setAddOpen(false);
        setNewDate(null);
        if (result.revision !== undefined) {
          const acknowledgedRevision = result.revision;
          setAddedDates((previous) => [...previous.filter((day) => day.revision > revision),
            { date: candidateDate, revision: acknowledgedRevision }]);
        }
        onLiveDayCountChange?.(dateRows.length + 1);
        onStatusChange?.('saved');
      }
    } catch {
      setAddError('無法新增比賽日，請稍後再試。');
      onStatusChange?.('error');
    } finally {
      setAddBusy(false);
    }
  };

  return (
    <div className={styles.content}>
      <div className={styles.pageHeader}>
        <h2>比賽日與休息</h2>
        <span className={styles.headerCount}>
          <span>{days.length}</span> 天
        </span>
        <span className={styles.spacer} />
        <Badge tone={done ? 'success' : 'neutral'} variant="soft" size="md">
          {done && <Icon name="check" size={14} />}
          <span>{done ? '完成' : '未完成'}</span>
        </Badge>
      </div>

      {days.map((day) => (
        <DayCard
          key={day.id}
          tournamentId={tournamentId}
          revision={revision}
          day={day}
          days={days}
          structureFieldsDisabled={policy.structureFieldsDisabled}
          deleteDisabled={policy.deleteDisabled}
          unstartedMatchCount={unstartedMatchCount}
          lockedMatchCount={lockedMatchCount}
          specimenMode={specimenMode}
          revisions={revisions}
          onStatusChange={onStatusChange}
          onLiveDayCountChange={(delta) => onLiveDayCountChange?.(Math.max(0, days.length + delta))}
        />
      ))}

      {hasDays && !addOpen && (
        <Button
          type="button"
          variant="secondary"
          iconLeft="plus"
          className={styles.addDayButton}
          disabled={addDisabled}
          onClick={() => {
            setAddError(null);
            setAddOpen(true);
          }}
        >
          新增比賽日
        </Button>
      )}

      {(!hasDays || addOpen) && (
        <Card className={styles.card} padding="0">
          <div className={styles.cardHeader}>
            <h3>新增比賽日</h3>
            <span className={styles.spacer} />
            {hasDays && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setAddOpen(false);
                  setAddError(null);
                }}
              >
                收合
              </Button>
            )}
          </div>

          <form
            className={`${styles.cardBody} ${styles.formGrid}`}
            onSubmit={(event) => {
              event.preventDefault();
              void handleAddDay();
            }}
          >
            <div className={styles.dayGrid}>
              <Field label="日期" htmlFor="settings-new-day-date" required>
                <Input
                  id="settings-new-day-date"
                  type="date"
                  aria-label="新增比賽日日期"
                  min={FIRST_EVENT_DAY_DATE}
                  max={LAST_EVENT_DAY_DATE}
                  value={candidateDate}
                  disabled={addDisabled}
                  onChange={(event) => {
                    setNewDate(event.target.value);
                    if (addError !== null && !addConflict) {
                      setAddError(null);
                      onStatusChange?.('draft');
                    }
                  }}
                />
              </Field>

              <Field label="開始時間" htmlFor="settings-new-day-start" required>
                <ClockInput
                  id="settings-new-day-start"
                  value={newStart}
                  maxLength={5}
                  disabled={policy.addDisabled}
                  onChange={(event) => setNewStart(event.target.value)}
                  onValueChange={setNewStart}
                />
              </Field>

              <Field label="結束時間" htmlFor="settings-new-day-end" required>
                <ClockInput
                  id="settings-new-day-end"
                  value={newEnd}
                  allowEndOfDay
                  maxLength={5}
                  disabled={policy.addDisabled}
                  onChange={(event) => setNewEnd(event.target.value)}
                  onValueChange={setNewEnd}
                />
              </Field>

              <div className={styles.breakBox}>
                <div className={styles.breakMainRow}>
                  <label
                    htmlFor="settings-new-day-has-break"
                    className={styles.breakCheckLabel}
                    data-disabled={policy.addDisabled}
                  >
                    <span className={styles.inkCheckbox} data-checked={newBreakEnabled}>
                      <input
                        id="settings-new-day-has-break"
                        type="checkbox"
                        checked={newBreakEnabled}
                        disabled={policy.addDisabled}
                        onChange={(event) => setNewBreakEnabled(event.target.checked)}
                      />
                      {newBreakEnabled && <Icon name="check" size={14} strokeWidth={3} />}
                    </span>
                    <span>中午休息</span>
                  </label>

                  {newBreakEnabled && (
                    <>
                      <Field label="開始" htmlFor="settings-new-day-break-start">
                        <ClockInput
                          id="settings-new-day-break-start"
                          value={newBreakStart}
                          maxLength={5}
                          disabled={policy.addDisabled}
                          onChange={(event) => setNewBreakStart(event.target.value)}
                          onValueChange={setNewBreakStart}
                        />
                      </Field>

                      <Field label="時長" htmlFor="settings-new-day-break-minutes">
                        <div className={styles.minutesControl}>
                          <Input
                            id="settings-new-day-break-minutes"
                            type="number"
                            inputMode="numeric"
                            min={LIMITS.breakMinutes.min}
                            max={LIMITS.breakMinutes.max}
                            step={1}
                            value={newBreakMinutes}
                            disabled={policy.addDisabled}
                            onChange={(event) => setNewBreakMinutes(event.target.value)}
                          />
                          <span className={styles.minutesUnit} aria-hidden="true">分鐘</span>
                        </div>
                      </Field>

                      <Field label="名稱" htmlFor="settings-new-day-break-label">
                        <Input
                          id="settings-new-day-break-label"
                          value={newBreakLabel}
                          maxLength={BREAK_LABEL_MAX_LENGTH}
                          placeholder="午休"
                          disabled={policy.addDisabled}
                          onChange={(event) => setNewBreakLabel(event.target.value)}
                        />
                      </Field>
                    </>
                  )}
                </div>
              </div>
            </div>

            {addError && <Callout tone="danger" role="alert" title="無法新增比賽日" body={addError}
              action={addConflict ? <SettingsReloadAction /> : undefined} />}

            <div>
              <Button type="submit" variant="secondary" iconLeft="plus" loading={addBusy} disabled={addDisabled}>
                {addBusy ? '新增中' : '新增比賽日'}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
