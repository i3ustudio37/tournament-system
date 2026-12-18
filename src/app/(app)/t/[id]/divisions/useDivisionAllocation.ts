'use client';

import { useCallback, useLayoutEffect } from 'react';
import { useDivisionDraftState, type DivisionDraftRegistry } from '@/lib/divisions/draft-scope';
import {
  type AllocationFailure,
  type AllocationRevision,
  revisionForAllocation,
} from '@/lib/divisions/allocation-revision';
import {
  allocationChanged,
  draftWindowErrors,
  extractClearedMatchesNotice,
  initialDivisionDraft,
  type DivisionDraft,
} from '@/lib/divisions/board';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import type { DivisionSnapshot, EnqueueDivisionWrite } from '../DivisionBoard';
import type { DivisionSavePhase } from './DivisionEditor';
import { replaceDivisionResources, type ResourceWriteState } from '../resource-actions';

const INITIAL: ResourceWriteState = { error: null, savedAt: null };
const CONFLICT: AllocationFailure = {
  kind: 'conflict', error: '資料剛被其他分頁更新，請重新整理後再試。',
};

interface Pairing {
  revision: number;
  allocation: DivisionDraft;
  courts: readonly Court[];
  days: readonly EventDay[];
}

interface Confirmation {
  draft: DivisionDraft;
  revision: number | null;
}

interface Intent {
  draft: DivisionDraft;
  confirmation: Confirmation | null;
}

interface State {
  paired: Pairing;
  draft: DivisionDraft;
  intent: Intent | null;
  confirmation: Confirmation | null;
  editor: string | null;
  submitted: DivisionDraft | null;
  failure: AllocationFailure | null;
  saved: boolean;
  discarded: boolean;
  notice: string | null;
  windowReset: number;
}

function initialState(paired: Pairing): State {
  return {
    paired, draft: paired.allocation, intent: null, confirmation: null,
    editor: null, submitted: null, failure: null, saved: false, discarded: false, notice: null, windowReset: 0,
  };
}

function isBlocked(failure: AllocationFailure | null) {
  return failure !== null && failure.kind !== 'rejected';
}

function buildAllocationForm(tournamentId: string, divisionId: string, paired: Pairing) {
  const { allocation: draft, revision, days } = paired;
  const data = new FormData();
  data.set('tournamentId', tournamentId);
  data.set('divisionId', divisionId);
  data.set('revision', String(revision));
  draft.courtIds.forEach((id) => data.append('courtIds', id));
  for (const day of days) {
    if (!draft.dayIds.includes(day.id)) continue;
    data.append('dayIds', day.id);
    (draft.windows[day.id] ?? []).forEach((window, n) => {
      data.set(`dayWindow:${day.id}:${n}:start`, window.start);
      data.set(`dayWindow:${day.id}:${n}:end`, window.end);
    });
  }
  return data;
}

