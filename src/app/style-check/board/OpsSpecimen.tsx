'use client';

import { courtDisableState, parseCourtDisable } from '@/lib/board/court-disable';
import { RANK_CONFIRM_COPY } from '@/lib/board/rank-confirm';
import { tiebreakTraits } from '@/lib/engine/tiebreak-order';
import { ADVANCEMENT_INCOMPLETE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { teamSetKey } from '@/lib/stages/tie-prompt';
import { TIE_RESOLUTION_ERRORS } from '@/lib/stages/tie-resolution-records';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Board, type BoardProps } from '@/app/(board)/board/[id]/Board';
import type { AnnouncementActions } from '@/app/(board)/board/[id]/Announcements';
import type { OpsActions } from '@/app/(board)/board/[id]/OpsActions';

/** Local-only fixture: records the exact payload and never calls a real mutation. */
export function OpsSpecimen(props: BoardProps) {
  const searchParams = useSearchParams();
  const [data, setData] = useState(props.data);
  const [seenData, setSeenData] = useState(props.data);
  if (props.data !== seenData) {
    setSeenData(props.data);
    // A same-fixture router refresh must retain the local mock mutation.
    setData((current) => JSON.stringify(props.data) === JSON.stringify(seenData) && current ? { ...current } : props.data);
  }
  const [ops, setOps] = useState(() => {
    const end = searchParams.get('tieEnd');
    const standings = props.ops?.standings['senior-rr'];
    if (!props.ops || !standings || searchParams.get('board') !== '202' || (end !== 'playoff' && end !== 'lot')) return props.ops;
    return {
      ...props.ops,
      standings: { ...props.ops.standings, 'senior-rr': { ...standings, tieEnd: tiebreakTraits(`rr-v1:pd.pf;end=${end}`).end } },
    };
  });
  async function mutation(_previous: unknown, form: FormData, name: string) {
    window.dispatchEvent(new CustomEvent('ops-action', { detail: { name, fields: [...form.entries()] } }));
    await new Promise((resolve) => setTimeout(resolve, 350));
    const failure = new URLSearchParams(location.search).get('actionError');
    const tiesChanged = name === 'recordTieResolution' || name === 'deleteTieResolution';
    if (tiesChanged && failure === 'stale_revision') {
      return { error: TIE_RESOLUTION_ERRORS.stale_revision, savedAt: null, advanced: 0, code: 'stale_revision' as const };
    }
    if (failure) return { error: failure, savedAt: null, advanced: 0 };
    const revision = Number(form.get('schedule_revision')) + 1;
    if (tiesChanged) {
      const stageId = String(form.get('stageId'));
      setOps((current) => {
        if (!current?.advancement?.[stageId]) return current;
        const next = structuredClone(current);
        const state = next.advancement![stageId];
        const groupNo = Number(form.get('groupNo')) || null;
        const teamIds = form.getAll('order').map(String);
        const key = teamSetKey(teamIds);
        const table = next.standings[stageId]?.tables.find((table) =>
          (table.manual?.groupNo ?? table.confirmation?.groupNo ?? 0) === (groupNo ?? 0),
        );
        if (name === 'recordTieResolution') {
          const tie = state.ties.find((tie) => (tie.groupNo || null) === groupNo && teamSetKey(tie.teamIds) === key);
          if (!tie) return current;
          state.records.push({
            id: key, stageId, groupNo, scope: 'group', teamIds,
            method: form.get('method') === 'lot' ? 'lot' : 'playoff',
            note: String(form.get('note') || '') || null, createdAt: '',
          });
          state.ties = state.ties.filter((item) => item !== tie);
          if (table) table.usedTieKeys = [...table.usedTieKeys ?? [], key];
          if (!state.ties.length) state.step = 'submit';
        } else {
          const removed = state.records.find((record) => record.id === form.get('resolutionId'));
          if (!removed) return current;
          state.records = state.records.filter((record) => record !== removed);
          const removedKey = teamSetKey(removed.teamIds);
          for (const group of next.standings[stageId]?.tables ?? []) {
            if (!group.usedTieKeys?.includes(removedKey)) continue;
            group.usedTieKeys = group.usedTieKeys.filter((key) => key !== removedKey);
            const ranks = group.rows.filter(({ teamId }) => removed.teamIds.includes(teamId)).map(({ rank }) => rank);
            if (ranks.length) state.ties.push({ rank: Math.min(...ranks), teamIds: removed.teamIds, groupNo: removed.groupNo });
            state.step = 'tie';
          }
        }
        return next;
      });
      setData((current) => current && { ...current, revision });
    }
    if (name === 'advanceToNextStage' || name === 'withdrawAdvancement') setOps((current) => {
      if (!current?.advancement?.[form.get('stageId') === 'senior-final' ? 'senior-rr' : String(form.get('stageId'))]) return current;
      const next = structuredClone(current); const state = next.advancement!['senior-rr'];
      state.step = name === 'withdrawAdvancement' ? 'submit' : 'done';
      next.list.stages = next.list.stages.map((row) => row.stageId === 'senior-rr' ? { ...row, submitted: state.step === 'done', pending: state.step !== 'done' } : row);
      return next;
    });
    return { error: null, savedAt: 1, advanced: 2, revision: tiesChanged ? revision : undefined };
  }
  const actions: OpsActions = {
    advanceToNextStage: (state, form) => mutation(state, form, 'advanceToNextStage'), withdrawAdvancement: (state, form) => mutation(state, form, 'withdrawAdvancement'), redrawAdvancement: (state, form) => mutation(state, form, 'redrawAdvancement'), recordAdvancementOverride: (state, form) => mutation(state, form, 'recordAdvancementOverride'), revertAdvancementOverride: (state, form) => mutation(state, form, 'revertAdvancementOverride'), recordTieResolution: (state, form) => mutation(state, form, 'recordTieResolution'), deleteTieResolution: (state, form) => mutation(state, form, 'deleteTieResolution'), drawSwissRound: (state, form) => mutation(state, form, 'drawSwissRound'),
    previewAdvancement: async () => ({ error: null, random: false, fills: [] }),
  };
  const announcements: AnnouncementActions = {
    postAnnouncement: async (state, form) => {
      const result = await mutation(state, form, 'postAnnouncement');
      if (!result.error) setOps((current) => current ? { ...current, announcements: [{ id: 'notice-new', body: String(form.get('body')), createdAt: new Date(props.data!.renderedAt).toISOString() }, ...current.announcements ?? []] } : current);
      return result;
    },
    deleteAnnouncement: async (state, form) => {
      const result = await mutation(state, form, 'deleteAnnouncement');
      if (!result.error) setOps((current) => current ? { ...current, announcements: current.announcements?.filter((item) => item.id !== form.get('announcementId')) } : current);
      return result;
    },
  };
  const moveActions = {
    applyCalls: async (form: FormData) => {
      await mutation(null, form, 'applyCalls');
      const moves = JSON.parse(String(form.get('moves'))) as { match_id: string; court_no: number }[];
      setData((current) => current ? { ...current, matches: current.matches.map((match) => { const move = moves.find((move) => move.match_id === match.id); return move ? { ...match, court: move.court_no } : match; }) } : current);
      return { ok: true as const, revision: 2, batchId: 'fixture' };
    },
    adjustMatch: async (_previous: unknown, form: FormData) => {
      const result = await mutation(null, form, 'adjustMatch');
      if (!result.error) setData((current) => current ? { ...current, matches: current.matches.map((match) => match.id === form.get('matchId') ? { ...match, court: Number(form.get('courtNo')) } : match) } : current);
      return { ...result, conflicts: [], pendingPlacement: null };
    },
  };
  const scoreActions = {
    saveScore: async (_previous: unknown, form: FormData) => scoreMutation(form, 'saveScore'),
    forfeitMatch: async (_previous: unknown, form: FormData) => scoreMutation(form, 'forfeitMatch'),
  };
  async function scoreMutation(form: FormData, name: string) {
    const result = await mutation(null, form, name);
    const code = new URLSearchParams(location.search).get('scoreError');
    if (code) {
      const errors: Record<string, string> = {
        court_disabled: '這個場地已停用。',
        blocked_dependency: '後續場次已經開始，不能復原，請用更正',
        advancement_tie: RANK_CONFIRM_COPY.fullUnwind,
        advancement_incomplete: ADVANCEMENT_INCOMPLETE_ERROR,
        stale_revision: '這場比賽的資料已經改變，請重新整理頁面再試一次。',
        stale_target: '這場比賽的資料已經改變，請重新整理頁面再試一次。',
      };
      return { error: errors[code] ?? code, code, savedAt: null };
    }
    if (result.error) return result;
    setData((current) => current ? { ...current, revision: current.revision + 1, matches: current.matches.map((match) => {
      if (match.id !== form.get('matchId')) return match;
      if (form.get('intent') === 'reopen') return { ...match, status: 'playing', boardStatus: 'lv' };
      const side = form.get('forfeitSide');
      const forfeitWinScore = match.forfeitWinScore ?? match.pointsToWin;
      const forfeitLoseScore = match.forfeitLoseScore ?? 0;
      return { ...match, scoreA: side ? side === 'a' ? forfeitLoseScore : forfeitWinScore : Number(form.get('scoreA')), scoreB: side ? side === 'b' ? forfeitLoseScore : forfeitWinScore : Number(form.get('scoreB')), endScores: null, status: 'done', boardStatus: 'dn' };
    }) } : current);
    return result;
  }
  return <Board {...props} scoreActions={scoreActions} data={data} moveActions={props.initialUi?.courtDisables ? moveActions : undefined} courtDisableAction={async (form) => {
    const result = await mutation(null, form, 'setCourtDisabled');
    const failure = new URLSearchParams(location.search).get('disableError');
    if (result.error || failure) return { ok: false, code: 'unknown', matchId: null, error: result.error ?? failure! };
    const input = parseCourtDisable(form)!;
    setData((current) => current ? { ...current, courts: current.courts.map((court) => court.courtNo === input.courtNo ? { ...court, disabled: input.disabled } : court) } : current);
    return courtDisableState({ ok: true, revision: (data?.revision ?? 0) + 1 });
  }} ops={ops} opsActions={actions} announcementActions={announcements} />;
}
