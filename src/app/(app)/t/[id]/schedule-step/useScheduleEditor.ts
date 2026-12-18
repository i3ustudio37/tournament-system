'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition, type DragEvent } from 'react';
import {
  applyScheduleDraft, discardScheduleDraft, removeDraftMatches, saveDraftLocks, saveDraftMove, saveDraftRenumber, saveDraftSwap,
} from '../schedule-draft-actions';
import { moveMatch, renumberByTime, setMatchLocks, swapMatches, type ScheduleEditState } from '../schedule-edit-actions';
import {
  canMoveScheduleMatch, canSwapScheduleMatches, scheduleEditForm, scheduleMatchNumber, schedulePositionText, scheduleRestoreDestination,
  type ScheduleEditCommand, type ScheduleEditModel, type ScheduleMatchEdit, type SchedulePosition,
} from '@/lib/stages/schedule-edit-model';

export type ScheduleEditPreview = {
  editing?: boolean;
  drag?: { id: string; target: string };
  dialog?: EditDialog;
  notice?: { message: string; undo?: ScheduleEditCommand };
  lockMenu?: boolean;
};

type PlacementCommand = Extract<ScheduleEditCommand, { kind: 'move' | 'swap' }>;
type DraftDecision = 'apply' | 'discard';

type EditDialog =
  | { kind: 'choose-move' | 'choose-swap'; match: ScheduleMatchEdit }
  | { kind: 'swap'; command: Extract<PlacementCommand, { kind: 'swap' }>; revision: number }
  | { kind: 'conflict'; command: ScheduleEditCommand; revision: number; conflicts: string[]; warningKey?: string }
  | { kind: 'renumber'; revision: number }
  | { kind: DraftDecision; revision: number; count: number; conflicts?: string[]; warningKey?: string };

const INITIAL: ScheduleEditState = { error: null, conflicts: [], savedAt: null };
// Preserve the live editor’s existing undo behavior on a revision conflict.
const DRIFT_ERROR = '無法編輯賽程，資料已更新，請重新整理後再試一次。';
const actions = { move: moveMatch, swap: swapMatches, locks: setMatchLocks, renumber: renumberByTime };
const draftActions = { move: saveDraftMove, swap: saveDraftSwap, locks: saveDraftLocks, renumber: saveDraftRenumber };
const errors = {
  move: '無法移動場次，請稍後再試。',
  swap: '無法對調場次，請稍後再試。',
  locks: '無法更新場次鎖定狀態，請稍後再試。',
  renumber: '無法依時間重新編號，請稍後再試。',
};
const positionKey = (position: SchedulePosition) => `${position.dayId}:${position.courtNo}:${position.minute}`;