export function useDivisionAllocation({
  tournamentId, division, courts, days, snapshotRevision, version, getVersion, enqueueWrite,
  editorInstance, registry, structureLocked, needsConfirmation, specimenMode, onSpecimenSave, onRefresh,
}: {
  tournamentId: string;
  division: Division;
  courts: readonly Court[];
  days: readonly EventDay[];
  snapshotRevision: number;
  version: AllocationRevision<DivisionSnapshot>;
  getVersion: () => AllocationRevision<DivisionSnapshot>;
  enqueueWrite: EnqueueDivisionWrite;
  editorInstance: string;
  registry: DivisionDraftRegistry;
  structureLocked: boolean;
  needsConfirmation: boolean;
  specimenMode: boolean;
  onSpecimenSave: (value: DivisionDraft) => void;
  onRefresh: () => void;
}) {
  const { store, state } = useDivisionDraftState(registry, `${division.id}:allocation`, editorInstance,
    () => initialState({
      revision: snapshotRevision, allocation: initialDivisionDraft(division, courts, days), courts, days,
    }),
    (entry) => entry.editor !== null || entry.intent !== null || entry.confirmation !== null
      || allocationChanged(entry.paired.allocation, entry.draft)
      || getVersion().blocks[division.id]?.kind === 'unknown');
  const update = useCallback((patch: Partial<State>) => {
    store.set({ ...store.get(), ...patch });
  }, [store]);

  // An open sheet and its consent belong to the rendered editor only.
  useLayoutEffect(() => () => {
    if (store.get().confirmation) update({ confirmation: null });
  }, [store, update]);

  useLayoutEffect(() => {
    const { paired, draft, editor, confirmation, failure, discarded } = store.get();
    if (specimenMode || editor || version.ticket || version.blocks[division.id]) return;
    const dirty = allocationChanged(paired.allocation, draft);
    if (!dirty && !confirmation && (failure?.kind !== 'conflict' || discarded)
      && snapshotRevision > paired.revision && snapshotRevision === version.highWater) {
      const allocation = initialDivisionDraft(division, courts, days);
      update({
        paired: { revision: snapshotRevision, allocation, courts, days },
        draft: allocation, failure: null, notice: null, windowReset: store.get().windowReset + 1,
      });
      return;
    }
    const sent = revisionForAllocation(version, division.id, paired.revision);
    if ((dirty && sent === null) || (confirmation && (confirmation.revision !== sent
      || allocationChanged(confirmation.draft, draft)))) {
      if (failure?.kind !== 'conflict' || confirmation) {
        update({ failure: CONFLICT, confirmation: null, intent: null, discarded: false, saved: false, notice: null });
      }
    }
  }, [courts, days, division, snapshotRevision, specimenMode, state.editor, state.draft, state.confirmation, version, store, update]);

  const drain = async () => {
    let notice: string | null = null;
    try {
      while (store.get().intent) {
        const request: { submitted?: Pairing; conflict?: boolean } = {};
        const result = await enqueueWrite({ kind: 'allocation', divisionId: division.id, editorInstance }, () => {
          const { paired, intent } = store.get();
          if (!intent) return null;
          update({ intent: null });
          if (!allocationChanged(paired.allocation, intent.draft)) return null;

          const board = getVersion();
          if (board.blocks[division.id]) return null;
          const sent = revisionForAllocation(board, division.id, paired.revision);
          const consent = intent.confirmation;
          if (sent === null || (consent && (consent.revision !== sent
            || allocationChanged(consent.draft, intent.draft)))) {
            request.conflict = true;
            return null;
          }
          const snapshot = board.snapshot;
          if (publishedSettingsPolicy('allocation', snapshot.isPublished).structureFieldsDisabled
            || ((snapshot.unstartedMatchCounts[division.id] ?? 0) > 0 && !consent)
            || Object.keys(draftWindowErrors(intent.draft, paired.days)).length > 0) return null;

          const submitted = { ...paired, revision: sent, allocation: intent.draft };
          request.submitted = submitted;
          update({ submitted: intent.draft });
          const form = buildAllocationForm(tournamentId, division.id, submitted);
          return { sent, allocation: submitted.allocation, run: () => replaceDivisionResources(INITIAL, form) };
        });

        if (request.conflict) {
          update({ failure: CONFLICT, intent: null, saved: false, notice: null });
          break;
        }
        const submitted = request.submitted;
        if (!result || !submitted) continue;
        if (result.error) {
          const { paired, draft } = store.get();
          const sent = revisionForAllocation(getVersion(), division.id, paired.revision);
          const failure = result.outcomeUnknown ? null : result.locked
            ? { kind: 'locked' as const, error: result.error }
            : result.conflict ? { kind: 'conflict' as const, error: result.error }
            : sent === null ? CONFLICT
            : allocationChanged(paired.allocation, draft)
              ? { kind: 'rejected' as const, error: result.error }
              : null;
          update({ failure, intent: null, saved: false, notice: null });
          break;
        }

        // The queue has verified this is the RPC commit version of this exact value.
        update({ paired: { ...submitted, revision: result.revision! }, failure: null, saved: true });
        notice = extractClearedMatchesNotice(result.notice) ?? notice;
        onRefresh();
      }
    } finally {
      store.finishWork();
      const completed = store.get();
      // A clean remount must start from the accepted complete snapshot. A
      // locally proven write alone is insufficient to pair that remount.
      const reset = store.getOwner() !== editorInstance && completed.saved
        && !allocationChanged(completed.paired.allocation, completed.draft);
      const snapshot = getVersion().snapshot;
      const fresh = reset ? snapshot.divisions.find((item) => item.id === division.id) : undefined;
      if (fresh) {
        store.set(initialState({
          revision: snapshot.revision, courts: snapshot.courts, days: snapshot.days,
          allocation: initialDivisionDraft(fresh, snapshot.courts, snapshot.days),
        }));
      } else {
        update({ editor: null, submitted: null, confirmation: null, notice });
      }
    }
  };

  const submit = (confirmation: Confirmation | null = null) => {
    const { draft, paired, failure, editor, submitted, intent } = store.get();
    const latest = intent?.draft ?? submitted;
    if ((editor && editor !== editorInstance)
      || (editor && !confirmation && latest && !allocationChanged(latest, draft))) return store.getWork();
    if (structureLocked || isBlocked(failure) || getVersion().blocks[division.id]
      || (needsConfirmation && !confirmation)
      || Object.keys(draftWindowErrors(draft, paired.days)).length > 0
      || (!editor && !allocationChanged(paired.allocation, draft))) return;
    if (specimenMode) {
      update({ paired: { ...paired, allocation: draft }, failure: null, confirmation: null, saved: true });
      onSpecimenSave(draft);
      return;
    }

    update({ intent: { draft, confirmation }, editor: editorInstance, failure: null, discarded: false, notice: null });
    return store.startWork(drain, () => update({ intent: null, confirmation: null }));
  };

  const edit = (makeDraft: (draft: DivisionDraft) => DivisionDraft, immediate: boolean) => {
    if (structureLocked || getVersion().blocks[division.id]?.kind === 'unknown') return;
    const { draft, failure, editor } = store.get();
    if (editor && editor !== editorInstance) return;
    const next = makeDraft(draft);
    const changed = allocationChanged(draft, next);
    update({
      draft: next, failure: isBlocked(failure) ? failure : null,
      discarded: false, saved: false, notice: null,
    });
    if (immediate) void submit();
    return changed;
  };

  const discard = () => {
    const { paired, editor, confirmation, failure, windowReset } = store.get();
    const board = getVersion();
    const block = board.blocks[division.id];
    if (editor || confirmation || block?.kind === 'unknown') return;
    const snapshot = board.snapshot;
    const freshDivision = snapshot.divisions.find((item) => item.id === division.id);
    const canAdopt = block?.kind !== 'locked' && freshDivision && snapshot.revision > paired.revision
      && snapshot.revision === board.highWater && !board.ticket;
    const next = canAdopt ? {
      revision: snapshot.revision,
      allocation: initialDivisionDraft(freshDivision, snapshot.courts, snapshot.days),
      courts: snapshot.courts,
      days: snapshot.days,
    } : paired;
    update({
      paired: next, draft: next.allocation, intent: null, confirmation: null,
      failure: block ?? (failure?.kind === 'conflict' && !canAdopt ? failure : null),
      discarded: true, saved: false, notice: null, windowReset: windowReset + 1,
    });
  };

  const openConfirmation = () => {
    const { paired, draft } = store.get();
    const revision = specimenMode ? paired.revision
      : revisionForAllocation(getVersion(), division.id, paired.revision);
    update({ confirmation: { draft, revision } });
  };

  const block = version.blocks[division.id];
  const failure = block ?? state.failure;
  const dirty = allocationChanged(state.paired.allocation, state.draft);
  const windowErrors = draftWindowErrors(state.draft, state.paired.days);
  const awaitingConfirmation = dirty && needsConfirmation && !isBlocked(failure)
    && Object.keys(windowErrors).length === 0;
  const hasDraftToDiscard = dirty || (failure?.kind === 'conflict' && !state.discarded);
  const showDiscard = hasDraftToDiscard && !state.editor && !state.confirmation && block?.kind !== 'unknown';
  const phase: DivisionSavePhase = state.editor ? 'saving' : failure || Object.keys(windowErrors).length > 0 ? 'error'
    : awaitingConfirmation ? 'pending_confirm' : dirty ? 'draft' : state.saved ? 'saved' : 'idle';

  return {
    ...state, dirty, windowErrors, phase, failure, awaitingConfirmation, showDiscard,
    busy: state.editor !== null,
    resuming: state.editor !== null && state.editor !== editorInstance,
    navigation: () => {
      const now = store.get();
      const draftChanged = allocationChanged(now.paired.allocation, now.draft);
      const latest = now.intent?.draft ?? now.submitted;
      const ready = now.editor ? latest === null || allocationChanged(latest, now.draft) : draftChanged;
      return {
        blocked: now.confirmation !== null || getVersion().blocks[division.id]?.kind === 'unknown'
          || (now.failure?.kind === 'conflict' && !now.discarded)
          || (ready && (structureLocked || needsConfirmation || Boolean(now.failure)
            || Object.keys(draftWindowErrors(now.draft, now.paired.days)).length > 0)),
        ready,
        work: store.getWork(),
      };
    },
    canAdoptConflict: version.snapshot.revision > state.paired.revision
      && version.snapshot.revision === version.highWater && !version.ticket,
    edit,
    submit,
    openConfirmation,
    confirm: () => {
      if (store.get().confirmation && !store.get().editor) void submit(store.get().confirmation);
    },
    closeConfirmation: () => {
      if (!store.get().editor) update({ confirmation: null });
    },
    discard,
  };
}
