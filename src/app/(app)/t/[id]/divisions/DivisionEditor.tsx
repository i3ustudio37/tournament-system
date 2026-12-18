'use client';

import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Callout, Badge, Button, CourtTile, DayOptionRow, Field, Icon, Input, Select } from '@/ds';
import { ClockInput } from '@/components/ClockInput';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { formatClockMinute, normalizeClockText } from '@/lib/clock-text';
import { saveBarTarget, useSaveBarReveal } from '@/lib/reveal-above-save-bar';
import {
  buildDeleteDivisionConfirm,
  buildDivisionAllocationConfirm,
} from '@/lib/confirm-impact';
import {
  divisionIncompleteReason,
  shortDateWithWeekday,
  type DivisionDraft,
  type DraftWindow,
} from '@/lib/divisions/board';
import {
  PLAY_FORMAT_OPTIONS,
  detailsDraftChanged,
  detailsDraftFields,
  initialDetailsDraft,
  validateDetailsDraft,
  type DivisionDetailsDraft,
} from '@/lib/divisions/details-draft';
import type { DivisionDraftRegistry, DivisionEditorNavigation } from '@/lib/divisions/draft-scope';
import type { AllocationRevision } from '@/lib/divisions/allocation-revision';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import {
  DIVISION_NAME_MAX_LENGTH,
  DIVISION_RULES_LIMITS,
  MAX_DIVISION_WINDOWS_PER_DAY,
  validateDivisionName,
  type DivisionRulesDetails,
} from '@/lib/divisions/validate';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import {
  deleteDivision,
  renameDivision,
  updateDivisionRulesDetails,
  type ResourceWriteState,
} from '../resource-actions';
import type { DivisionSnapshot, EnqueueDivisionWrite } from '../DivisionBoard';
import { SettingsReloadAction } from '../settings/SettingsReloadAction';
import { useDivisionAllocation } from './useDivisionAllocation';
import { useDivisionMetadata } from './useDivisionMetadata';
import styles from './DivisionWorkspace.module.css';

const INITIAL: ResourceWriteState = { error: null, savedAt: null };

export type DivisionSavePhase =
  | 'idle'
  | 'draft'
  | 'saving'
  | 'saved'
  | 'error'
  | 'pending_confirm';

const courtLabel = (court: Court) => (court.name?.trim() ? court.name : `場地 ${court.courtNo}`);

