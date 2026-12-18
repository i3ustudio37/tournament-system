'use client';

import { useActionState, useId, useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Callout, Checkbox } from '@/ds';
import confirmStyles from '@/components/ConfirmDialog.module.css';
import { ProductDialog } from '@/components/ProductDialog';
import {
  adjustmentWarnings,
  byeHolders,
  seedOrder,
  swapInSnapshot,
  type AdjustmentWarning,
  type DrawSnapshot,
  type Slot,
  type StageFormat,
} from '@/lib/engine';
import { pairSwissFirstRound } from '@/lib/engine/swiss';
import { FORMAT_LABELS, groupLabel, groupLetter } from '@/lib/stages/labels';
import type { StageRecord } from '@/lib/stages/types';
import { adjustStageAndSchedule, adjustStageDrawAtSetup, type AdjustStageWriteState } from './actions';
import type { StageDrawGuard } from './StageRedrawDialog';
import styles from './StageAdjustDialog.module.css';

export interface StageAdjustData {
  stageId: string;
  stageOrder: number;
  drawVersion: number;
  format: StageFormat;
  snapshot: DrawSnapshot;
  teams: readonly { id: string; name: string; org: string | null }[];
  /** Before any match exists (#16): save the swap as the stage's draw, no reschedule. */
  beforeSchedule?: true;
  divisionName?: string;
  scheduleConfirmation?: {
    revision: number;
    lockedMatches: readonly { id: string; label: string }[];
  };
}

export type StageAdjustTeam = StageAdjustData['teams'][number];

export interface StageAdjustSlot {
  teamId: string;
  teamName: string;
  bye: boolean;
}

export interface StageAdjustMatch {
  matchNo: number;
  slots: [StageAdjustSlot | null, StageAdjustSlot | null];
}

export type StageAdjustBoardSection =
  | { kind: 'group'; key: string; heading: string; slots: StageAdjustSlot[] }
  | { kind: 'bracket'; key: string; heading: string; matches: StageAdjustMatch[] };

export type StageAdjustSelectionResult = {
  snapshot: DrawSnapshot;
  selectedTeamId: string | null;
  result: 'selected' | 'cancelled' | 'swapped';
};

const INITIAL_STATE: AdjustStageWriteState = { error: null, savedAt: null, matchCount: 0 };
const REASON_MAX_LENGTH = 195;
/** Mirrors the database cap on the adjust description of a setup draw. */
const SETUP_REASON_MAX_LENGTH = 150;

function teamName(teamId: string, teams: readonly StageAdjustTeam[]): string {
  return teams.find((team) => team.id === teamId)?.name ?? '名單中的隊伍';
}

function firstRoundMatches(
  order: readonly string[],
  teams: readonly StageAdjustTeam[],
  byes: ReadonlySet<string>,
): StageAdjustMatch[] {
  if (order.length < 2) return [];

  let bracketSize = 1;
  while (bracketSize < order.length) bracketSize *= 2;
  const seeds = seedOrder(bracketSize);

  return Array.from({ length: seeds.length / 2 }, (_unused, matchIndex) => {
    const seedA = seeds[matchIndex * 2];
    const seedB = seeds[matchIndex * 2 + 1];
    const idA = seedA <= order.length ? order[seedA - 1] : undefined;
    const idB = seedB <= order.length ? order[seedB - 1] : undefined;
    const makeSlot = (id: string | undefined): StageAdjustSlot | null => id === undefined
      ? null
      : { teamId: id, teamName: teamName(id, teams), bye: byes.has(id) };

    return {
      matchNo: matchIndex + 1,
      slots: [makeSlot(idA), makeSlot(idB)],
    };
  });
}