export function useScheduleEditor(tournamentId: string, snapshotVersion: number, model?: ScheduleEditModel,
  disabled = false, preview?: ScheduleEditPreview, mode: 'live' | 'draft' = 'live', draftCount = 0,
) {
  const router = useRouter();
  const [draftWrite, setDraftWrite] = useState<{ version: number; cleared?: true } | null>(null);
  const localDraftVersion = mode === 'draft' ? draftWrite?.version ?? 0 : 0;
  const revision = Math.max(snapshotVersion, localDraftVersion);
  const draftChanges = draftWrite?.cleared && localDraftVersion > snapshotVersion ? 0 : draftCount;
  const [active, setActive] = useState(preview?.editing ?? false);
  const [dragging, setDragging] = useState(preview?.drag?.id ?? null);
  const dragId = useRef<string | null>(null);
  const [target, setTarget] = useState(preview?.drag?.target ?? null);
  const [dialog, setDialog] = useState<EditDialog | null>(preview?.dialog ?? null);
  const [notice, setNotice] = useState(preview?.notice ? { ...preview.notice, revision } : null);
  const [error, setError] = useState<Pick<ScheduleEditState, 'error' | 'conflicts' | 'warnings'> | null>(null);
  const [draftConflicts, setDraftConflicts] = useState<ScheduleEditState['draftConflicts']>();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const editing = active && !disabled;
  const busy = pending || disabled;
  const applyDisabled = busy || localDraftVersion > snapshotVersion;

  function refresh() {
    setNotice(null);
    setDraftConflicts(undefined);
    router.refresh();
  }

  function execute(command: ScheduleEditCommand, expected = revision, warningKey?: string) {
    if (busy || inFlight.current || !model || preview) return;
    const action = (mode === 'live' ? actions : draftActions)[command.kind];
    inFlight.current = true;
    setDialog(null);
    setError(null);
    setDraftConflicts(undefined);
    startTransition(async () => {
      try {
        const form = scheduleEditForm(tournamentId, expected, command, false, mode);
        if (warningKey !== undefined) form.set('warningKey', warningKey);
        const result = await action(INITIAL, form);
        if (result.refresh) refresh();
        if (result.error) {
          setError({ error: result.error, conflicts: result.conflicts, warnings: result.warnings });
          if (mode === 'live' && result.error === DRIFT_ERROR) setNotice(null);
        } else if (result.savedAt !== null) {
          const savedVersion = mode === 'draft' ? result.draftVersion : result.revision ?? expected + 1;
          if (savedVersion === undefined) return;
          if (mode === 'draft') setDraftWrite({ version: savedVersion });
          if (command.kind === 'move') {
            const crossDay = command.match.position?.dayId !== command.position.dayId;
            setNotice({
              message: command.undo
                ? `${scheduleMatchNumber(command.match)} 已復原至 ${scheduleRestoreDestination(model, command.position)}`
                : `${scheduleMatchNumber(command.match)} 已移到 ${schedulePositionText(model, command.position, crossDay)}`,
              undo: !command.undo && command.match.position ? {
                ...command, match: { ...command.match, position: command.position }, position: command.match.position, undo: true,
              } : undefined,
              revision: savedVersion,
            });
          } else {
            setNotice(null);
          }
        } else if (result.status === 'needs_confirmation' && result.warningKey) {
          setDialog({ kind: 'conflict', command, revision: result.revision ?? expected, conflicts: result.conflicts, warningKey: result.warningKey });
        }
      } catch {
        setError({ error: errors[command.kind], conflicts: [] });
        if (mode === 'draft') refresh();
      } finally {
        inFlight.current = false;
      }
    });
  }

  function requestDraft(kind: DraftDecision) {
    if (mode !== 'draft' || busy || draftChanges === 0 || (kind === 'apply' && applyDisabled)) return;
    if (kind === 'apply') executeDraft({ kind, count: draftChanges }, snapshotVersion, undefined, true);
    else setDialog({ kind, revision, count: draftChanges });
  }

  function executeDraft(command: { kind: DraftDecision; count: number } | { kind: 'remove'; matchId: string },
    expected = revision, warningKey?: string, isPreview = false,
  ) {
    if (mode !== 'draft' || busy || inFlight.current) return;
    const { kind } = command;
    if (kind === 'apply' && (applyDisabled || expected !== snapshotVersion)) {
      setDialog(null);
      return;
    }
    inFlight.current = true;
    if (!isPreview) {
      setDialog(null);
      setError(null);
    }
    startTransition(async () => {
      try {
        const form = new FormData();
        form.set('tournamentId', tournamentId);
        form.set('expectedDraftVersion', String(expected));
        if (isPreview) form.set('preview', '1');
        if (warningKey !== undefined) form.set('warningKey', warningKey);
        let result: ScheduleEditState;
        if (command.kind === 'remove') {
          form.append('matchIds', command.matchId);
          result = await removeDraftMatches(INITIAL, form);
        } else {
          setDraftConflicts(undefined);
          result = await (command.kind === 'apply' ? applyScheduleDraft : discardScheduleDraft)(INITIAL, form);
        }
        if (isPreview && !result.error) setError(null);
        if (result.refresh) refresh();
        if (result.error) setError(result);
        else if (result.draftConflicts) setDraftConflicts(result.draftConflicts);
        else if (command.kind === 'apply' && isPreview && result.ready) {
          setDialog({ kind: 'apply', count: command.count, revision: expected });
        } else if (!isPreview && result.savedAt !== null && result.draftVersion !== undefined) {
          if (command.kind === 'remove') {
            setDraftWrite({ version: result.draftVersion });
            setDraftConflicts(conflicts => conflicts?.filter(({ matchId }) => matchId !== command.matchId));
            setNotice(null);
          } else {
            setDraftWrite({ version: result.draftVersion, cleared: true });
            setActive(false);
            endDrag();
            setNotice({
              message: command.kind === 'apply' ? `已套用 ${result.changedCount ?? command.count} 場變更。` : '已捨棄草稿。',
              revision: result.draftVersion,
            });
          }
        } else if (command.kind === 'apply' && result.status === 'needs_confirmation' && result.warningKey) {
          setDialog({ kind: 'apply', count: command.count, revision: result.revision ?? expected,
            conflicts: result.conflicts, warningKey: result.warningKey });
        }
      } catch {
        const operation = { apply: '套用草稿', discard: '捨棄草稿', remove: '從草稿移除' }[kind];
        setError({ error: `無法${operation}，請重新整理後再試一次。`, conflicts: [] });
        refresh();
      } finally {
        inFlight.current = false;
      }
    });
  }

  function requestMove(match: ScheduleMatchEdit, position: SchedulePosition) {
    if (!model || !canMoveScheduleMatch(model, match, position)) return;
    execute({ kind: 'move', match, position });
  }

  function requestSwap(match: ScheduleMatchEdit, other: ScheduleMatchEdit) {
    if (!model || !canSwapScheduleMatches(model, match, other)) return;
    setDialog({ kind: 'swap', command: { kind: 'swap', match, other }, revision });
  }

  function endDrag() {
    dragId.current = null;
    setDragging(null);
    setTarget(null);
  }

  function dragProps(match: ScheduleMatchEdit) {
    return {
      draggable: editing && !busy && match.movable,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        if (!editing || busy || !match.movable) {
          event.preventDefault();
          return;
        }
        dragId.current = match.id;
        setDragging(match.id);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', match.id);
      },
      onDragEnd: endDrag,
    };
  }

  function dropProps(key: string, canDrop: (match: ScheduleMatchEdit) => boolean, drop: (match: ScheduleMatchEdit) => void) {
    return {
      'data-drop-target': target === key || undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => {
        const match = model?.byId[dragId.current ?? ''];
        if (!editing || busy || !match || !canDrop(match)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        setTarget(key);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setTarget(value => value === key ? null : value);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const match = model?.byId[dragId.current ?? ''];
        if (!editing || busy || !match || !canDrop(match)) return;
        event.preventDefault();
        event.stopPropagation();
        endDrag();
        drop(match);
      },
    };
  }

  function positionDrop(position: SchedulePosition) {
    return dropProps(positionKey(position), match => Boolean(model && canMoveScheduleMatch(model, match, position)),
      match => requestMove(match, position));
  }

  function matchDrop(other: ScheduleMatchEdit) {
    return dropProps(other.id, match => Boolean(model && canSwapScheduleMatches(model, match, other)),
      match => requestSwap(match, other));
  }

  function dateDrop(dayId: string) {
    return dropProps(dayId, match => canDropOnDay(dayId, match), match => {
      if (match.position) requestMove(match, { ...match.position, dayId });
    });
  }

  function canDropOnDay(dayId: string, match = model?.byId[dragging ?? '']) {
    return Boolean(model && match?.position && canMoveScheduleMatch(model, match, { ...match.position, dayId }));
  }

  return {
    mode, editing, busy, applyDisabled, revision, draftChanges, draftConflicts, dragging, dialog,
    notice: notice?.revision === revision ? notice : null, error,
    previewDrag: Boolean(preview?.drag),
    toggleEditing: () => { setActive(!active); endDrag(); },
    close: () => setDialog(null),
    choose: (kind: 'choose-move' | 'choose-swap', match: ScheduleMatchEdit) => setDialog({ kind, match }),
    renumber: () => setDialog({ kind: 'renumber', revision }),
    execute, requestDraft, executeDraft, requestMove, requestSwap, dragProps, positionDrop, dateDrop, canDropOnDay, matchDrop,
    dismissNotice: () => setNotice(null),
  };
}

export type ScheduleEditor = ReturnType<typeof useScheduleEditor>;
