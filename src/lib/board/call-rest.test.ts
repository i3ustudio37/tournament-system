import { expect, it } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { canReuseCallRest, confirmedCallRecords, pruneCallRest, type ConfirmedCallRest } from './call-rest';
import type { LiveBufferWarning } from './live-buffer';
import type { BoardData } from './model';

const fixture = boardFixture(8);
const match = { ...fixture.matches.find(({ boardStatus }) => boardStatus === 'wt')!, court: 1 };
const targets = [{ match_id: match.id, court_no: 1 }];
const call = { matchId: match.id, courtNo: 1, batchId: 'call-batch' };
const board: BoardData = { ...fixture, matches: [match], courtMove: { matches: [], calls: [call] } };
const applied = { ok: true, revision: board.revision } as const;
const confirmed: ConfirmedCallRest = { ...applied, restConfirmed: true, batches: [call] };
const firstWarning: LiveBufferWarning = { kind: 'team_buffer', targetId: match.id, teamId: match.teamAId!,
  previousMatchId: 'previous-a', previousFinishedAt: '2026-12-06T15:00:00Z', earliestStartAt: '2026-12-06T15:10:00Z',
  message: '甲隊在第 4 場後休息不足，最早 23:10 可開始' };
const secondWarning: LiveBufferWarning = { ...firstWarning, teamId: match.teamBId!, previousMatchId: 'previous-b' };
const startWarning = { ...firstWarning, courtNo: call.courtNo, batchId: call.batchId };
const records = confirmedCallRecords(board, targets, [firstWarning, secondWarning], confirmed);

it('reuses identical warnings, including when some of the confirmed warnings have expired', () => {
  expect(canReuseCallRest(records, [startWarning])).toBe(true);
  expect(canReuseCallRest(records, [{ ...secondWarning, courtNo: 1, batchId: call.batchId }, startWarning])).toBe(true);
  expect(canReuseCallRest(records, [])).toBe(false);
});

it.each<Partial<LiveBufferWarning>>([
  { targetId: 'different-target' }, { teamId: 'different-team' },
  { previousMatchId: 'different-previous' }, { previousFinishedAt: '2026-12-06T15:00:00.001Z' },
  { earliestStartAt: '2026-12-06T15:10:00.001Z' }, { message: '提醒文字已修改' },
  { courtNo: 2 }, { courtNo: null }, { batchId: 'second-call-batch' }, { batchId: null },
])('requires confirmation again when the evidence changes (%j)', (changed) => {
  expect(canReuseCallRest(records, [startWarning, { ...startWarning, ...changed }])).toBe(false);
});

it('requires confirmation again after a reload or a call without confirmation metadata', () => {
  expect(canReuseCallRest([], [startWarning])).toBe(false);
  expect(confirmedCallRecords(board, targets, [firstWarning], applied)).toEqual([]);
  expect(confirmedCallRecords(board, targets, undefined, confirmed)).toEqual([]);
  expect(confirmedCallRecords(board, targets, [firstWarning], { ...confirmed, batches: [] })).toEqual([]);
});

it('retains evidence while the authoritative snapshot catches up or an unrelated revision advances', () => {
  expect(pruneCallRest(records, { ...board, revision: board.revision - 1, matches: [], courtMove: undefined })).toBe(records);
  expect(pruneCallRest(records, { ...board, revision: board.revision + 1 })).toBe(records);
});

it.each<Partial<BoardData>>([
  { tournamentId: 'different-tournament' },
  { courtMove: { matches: [], calls: [] } },
  { courtMove: { matches: [], calls: [{ ...call, courtNo: 2 }] } },
  { courtMove: { matches: [], calls: [{ ...call, batchId: 'new-call' }] } },
  { matches: [{ ...match, teamBId: 'replacement' }] },
  { matches: [{ ...match, boardStatus: 'lv' }] },
  { matches: [{ ...match, boardStatus: 'dn' }] },
])('clears evidence when the current call or match changes (%j)', (changed) => {
  const remaining = pruneCallRest(records, { ...board, ...changed });
  expect(remaining).toEqual([]);
  expect(canReuseCallRest(remaining, [startWarning])).toBe(false);
});