/** Builds the editable group rows and first-round slots from the persisted snapshot. */
export function stageAdjustmentSections(
  snapshot: DrawSnapshot,
  teams: readonly StageAdjustTeam[],
  stages: readonly StageRecord[],
  stageId: string,
): StageAdjustBoardSection[] {
  const byes = new Set(byeHolders(snapshot));
  const labelGroup = (localGroupNo: number) => groupLetter(stages, stageId, localGroupNo);
  const makeGroup = (groupNo: number, ids: readonly string[]): StageAdjustBoardSection => ({
    kind: 'group',
    key: `group-${groupNo}`,
    heading: `${labelGroup(groupNo)} 組名單`,
    slots: ids.map((id) => ({ teamId: id, teamName: teamName(id, teams), bye: byes.has(id) })),
  });

  if (snapshot.kind === 'groups') {
    return snapshot.groups.map((ids, index) => makeGroup(index + 1, ids));
  }

  if (snapshot.kind === 'bracket') {
    return [{
      kind: 'bracket',
      key: 'bracket-first-round',
      heading: '首輪對戰',
      matches: firstRoundMatches(snapshot.order, teams, byes),
    }];
  }

  if (snapshot.kind === 'swiss') {
    const makeSlot = (slot: Slot): StageAdjustSlot | null => slot.kind === 'team'
      ? { teamId: slot.teamId, teamName: teamName(slot.teamId, teams), bye: byes.has(slot.teamId) }
      : null;
    return [{
      kind: 'bracket',
      key: 'swiss-first-round',
      heading: '首輪對戰',
      matches: pairSwissFirstRound(snapshot.order).map(({ a, b }, index) => ({
        matchNo: index + 1,
        slots: [makeSlot(a), makeSlot(b)],
      })),
    }];
  }

  const sections: StageAdjustBoardSection[] = [];
  snapshot.groups.forEach((_group, index) => {
    const groupNo = index + 1;
    const label = labelGroup(groupNo);
    sections.push({
      kind: 'bracket',
      key: `group-${groupNo}-first-round`,
      heading: `${label} 組 · 勝部第一輪對戰`,
      matches: firstRoundMatches(snapshot.bracketOrders[index] ?? [], teams, byes),
    });
  });
  return sections;
}

/** Applies click/keyboard selection semantics without mutating the snapshot. */
export function applyStageAdjustSelection(
  snapshot: DrawSnapshot,
  selectedTeamId: string | null,
  clickedTeamId: string,
): StageAdjustSelectionResult {
  if (selectedTeamId === null) {
    return { snapshot, selectedTeamId: clickedTeamId, result: 'selected' };
  }
  if (selectedTeamId === clickedTeamId) {
    return { snapshot, selectedTeamId: null, result: 'cancelled' };
  }
  return {
    snapshot: swapInSnapshot(snapshot, selectedTeamId, clickedTeamId),
    selectedTeamId: null,
    result: 'swapped',
  };
}

/** Restores the snapshot immediately before the latest exchange. */
export function undoStageAdjust(
  snapshot: DrawSnapshot,
  history: readonly DrawSnapshot[],
): { snapshot: DrawSnapshot; history: DrawSnapshot[] } {
  if (history.length === 0) return { snapshot, history: [] };
  return {
    snapshot: history[history.length - 1],
    history: history.slice(0, -1),
  };
}

function snapshotsHaveSamePositions(left: DrawSnapshot, right: DrawSnapshot): boolean {
  const leftPositions = { ...left };
  const rightPositions = { ...right };
  delete leftPositions.adjusted;
  delete rightPositions.adjusted;
  return JSON.stringify(leftPositions) === JSON.stringify(rightPositions);
}

export function hasStageAdjustChanges(snapshot: DrawSnapshot, original: DrawSnapshot): boolean {
  return !snapshotsHaveSamePositions(snapshot, original);
}

export function adjustmentSuccessMessage(matchCount: number, beforeSchedule = false): string {
  return beforeSchedule
    ? '已儲存手動調整；尚未產生賽程，產生時會使用這份抽籤。'
    : `已套用手動調整，並重新排定 ${matchCount.toLocaleString('zh-TW')} 場。`;
}

export function formatAdjustmentWarning(
  warning: AdjustmentWarning,
  teams: readonly StageAdjustTeam[],
  labelGroup: (localGroupNo: number) => string = groupLabel,
): string {
  const [firstId, secondId] = warning.teamIds;
  const firstName = teamName(firstId, teams);
  const secondName = teamName(secondId, teams);
  const unit = teams.find((team) => team.id === firstId)?.org?.normalize('NFKC').trim() || '同單位';

  if (warning.kind === 'same_unit_group') {
    return `${firstName}、${secondName} 同屬${unit}，同在 ${labelGroup(warning.group)} 組。`;
  }

  const groupPrefix = warning.group === undefined ? '' : `${labelGroup(warning.group)} 組：`;
  return `${groupPrefix}${firstName}、${secondName} 同屬${unit}，在場次 ${warning.match} 第一輪碰頭。`;
}

export function stageAdjustmentWarningMessages(
  snapshot: DrawSnapshot,
  teams: readonly StageAdjustTeam[],
  stages: readonly StageRecord[],
  stageId: string,
): string[] {
  const labelGroup = (localGroupNo: number) => groupLetter(stages, stageId, localGroupNo);
  return adjustmentWarnings(snapshot, teams).map((warning) =>
    formatAdjustmentWarning(warning, teams, labelGroup),
  );
}