export function DivisionEditor({
  tournamentId,
  division,
  existingDivisionNames = [],
  courts: snapshotCourts,
  days: snapshotDays,
  teamCount,
  stageCount,
  unstartedMatchCount,
  lockedMatchCount,
  isPublished,
  autoFocusName,
  copying,
  copyError,
  specimenMode,
  getRevision,
  snapshotRevision,
  version,
  getVersion,
  enqueueWrite,
  registry,
  registerNavigation,
  onEdit,
  onNavigateLink,
  onStatusChange,
  onCopy,
  onDeleted,
  onAutoFocused,
  onRefresh,
  onSpecimenDivisionUpdate,
}: {
  tournamentId: string;
  division: Division;
  existingDivisionNames?: readonly string[];
  courts: readonly Court[];
  days: readonly EventDay[];
  teamCount: number | undefined;
  stageCount: number | undefined;
  unstartedMatchCount: number;
  lockedMatchCount?: number;
  isPublished: boolean;
  autoFocusName: boolean;
  copying: boolean;
  copyError: string | null;
  specimenMode: boolean;
  getRevision: () => number;
  snapshotRevision: number;
  version: AllocationRevision<DivisionSnapshot>;
  getVersion: () => AllocationRevision<DivisionSnapshot>;
  enqueueWrite: EnqueueDivisionWrite;
  registry: DivisionDraftRegistry;
  registerNavigation: (editor: DivisionEditorNavigation) => () => void;
  onEdit: () => void;
  onNavigateLink: (href: string, event: { preventDefault: () => void }) => void;
  onStatusChange: (phase: DivisionSavePhase, notice?: string | null) => void;
  onCopy: (divisionId: string) => void;
  onDeleted: (division: Division) => void;
  onAutoFocused: () => void;
  onRefresh: () => void;
  onSpecimenDivisionUpdate?: (updated: Division) => void;
}) {
  const baseId = useId();
  const policy = publishedSettingsPolicy('allocation', isPublished);
  const structureLocked = policy.structureFieldsDisabled;
  const daysHref = `/t/${tournamentId}?step=resources&sub=days`;
  const courtsHref = `/t/${tournamentId}?step=resources&sub=courts`;

  const nameInputId = `${baseId}-name`;
  const getSavedRevision = () => specimenMode ? snapshotRevision + 1 : getVersion().highWater;
  const name = useDivisionMetadata(
    registry, `${division.id}:name`, baseId, division.name, snapshotRevision, getSavedRevision, Object.is,
  );
  const { value: nameValue, saved: savedName } = name;
  const nameError = name.validation?.message ?? name.error;

  const rules = useDivisionMetadata(
    registry, `${division.id}:details`, baseId, initialDetailsDraft(division.details), snapshotRevision,
    getSavedRevision, (a, b) => !detailsDraftChanged(a, b),
  );
  const details = rules.value;
  const detailsError = rules.validation;
  const detailsServerError = rules.error;

  const windowFocusId = useRef<string | null>(null);
  const allocation = useDivisionAllocation({
    tournamentId, division, courts: snapshotCourts, days: snapshotDays,
    snapshotRevision, version, getVersion, enqueueWrite, editorInstance: baseId, registry,
    structureLocked, needsConfirmation: unstartedMatchCount > 0 && !structureLocked,
    specimenMode, onRefresh,
    onSpecimenSave: (draft: DivisionDraft) => {
      onSpecimenDivisionUpdate?.({
        ...division,
        courtNos: snapshotCourts.filter((court) => draft.courtIds.includes(court.id)).map((court) => court.courtNo),
        dayIndexes: snapshotDays.flatMap((day, index) => draft.dayIds.includes(day.id) ? [index] : []),
      });
    },
  });
  const { draft: allocDraft, dirty: allocDirty, windowErrors } = allocation;
  const restoringWork = name.resuming || rules.resuming || allocation.resuming;
  const { courts, days, allocation: savedAlloc } = allocation.paired;
  const resourceError = allocation.failure?.kind === 'unknown'
    ? '無法確認儲存結果。輸入已保留；請重新整理核對後再修改。'
    : allocation.failure?.error;
  const metadataPhase: DivisionSavePhase = name.busy || rules.busy ? 'saving'
    : nameError || detailsError || detailsServerError ? 'error'
    : name.dirty || rules.dirty ? 'draft'
    : name.confirmed || rules.confirmed ? 'saved' : 'idle';
  const savePhase = allocation.phase === 'idle' || allocation.phase === 'saved'
    ? metadataPhase === 'idle' ? allocation.phase : metadataPhase
    : allocation.phase;
  const notice = savePhase === 'saved' ? allocation.notice : null;
  useLayoutEffect(() => {
    onStatusChange(savePhase, notice);
  }, [onStatusChange, savePhase, notice]);

  // Delete state
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!autoFocusName) return;
    const input = document.getElementById(nameInputId);
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
    onAutoFocused();
  }, [autoFocusName, nameInputId, onAutoFocused]);

  useEffect(() => {
    if (windowFocusId.current === null) return;
    document.getElementById(windowFocusId.current)?.focus();
    windowFocusId.current = null;
  }, [allocDraft]);

  // Live DIV3 check for header badge
  const selectedCourtNos = courts
    .filter((court) => allocDraft.courtIds.includes(court.id))
    .map((court) => court.courtNo);
  const selectedDayIndexes = days
    .map((day, index) => (allocDraft.dayIds.includes(day.id) ? index : -1))
    .filter((index) => index >= 0);
  const incompleteReason = divisionIncompleteReason(
    { name: nameValue, courtNos: selectedCourtNos, dayIndexes: selectedDayIndexes },
    courts,
    days,
  );
  const isComplete = incompleteReason === null;

  const checkName = () => {
    const checked = validateDivisionName(name.read());
    if (checked.ok && checked.value !== savedName
      && existingDivisionNames.some((other) => other.trim() === checked.value)) {
      return { ok: false, error: '已有同名的組別' } as const;
    }
    return checked;
  };

  const flushName = () => {
    const state = name.navigation();
    if (state.blocked || !state.ready) return;
    const validated = checkName();
    if (!validated.ok) {
      name.setValidation({ message: validated.error });
      return;
    }
    return name.submit(validated.value, async (value) => {
      if (specimenMode) {
        onSpecimenDivisionUpdate?.({ ...division, name: value });
        return INITIAL;
      }
      const result = await enqueueWrite({ kind: 'rename', divisionId: division.id, editorInstance: baseId }, () => {
        const data = new FormData();
        data.set('tournamentId', tournamentId);
        data.set('divisionId', division.id);
        data.set('name', value);
        return { run: () => renameDivision(INITIAL, data) };
      });
      if (result && !result.error) onRefresh();
      return result;
    });
  };

  const editAllocation = (change: Parameters<typeof allocation.edit>[0], immediate: boolean) => {
    if (allocation.edit(change, immediate)) onEdit();
  };

  const toggleDay = (dayId: string, checked: boolean) => {
    editAllocation((draft) => ({
      ...draft,
      dayIds: checked ? [...new Set([...draft.dayIds, dayId])] : draft.dayIds.filter((id) => id !== dayId),
    }), true);
  };

  const toggleCourt = (courtId: string) => {
    editAllocation((draft) => ({
      ...draft,
      courtIds: draft.courtIds.includes(courtId)
        ? draft.courtIds.filter((id) => id !== courtId) : [...draft.courtIds, courtId],
    }), true);
  };

  const selectAllCourts = () => {
    editAllocation((draft) => ({ ...draft, courtIds: courts.map((court) => court.id) }), true);
  };

  const clearAllCourts = () => {
    editAllocation((draft) => ({ ...draft, courtIds: [] }), true);
  };

  const addId = (dayId: string) => `${baseId}-window-add-${dayId}`;
  const startId = (dayId: string, n: number) => `${baseId}-window-${dayId}-${n}-start`;

  const updateWindows = (
    dayId: string,
    updater: (list: DraftWindow[]) => DraftWindow[],
    immediateSave: boolean,
  ) => {
    editAllocation((draft) => ({
      ...draft,
      windows: { ...draft.windows, [dayId]: updater(draft.windows[dayId] ?? []) },
    }), immediateSave);
  };

  const addWindow = (day: EventDay) => {
    if (structureLocked) return;
    const count = allocDraft.windows[day.id]?.length ?? 0;
    windowFocusId.current = startId(day.id, count);
    updateWindows(
      day.id,
      (list) => [
        ...list,
        list.length === 0
          ? { start: formatClockMinute(day.startMinute), end: formatClockMinute(day.endMinute) }
          : { start: '', end: '' },
      ],
      false,
    );
  };

  const removeWindow = (day: EventDay, n: number) => {
    if (structureLocked) return;
    windowFocusId.current = addId(day.id);
    updateWindows(day.id, (list) => list.filter((_entry, index) => index !== n), true);
  };

  const setWindowEdge = (dayId: string, n: number, edge: 'start' | 'end', value: string) => {
    const previous = allocDraft.windows[dayId]?.[n]?.[edge];
    if (!showUnsubmittedDiscard && !structureLocked && previous !== undefined && previous !== value) {
      requestReveal({
        kind: 'window', dayId, index: n, edge, value, snapshot: version.snapshot, draft: allocDraft,
      });
    }
    updateWindows(
      dayId,
      (list) => list.map((entry, index) => (index === n ? { ...entry, [edge]: value } : entry)),
      false,
    );
  };

  const flushDetails = (candidate: DivisionDetailsDraft = rules.read()) => {
    const state = rules.navigation();
    if (state.blocked || !state.ready) return;
    const checked = validateDetailsDraft(candidate);
    if (!checked.ok) {
      rules.setValidation({ field: checked.field, message: checked.message });
      return;
    }
    return rules.submit(candidate, async (value) => {
      if (specimenMode) {
        onSpecimenDivisionUpdate?.({ ...division, details: checked.value });
        return INITIAL;
      }
      const result = await enqueueWrite({ kind: 'details', divisionId: division.id, editorInstance: baseId }, () => {
        const data = new FormData();
        data.set('tournamentId', tournamentId);
        data.set('divisionId', division.id);
        for (const [field, text] of Object.entries(detailsDraftFields(value))) data.set(field, text);
        return { run: () => updateDivisionRulesDetails(INITIAL, data) };
      });
      if (result && !result.error) onRefresh();
      return result;
    });
  };

  const setDetail = (field: keyof DivisionDetailsDraft, value: string) => {
    const next = { ...rules.read(), [field]: value };
    if (!rules.edit(next)) return;
    onEdit();
    if (field === 'playFormat' && value !== 'custom' && validateDetailsDraft(next).ok) {
      void flushDetails(next);
    }
  };

  useLayoutEffect(() => registerNavigation({
    read: () => {
      const metadata = name.navigation();
      const details = rules.navigation();
      const resources = allocation.navigation();
      const work = [metadata.work, details.work, resources.work].filter((task) => task !== null);
      if (metadata.blocked || details.blocked || resources.blocked
        || (metadata.ready && !checkName().ok)
        || (details.ready && !validateDetailsDraft(rules.read()).ok)) return { status: 'blocked', work };
      if (metadata.ready || details.ready || resources.ready) return { status: 'ready', work };
      return { status: work.length > 0 ? 'submitted' : 'clean', work };
    },
    flush: () => {
      if (name.navigation().ready) void flushName();
      if (rules.navigation().ready) void flushDetails();
      if (allocation.navigation().ready) void allocation.submit();
    },
    dismissConfirmation: allocation.closeConfirmation,
    reportBlocked: () => {
      const checkedName = checkName();
      if (name.navigation().ready && !checkedName.ok) name.setValidation({ message: checkedName.error });
      const checkedDetails = validateDetailsDraft(rules.read());
      if (rules.navigation().ready && !checkedDetails.ok) rules.setValidation({ field: checkedDetails.field, message: checkedDetails.message });
    },
  }));

  const handleDeleteSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (policy.deleteDisabled || deleteBusy) return;
    if (specimenMode) {
      setConfirmDeleteOpen(false);
      return;
    }

    setDeleteBusy(true);
    setDeleteError(null);
    const formData = new FormData(event.currentTarget);

    const result = await enqueueWrite({ kind: 'delete', divisionId: division.id, editorInstance: baseId }, () => {
      const sent = getRevision();
      formData.set('revision', String(sent));
      return { sent, run: () => deleteDivision(INITIAL, formData) };
    });

    setDeleteBusy(false);
    if (!result) return;
    if (result.error) {
      setDeleteError(result.error);
      return;
    }

    setConfirmDeleteOpen(false);
    onDeleted(division);
  };

  // Build S03 allocation confirm spec
  const daysChanged = savedAlloc.dayIds.length !== allocDraft.dayIds.length
    || savedAlloc.dayIds.some((id) => !allocDraft.dayIds.includes(id));
  const courtsChanged = savedAlloc.courtIds.length !== allocDraft.courtIds.length
    || savedAlloc.courtIds.some((id) => !allocDraft.courtIds.includes(id));
  const windowsChanged = allocDirty && allocDraft.dayIds.some((id) => {
    const a = savedAlloc.windows[id] ?? [];
    const b = allocDraft.windows[id] ?? [];
    return a.length !== b.length
      || a.some((w, idx) => w.start !== b[idx]?.start || w.end !== b[idx]?.end);
  });
  const allocationSpec = buildDivisionAllocationConfirm({
    divisionName: savedName,
    clearableMatchCount: unstartedMatchCount,
    lockedMatchCount,
    daysChanged,
    windowsChanged,
    courtsChanged,
  });

  const deleteSpec = buildDeleteDivisionConfirm({
    divisionName: savedName,
    teamCount,
    stageCount,
    unstartedMatchCount,
    lockedMatchCount,
  });

  const showConfirmationTrigger = allocation.awaitingConfirmation || allocation.confirmation !== null;
  const showUnsubmittedDiscard = allocation.showDiscard && !resourceError;
  const requestReveal = useSaveBarReveal((request: {
    snapshot: DivisionSnapshot;
    draft: DivisionDraft;
  } & (
    | { kind: 'dismiss' }
    | { kind: 'window'; dayId: string; index: number; edge: 'start' | 'end'; value: string }
  )) => {
    if (request.snapshot !== version.snapshot || allocation.confirmation || structureLocked || !showUnsubmittedDiscard) return null;
    if (request.kind === 'dismiss') {
      if (request.draft !== allocDraft || !showConfirmationTrigger) return null;
    } else {
      const { dayId, index, edge, value } = request;
      const current = allocDraft.windows[dayId]?.[index]?.[edge];
      const options = { allowEndOfDay: edge === 'end' };
      if (current === undefined || normalizeClockText(current, options) !== normalizeClockText(value, options)
        || request.draft.courtIds !== allocDraft.courtIds || request.draft.dayIds !== allocDraft.dayIds) return null;
    }
    const workspace = document.getElementById(nameInputId)?.closest('[data-f6-workspace]');
    return saveBarTarget(workspace?.querySelector<HTMLElement>('[data-f6-division-row]'));
  });
  const showReload = allocation.failure?.kind === 'unknown' || allocation.failure?.kind === 'locked'
    || (allocation.failure?.kind === 'conflict' && !allocation.canAdoptConflict);
  const discardButton = (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      data-discard-allocation
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => { allocation.discard(); onEdit(); }}
    >
      捨棄修改
    </Button>
  );
  const invalidDetail = (field: keyof DivisionRulesDetails) => detailsError?.field === field;
  const distanceInvalid = invalidDetail('targetDistanceMin') || invalidDetail('targetDistanceMax');
  const { minTeamCap, maxTeamCap, minDistance, maxDistance, maxCustomFormatLength } = DIVISION_RULES_LIMITS;

  return (
    <>
      <div className={styles.pageHeader}>
        <h2>{nameValue.trim() || savedName}</h2>
        {isComplete ? (
          <Badge tone="success" variant="soft" size="md">
            <Icon name="check" size={14} />
            <span>完成</span>
          </Badge>
        ) : (
          <Badge tone="neutral" variant="soft" size="md">
            <span>未完成</span>
            <span className={styles.badgeDetail}>{incompleteReason}</span>
          </Badge>
        )}
        <span className={styles.spacer} />
        <Button
          type="button"
          variant="secondary"
          disabled={policy.addDisabled || copying || restoringWork}
          loading={copying}
          onClick={() => onCopy(division.id)}
        >
          <Icon name="clipboard" size={16} />
          <span>複製這個組別</span>
        </Button>
      </div>

      {isPublished && (
        <Callout
          tone="info"
          title="設定已鎖定"
          body="賽事已發布，無法新增、複製、刪除組別，也無法修改比賽日與場地；名稱與規程資訊仍可修改。"
        />
      )}

      {copyError && (
        <Callout tone="danger" role="alert" title="無法複製組別" body={copyError} />
      )}

      {resourceError && !allocation.confirmation && (
        <Callout
          tone="danger"
          role="alert"
          title="無法儲存比賽日與場地"
          body={resourceError}
          action={allocation.showDiscard || showReload ? (
            <>
              {allocation.showDiscard && discardButton}
              {showReload && <SettingsReloadAction />}
            </>
          ) : undefined}
        />
      )}

      <div className={styles.twoColGrid} inert={restoringWork}>
        <div className={styles.column}>
          <section className={styles.card} aria-label="組別名稱">
            <div className={styles.cardBody}>
              <Field
                label="組別名稱"
                htmlFor={nameInputId}
                required
                error={nameError ?? undefined}
              >
                <Input
                  id={nameInputId}
                  value={nameValue}
                  maxLength={DIVISION_NAME_MAX_LENGTH}
                  placeholder="例：男子雙人"
                  invalid={nameError !== null}
                  aria-invalid={nameError !== null}
                  onChange={(event) => {
                    if (name.edit(event.target.value)) onEdit();
                  }}
                  onBlur={(event) => {
                    if (!(event.relatedTarget instanceof HTMLElement)
                      || !event.relatedTarget.hasAttribute('data-discard-name')) void flushName();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void flushName();
                    }
                  }}
                />
              </Field>
              {(name.dirty || nameError) && !name.busy && (
                <Button type="button" variant="secondary" size="sm" className={styles.metadataDiscard} data-discard-name
                  onMouseDown={(event) => event.preventDefault()} onClick={() => { name.discard(); onEdit(); }}>
                  捨棄修改
                </Button>
              )}
            </div>
          </section>

          <section className={styles.card} aria-label="比賽日與時段">
            <div className={styles.cardHeader}>
              <h3>比賽日與時段</h3>
              <span className={styles.spacer} />
              <span className={styles.cardHint}>已選 {allocDraft.dayIds.length} 天</span>
            </div>
            <div className={styles.cardBody}>
              {days.length === 0 ? (
                <p className={styles.emptyResourceHint}>
                  尚無比賽日，請先到「
                  <Link href={daysHref} data-division-navigation
                    onNavigate={(event) => onNavigateLink(daysHref, event)}>賽事設定</Link>
                  」新增。
                </p>
              ) : (
                <div className={styles.daysList}>
                  {days.map((day) => {
                    const checked = allocDraft.dayIds.includes(day.id);
                    const windows = allocDraft.windows[day.id] ?? [];
                    const dayError = windowErrors[day.id];
                    const full = windows.length >= MAX_DIVISION_WINDOWS_PER_DAY;
                    const dayLabel = `第 ${day.dayOrder} 天`;

                    return (
                      <div key={day.id} className={styles.dayGroup}>
                        <DayOptionRow
                          inlineHint
                          checked={checked}
                          disabled={structureLocked}
                          onChange={(nextChecked: boolean) => toggleDay(day.id, nextChecked)}
                          title={`第 ${day.dayOrder} 天 · ${shortDateWithWeekday(day.date)}`}
                          hint={`場館 ${formatClockMinute(day.startMinute)}–${formatClockMinute(day.endMinute)}`}
                          trailing={
                            checked && windows.length === 0 ? (
                              <span className={styles.dayTrailing}>
                                <span>整天</span>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  iconLeft="plus"
                                  disabled={structureLocked}
                                  onClick={() => addWindow(day)}
                                >
                                  指定時段
                                </Button>
                              </span>
                            ) : checked ? (
                              <span className={styles.cardHint}>{windows.length} 段時段</span>
                            ) : undefined
                          }
                        />

                        {checked && windows.length > 0 && (
                          <div
                            className={styles.dayWindowsBox}
                            onBlur={(event) => {
                              const next = event.relatedTarget;
                              if (!event.currentTarget.contains(next as Node | null)
                                && !(next instanceof HTMLElement && next.hasAttribute('data-discard-allocation'))) {
                                void allocation.submit();
                              }
                            }}
                          >
                            {windows.map((window, n) => (
                              <div key={n} className={styles.dayWindowRow}>
                                <span className={styles.dayWindowNo}>時段 {n + 1}</span>
                                <div className={styles.dayWindowClock}>
                                  <ClockInput
                                    key={allocation.windowReset}
                                    id={startId(day.id, n)}
                                    aria-label={`${dayLabel}時段 ${n + 1} 開始時間`}
                                    size="sm"
                                    maxLength={5}
                                    disabled={structureLocked}
                                    placeholder={formatClockMinute(day.startMinute)}
                                    value={window.start}
                                    onChange={(event) => setWindowEdge(day.id, n, 'start', event.target.value)}
                                    onValueChange={(value) => setWindowEdge(day.id, n, 'start', value)}
                                  />
                                </div>
                                <span aria-hidden="true">–</span>
                                <div className={styles.dayWindowClock}>
                                  <ClockInput
                                    key={allocation.windowReset}
                                    aria-label={`${dayLabel}時段 ${n + 1} 結束時間`}
                                    size="sm"
                                    maxLength={5}
                                    allowEndOfDay
                                    disabled={structureLocked}
                                    placeholder={formatClockMinute(day.endMinute)}
                                    value={window.end}
                                    onChange={(event) => setWindowEdge(day.id, n, 'end', event.target.value)}
                                    onValueChange={(value) => setWindowEdge(day.id, n, 'end', value)}
                                  />
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={structureLocked}
                                  aria-label={`移除${dayLabel}時段 ${n + 1}`}
                                  onClick={() => removeWindow(day, n)}
                                >
                                  移除
                                </Button>
                              </div>
                            ))}
                            <div className={styles.addWindowWrap}>
                              <Button
                                type="button"
                                id={addId(day.id)}
                                variant="ghost"
                                size="sm"
                                iconLeft="plus"
                                disabled={structureLocked || full}
                                onClick={() => addWindow(day)}
                              >
                                新增時段{full ? `（最多 ${MAX_DIVISION_WINDOWS_PER_DAY} 段）` : ''}
                              </Button>
                            </div>
                            {dayError && (
                              <p className={styles.inlineError} role="alert">{dayError}</p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        <div className={styles.column}>
          <section className={styles.card} aria-label="場地">
            <div className={styles.cardHeader}>
              <h3>場地</h3>
              <span className={styles.cardHint}>
                已選 {allocDraft.courtIds.length} / {courts.length}
              </span>
              <span className={styles.spacer} />
              {courts.length > 0 && (
                <div className={styles.cardTools}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={structureLocked}
                    onClick={selectAllCourts}
                  >
                    全選
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={structureLocked}
                    onClick={clearAllCourts}
                  >
                    全不選
                  </Button>
                </div>
              )}
            </div>
            <div className={styles.cardBody}>
              {courts.length === 0 ? (
                <p className={styles.emptyResourceHint}>
                  尚無場地，請先到「
                  <Link href={courtsHref} data-division-navigation
                    onNavigate={(event) => onNavigateLink(courtsHref, event)}>賽事設定</Link>
                  」新增。
                </p>
              ) : (
                <div className={styles.courtsWrap}>
                  {courts.map((court) => {
                    const selected = allocDraft.courtIds.includes(court.id);
                    return (
                      <CourtTile
                        key={court.id}
                        label={String(court.courtNo)}
                        selected={selected}
                        disabled={structureLocked}
                        title={courtLabel(court)}
                        aria-label={`場地 ${court.courtNo}${court.name ? ` · ${court.name}` : ''}`}
                        onToggle={() => toggleCourt(court.id)}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <section
            className={styles.card}
            aria-label="規程資訊"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                void flushDetails();
              }
            }}
          >
            <div className={styles.cardHeader}>
              <h3>規程資訊</h3>
              <Badge tone="neutral" variant="soft" size="sm">選填</Badge>
            </div>
            <div className={styles.cardBody}>
              <div className={styles.rulesGrid}>
                <Field label="隊數上限" htmlFor={`${baseId}-team-cap`}>
                  <div className={styles.unitControl}>
                    <Input
                      id={`${baseId}-team-cap`}
                      type="number"
                      inputMode="numeric"
                      min={minTeamCap}
                      max={maxTeamCap}
                      step={1}
                      value={details.teamCap}
                      placeholder="不設定"
                      invalid={invalidDetail('teamCap')}
                      aria-invalid={invalidDetail('teamCap')}
                      style={{ paddingRight: 28 }}
                      onChange={(event) => setDetail('teamCap', event.target.value)}
                    />
                    <span className={styles.unitSuffix} aria-hidden="true">隊</span>
                  </div>
                </Field>

                <Field label="比賽型式" htmlFor={`${baseId}-play-format`}>
                  <Select
                    id={`${baseId}-play-format`}
                    options={[...PLAY_FORMAT_OPTIONS]}
                    value={details.playFormat}
                    invalid={invalidDetail('playFormat')}
                    aria-invalid={invalidDetail('playFormat')}
                    onChange={(event) => setDetail('playFormat', event.target.value)}
                  />
                </Field>

                {details.playFormat === 'custom' && (
                  <div className={styles.rulesFullSpan}>
                    <Field label="自訂比賽型式" htmlFor={`${baseId}-play-format-custom`} required>
                      <Input
                        id={`${baseId}-play-format-custom`}
                        value={details.playFormatCustom}
                        maxLength={maxCustomFormatLength}
                        placeholder="例：混合 3 對 3"
                        invalid={invalidDetail('playFormatCustom')}
                        aria-invalid={invalidDetail('playFormatCustom')}
                        onChange={(event) => setDetail('playFormatCustom', event.target.value)}
                      />
                    </Field>
                  </div>
                )}

                <div
                  className={`${styles.field} ${styles.rulesFullSpan}`}
                  role="group"
                  aria-labelledby={`${baseId}-distance-label`}
                >
                  <span id={`${baseId}-distance-label`} className={styles.fieldLabel}>
                    目標球距離
                  </span>
                  <div className={styles.distanceRow}>
                    <Input
                      id={`${baseId}-distance-min`}
                      type="number"
                      inputMode="numeric"
                      min={minDistance}
                      max={maxDistance}
                      step={1}
                      value={details.targetDistanceMin}
                      aria-label="目標球距離最小值（公尺）"
                      invalid={distanceInvalid}
                      aria-invalid={invalidDetail('targetDistanceMin')}
                      onChange={(event) => setDetail('targetDistanceMin', event.target.value)}
                    />
                    <span className={styles.distanceSep} aria-hidden="true">～</span>
                    <Input
                      id={`${baseId}-distance-max`}
                      type="number"
                      inputMode="numeric"
                      min={minDistance}
                      max={maxDistance}
                      step={1}
                      value={details.targetDistanceMax}
                      aria-label="目標球距離最大值（公尺）"
                      invalid={distanceInvalid}
                      aria-invalid={invalidDetail('targetDistanceMax')}
                      onChange={(event) => setDetail('targetDistanceMax', event.target.value)}
                    />
                    <span>公尺</span>
                  </div>
                </div>
              </div>

              {detailsError && (
                <p className={styles.inlineError} role="alert">{detailsError.message}</p>
              )}
              {detailsServerError && (
                <Callout tone="danger" role="alert" title="無法儲存規程資訊" body={detailsServerError} />
              )}
              {(rules.dirty || detailsError || detailsServerError) && !rules.busy && (
                <Button type="button" variant="secondary" size="sm" className={styles.metadataDiscard}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => { rules.discard(); onEdit(); }}>
                  捨棄修改
                </Button>
              )}
            </div>
          </section>

          <div className={styles.deleteWrap}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              iconLeft="x"
              disabled={policy.deleteDisabled || deleteBusy}
              className={styles.deleteButton}
              onClick={() => {
                setDeleteError(null);
                setConfirmDeleteOpen(true);
              }}
            >
              刪除這個組別
            </Button>
          </div>
        </div>
      </div>

      {(showConfirmationTrigger || showUnsubmittedDiscard) && (
        <div className={styles.pendingConfirmBar} data-f6-division-row role="region" aria-label="比賽日或場地變更尚未儲存">
          <span className={styles.pendingConfirmText}>
            <span className={styles.pendingDot} aria-hidden="true" />
            <span>有修改尚未儲存</span>
          </span>
          <span className={styles.pendingConfirmText}>
            {showUnsubmittedDiscard && discardButton}
            {showConfirmationTrigger && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={allocation.busy || restoringWork}
                onClick={allocation.openConfirmation}
              >
                確認並儲存
              </Button>
            )}
          </span>
        </div>
      )}

      <ConfirmDialog
        variant="sheet" nativeCheckbox
        open={allocation.confirmation !== null && !structureLocked}
        level={1}
        title={allocationSpec.title}
        impacts={allocationSpec.impacts}
        confirmLabel={allocationSpec.confirmLabel}
        busy={allocation.busy}
        onConfirm={allocation.confirm}
        onClose={() => {
          if (allocation.confirmation && !allocation.busy && !structureLocked) {
            requestReveal({ kind: 'dismiss', draft: allocation.confirmation.draft, snapshot: version.snapshot });
          }
          allocation.closeConfirmation();
        }}
      />

      <form id={`${baseId}-delete-form`} onSubmit={(event) => void handleDeleteSubmit(event)}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={division.id} />
        <ConfirmDialog
          variant="sheet" nativeCheckbox
          open={confirmDeleteOpen && !policy.deleteDisabled}
          level={4}
          title={deleteSpec.title}
          expectedName={savedName}
          nameFieldName="confirmationName"
          resetKey={division.id}
          body={deleteSpec.body}
          impacts={deleteSpec.impacts}
          confirmType="submit"
          form={`${baseId}-delete-form`}
          confirmLabel={deleteSpec.confirmLabel}
          confirmIcon="trash-2"
          danger
          busy={deleteBusy}
          error={deleteError}
          onClose={() => {
            if (!deleteBusy) {
              setConfirmDeleteOpen(false);
              setDeleteError(null);
            }
          }}
        />
      </form>
    </>
  );
}