export function StageAdjustTrigger({
  published,
  onOpen,
  label = '調整分組與對戰',
  icon,
  disabled = false,
}: {
  published: boolean;
  onOpen: () => void;
  label?: string;
  icon?: string;
  disabled?: boolean;
}) {
  if (published) return null;
  return (
    <Button type="button" variant="secondary" size="sm" iconLeft={icon} iconSize={14} onClick={onOpen} disabled={disabled}>
      {label}
    </Button>
  );
}

function TeamSlot({
  slot,
  selected,
  hasSelection,
  onSelect,
  onDropTeam,
}: {
  slot: StageAdjustSlot;
  selected: boolean;
  hasSelection: boolean;
  onSelect?: (teamId: string) => void;
  onDropTeam?: (draggedTeamId: string, targetTeamId: string) => void;
}) {
  const onDragStart = (event: DragEvent<HTMLButtonElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', slot.teamId);
  };
  const onDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const draggedTeamId = event.dataTransfer.getData('text/plain');
    if (draggedTeamId && draggedTeamId !== slot.teamId) onDropTeam?.(draggedTeamId, slot.teamId);
  };

  return (
    <button
      type="button"
      className={`${styles.teamSlot}${selected ? ` ${styles.selected}` : ''}${hasSelection && !selected ? ` ${styles.exchangeTarget}` : ''}`}
      aria-pressed={selected}
      aria-label={`${slot.teamName}${slot.bye ? '，首輪輪空' : ''}；可交換位置${selected ? '，已選取' : ''}`}
      draggable={onSelect !== undefined}
      onClick={onSelect === undefined ? undefined : () => onSelect(slot.teamId)}
      onDragStart={onSelect === undefined ? undefined : onDragStart}
      onDragOver={onDropTeam === undefined ? undefined : (event) => event.preventDefault()}
      onDrop={onDropTeam === undefined ? undefined : onDrop}
    >
      <span className={styles.teamName}>{slot.teamName}</span>
      <span className={styles.slotBadges}>
        {/* Every slot is swappable, so the badge only appears once a team is picked. */}
        {hasSelection && !selected && <span className={styles.exchangeBadge}>交換目標</span>}
        {slot.bye && <span className={styles.byeBadge}>輪空</span>}
      </span>
    </button>
  );
}

export function StageAdjustBoard({
  snapshot,
  teams,
  stages,
  stageId,
  selectedTeamId = null,
  onSelect,
  onDropTeam,
}: {
  snapshot: DrawSnapshot;
  teams: readonly StageAdjustTeam[];
  stages: readonly StageRecord[];
  stageId: string;
  selectedTeamId?: string | null;
  onSelect?: (teamId: string) => void;
  onDropTeam?: (draggedTeamId: string, targetTeamId: string) => void;
}) {
  const sections = stageAdjustmentSections(snapshot, teams, stages, stageId);
  const slotButton = (slot: StageAdjustSlot) => (
    <TeamSlot
      key={slot.teamId}
      slot={slot}
      selected={selectedTeamId === slot.teamId}
      hasSelection={selectedTeamId !== null}
      onSelect={onSelect}
      onDropTeam={onDropTeam}
    />
  );

  return (
    <div className={styles.board}>
      {sections.map((section) => (
        <section className={styles.boardSection} key={section.key} aria-label={section.heading}>
          <h3>{section.heading}</h3>
          {section.kind === 'group' ? (
            <div className={styles.groupSlots}>
              {section.slots.map(slotButton)}
            </div>
          ) : (
            <div className={styles.matchList}>
              {section.matches.map((match) => (
                <div className={styles.match} key={match.matchNo}>
                  <strong>{snapshot.kind === 'swiss' && match.slots[0]?.bye ? '輪空' : `首輪第 ${match.matchNo} 場`}</strong>
                  <div className={styles.matchSlots}>
                    {match.slots.map((slot, index) => slot === null
                      ? <span className={styles.emptyBye} key={`bye-${index}`}>輪空（無對手）</span>
                      : slotButton(slot))}
                  </div>
                </div>
              ))}
              {section.matches.length === 0 && <p className={styles.empty}>目前沒有首輪對戰格。</p>}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

export function WarningList({ messages, id, title = '目前的調整提醒' }: { messages: readonly string[]; id?: string; title?: string }) {
  const generatedId = useId();
  const label = id ?? generatedId;
  return (
    <section className={styles.warnings} aria-labelledby={label}>
      <h3 id={label}>{title}</h3>
      {messages.length === 0 ? (
        <p>目前沒有同單位同組或首輪對戰提醒。</p>
      ) : (
        <ul>{messages.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul>
      )}
    </section>
  );
}

export function StageAdjustDialog({
  tournamentId,
  divisionId,
  stageName,
  data,
  stages,
  published,
  triggerLabel,
  onSuccess,
  guard,
}: {
  tournamentId: string;
  divisionId: string;
  stageName: string;
  data: StageAdjustData;
  stages: readonly StageRecord[];
  published: boolean;
  triggerLabel?: string;
  /** Optional: server pages cannot pass functions; the dialog refreshes the route itself. */
  onSuccess?: (matchCount: number) => void;
  guard?: StageDrawGuard;
}) {
  const { stageId, stageOrder, format, snapshot, teams, divisionName = '未命名組別' } = data;
  const setup = data.beforeSchedule === true;
  const reasonMax = setup ? SETUP_REASON_MAX_LENGTH : REASON_MAX_LENGTH;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [workingSnapshot, setWorkingSnapshot] = useState(snapshot);
  const [expectedDrawVersion, setExpectedDrawVersion] = useState(data.drawVersion);
  const [confirmation, setConfirmation] = useState(data.scheduleConfirmation);
  const [history, setHistory] = useState<DrawSnapshot[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [showActionError, setShowActionError] = useState(false);
  const [checkedWarning, setCheckedWarning] = useState<string>();
  const [showSuccess, setShowSuccess] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const disabledReason = guard?.disabledReason;
  const disabled = published || disabledReason !== undefined;
  if (guard && disabled && !submitting && open) {
    setOpen(false);
    setConfirmOpen(false);
  }
  const formId = `stage-adjust-${useId().replaceAll(':', '')}`;
  const reasonId = `${formId}-reason`;
  const warningId = `${formId}-warnings`;
  const confirmWarningId = `${formId}-confirm-warnings`;
  const [state, formAction, pending] = useActionState(
    async (_previous: AdjustStageWriteState, formData: FormData) => {
      let succeeded = false;
      try {
        const result = setup
          ? await adjustStageDrawAtSetup(formData)
          : await adjustStageAndSchedule(formData);
        succeeded = result.savedAt !== null && result.error === null;
        if (succeeded) {
          setOpen(false);
          setConfirmOpen(false);
          setWorkingSnapshot(snapshot);
          setHistory([]);
          setSelectedTeamId(null);
          setReason('');
          setShowActionError(false);
          setShowSuccess(true);
          setAnnouncement(adjustmentSuccessMessage(result.matchCount, setup));
          onSuccess?.(result.matchCount);
          router.refresh();
        }
        return result;
      } finally {
        if (guard) {
          guard.finish(succeeded);
          setSubmitting(false);
        }
      }
    },
    INITIAL_STATE,
  );
  const warningMessages = stageAdjustmentWarningMessages(workingSnapshot, teams, stages, stageId);
  const scheduleWarnings = showActionError ? state.warnings ?? [] : [];
  const warningKey = showActionError && state.status === 'needs_confirmation' ? state.warningKey : undefined;
  const scheduleBlocked = showActionError && (state.activeCourtOverlap === true || state.scheduleBlocked === true);
  const modified = hasStageAdjustChanges(workingSnapshot, snapshot);
  const currentConfirmation = data.scheduleConfirmation;
  const confirmationIsCurrent = setup || (confirmation !== undefined && currentConfirmation !== undefined &&
    confirmation.revision === currentConfirmation.revision && expectedDrawVersion === data.drawVersion &&
    confirmation.lockedMatches.length === currentConfirmation.lockedMatches.length &&
    confirmation.lockedMatches.every(({ id }, index) => id === currentConfirmation.lockedMatches[index].id));

  function resetEditor() {
    setExpectedDrawVersion(data.drawVersion);
    setConfirmation(data.scheduleConfirmation);
    setWorkingSnapshot(snapshot);
    setHistory([]);
    setSelectedTeamId(null);
    setReason('');
    setConfirmOpen(false);
    setShowActionError(false);
    setCheckedWarning(undefined);
    setAnnouncement('');
  }

  function openEditor() {
    if (disabled || (guard && !guard.canOpen())) return;
    resetEditor();
    setShowSuccess(false);
    setOpen(true);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (disabled || pending || !modified || !confirmationIsCurrent || scheduleBlocked || (warningKey !== undefined && checkedWarning !== warningKey)
      || (guard && !guard.begin())) {
      event.preventDefault();
      return;
    }
    if (guard) setSubmitting(true);
    setShowActionError(true);
    setCheckedWarning(undefined);
  }

  function closeEditor() {
    if (pending) return;
    setOpen(false);
    resetEditor();
  }

  function chooseTeam(clickedTeamId: string) {
    const result = applyStageAdjustSelection(workingSnapshot, selectedTeamId, clickedTeamId);
    setSelectedTeamId(result.selectedTeamId);
    if (result.result === 'selected') {
      setAnnouncement(`已選取${teamName(clickedTeamId, teams)}，請再選一個位置交換；按 Esc 可取消。`);
    } else if (result.result === 'cancelled') {
      setAnnouncement('已取消選取。');
    } else {
      setHistory((current) => [...current, workingSnapshot]);
      setWorkingSnapshot(result.snapshot);
      setAnnouncement(`已交換${teamName(selectedTeamId as string, teams)}與${teamName(clickedTeamId, teams)}的位置。`);
    }
  }

  function exchangeDraggedTeams(draggedTeamId: string, targetTeamId: string) {
    if (!teams.some((team) => team.id === draggedTeamId) || !teams.some((team) => team.id === targetTeamId)) return;
    const nextSnapshot = swapInSnapshot(workingSnapshot, draggedTeamId, targetTeamId);
    setHistory((current) => [...current, workingSnapshot]);
    setWorkingSnapshot(nextSnapshot);
    setSelectedTeamId(null);
    setAnnouncement(`已交換${teamName(draggedTeamId, teams)}與${teamName(targetTeamId, teams)}的位置。`);
  }

  const undo = () => {
    const result = undoStageAdjust(workingSnapshot, history);
    if (result.history.length === history.length) return;
    setWorkingSnapshot(result.snapshot);
    setHistory(result.history);
    setSelectedTeamId(null);
    setAnnouncement('已復原上一個交換。');
  };
  const handleEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || selectedTeamId === null) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedTeamId(null);
    setAnnouncement('已取消選取。');
  };

  return (
    <>
      <div className={styles.trigger}>
        <StageAdjustTrigger
          published={published}
          onOpen={openEditor}
          disabled={disabled}
          label={triggerLabel ?? (setup ? '手動調整' : undefined)}
          icon={triggerLabel ? 'pencil' : undefined}
        />
        {!published && disabledReason && <p role="status">{disabledReason}</p>}
        {showSuccess && state.savedAt !== null && (
          <p role="status">{adjustmentSuccessMessage(state.matchCount, setup)}</p>
        )}
      </div>

      <ProductDialog
        compactControls={Boolean(triggerLabel)}
        open={open && !confirmOpen}
        pending={pending}
        onClose={pending || confirmOpen ? undefined : closeEditor}
        width={1120}
        title={(
          <span className={styles.dialogTitle}>
            <span className={styles.eyebrow}>階段 {stageOrder} · {FORMAT_LABELS[format]}</span>
            <span>{setup ? '手動調整' : '調整'}「{stageName}」的{format === 'swiss' ? '首輪對戰' : '分組與對戰'}</span>
          </span>
        )}
        footer={(
          <>
            <Button type="button" variant="secondary" onClick={closeEditor} disabled={pending}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                setSelectedTeamId(null);
                setShowActionError(false);
                setCheckedWarning(undefined);
                setConfirmOpen(true);
              }}
              disabled={!modified || disabled || pending}
            >
              {setup ? '儲存調整…' : '確認並重新排定…'}
            </Button>
          </>
        )}
      >
        <div className={styles.body} onKeyDown={handleEditorKeyDown}>
          <p className={styles.instructions}>
            點選一隊再選另一個位置即可交換；也可以拖曳隊伍。每個隊伍位置都可交換，按 Enter 或空白鍵可使用按鈕操作。
          </p>
          <div className={styles.toolbar}>
            <p>已變更位置：{modified ? '是' : '否'}</p>
            <Button type="button" variant="secondary" size="sm" onClick={undo} disabled={history.length === 0 || pending}>
              復原上一步
            </Button>
          </div>
          <StageAdjustBoard
            snapshot={workingSnapshot}
            teams={teams}
            stages={stages}
            stageId={stageId}
            selectedTeamId={selectedTeamId}
            onSelect={chooseTeam}
            onDropTeam={exchangeDraggedTeams}
          />
          <p className={styles.liveAnnouncement} aria-live="polite" aria-atomic="true">{announcement}</p>
          <WarningList messages={warningMessages} id={warningId} />
          {!modified && <p className={styles.noChanges}>交換至少兩個位置後，才能{setup ? '儲存調整' : '確認並重新排定'}。</p>}
        </div>
      </ProductDialog>

      <ProductDialog
        compactControls={Boolean(triggerLabel)}
        open={open && confirmOpen}
        pending={pending}
        onClose={pending ? undefined : () => setConfirmOpen(false)}
        width={1024}
        error={showActionError ? state.error : null}
        title={<span className={styles.dialogTitle}><span>確認手動調整</span><span>{setup ? '儲存為目前的抽籤' : `重新排定${divisionName}賽程`}</span></span>}
        footer={(
          <>
            <Button type="button" variant="secondary" onClick={() => setConfirmOpen(false)} disabled={pending}>
              返回編輯
            </Button>
            <Button type="submit" form={formId} variant="primary" loading={pending} disabled={!modified || disabled || pending || !confirmationIsCurrent || scheduleBlocked
              || (warningKey !== undefined && checkedWarning !== warningKey)}>
              {setup ? '儲存調整' : '確認並重新排定'}
            </Button>
          </>
        )}
      >
        <div className={styles.body}>
          <p className={styles.confirmText}>
            {setup
              ? `確認將「${stageName}」的手動調整存成新版本。尚未產生賽程，所以不會重新排定時間與場地。`
              : `將「${stageName}」的手動調整存成新版本。${divisionName}的場次會重新排定。`}
          </p>
          {!confirmationIsCurrent && (
            <Callout tone="warning" title="賽程已更新。請重新整理後再確認影響範圍。"
              action={<Button type="button" variant="secondary" onClick={() => { closeEditor(); router.refresh(); }}>
                重新整理
              </Button>} />
          )}
          {!setup && (confirmation?.lockedMatches.length ?? 0) > 0 && (
            <Callout tone="warning" title="下列已鎖定的場次會刪除。"
              body={<ul>{confirmation?.lockedMatches.map(({ id, label }) => <li key={id}>{label}</li>)}</ul>} />
          )}
          <WarningList messages={warningMessages} id={confirmWarningId} />
          {scheduleWarnings.length > 0 && <WarningList title="這樣排會有衝突" messages={scheduleWarnings.map(({ message }) => message)} />}
          <form
            id={formId}
            action={formAction}
            className={styles.form}
            onSubmit={handleSubmit}
          >
            <input type="hidden" name="tournamentId" value={tournamentId} />
            <input type="hidden" name="divisionId" value={divisionId} />
            <input type="hidden" name="stageId" value={stageId} />
            <input type="hidden" name="expectedDrawVersion" value={expectedDrawVersion} />
            {!scheduleBlocked && warningKey !== undefined && <>
              <input type="hidden" name="warningKey" value={warningKey} />
              <label className={confirmStyles.sheetCheck}>
                <Checkbox native checked={checkedWarning === warningKey} disabled={pending}
                  onChange={(event) => setCheckedWarning(event.currentTarget.checked ? warningKey : undefined)} />
                <span>我已確認以上情況，仍要儲存</span>
              </label>
            </>}
            {!setup && confirmation && <>
              <input type="hidden" name="expectedRevision" value={confirmation.revision} />
              <input type="hidden" name="acknowledgedLockedMatchIds"
                value={JSON.stringify(confirmation.lockedMatches.map(({ id }) => id))} />
            </>}
            <input type="hidden" name="snapshot" value={JSON.stringify(workingSnapshot)} />
            <label className={styles.reasonField} htmlFor={reasonId}>
              <span>稽核說明（選填，最多 {reasonMax} 字）</span>
              <textarea
                id={reasonId}
                name="reason"
                value={reason}
                maxLength={reasonMax}
                rows={3}
                placeholder="例如：修正同單位隊伍的分組安排"
                onChange={(event) => setReason(event.currentTarget.value)}
              />
              <span className={styles.reasonHint}>稽核原因會加上「{setup ? '賽制頁手動調整：' : '手動調整：'}」前綴。</span>
              <span className={styles.charCount}>
                已輸入 {reason.length} / {reasonMax} 字，剩餘 {Math.max(0, reasonMax - reason.length)} 字
              </span>
            </label>
          </form>
        </div>
      </ProductDialog>
    </>
  );
}
