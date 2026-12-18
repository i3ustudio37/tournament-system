vi.mock('@/lib/stages/group-confirmation-guard', () => ({ scoreConfirmationGuard: vi.fn(async () => null) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redirect } from 'next/navigation';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getTournamentDetail: vi.fn(),
  listStages: vi.fn(),
  listScoredMatches: vi.fn(),
  listStageEntries: vi.fn(),
  listTeams: vi.fn(),
  readScheduleRevision: vi.fn(),
  correctMatchScoreAtomicallyV2: vi.fn(),
  planPropagation: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listTeams: mocks.listTeams,
}));
vi.mock('@/lib/stages/repository', () => ({
  listStages: mocks.listStages,
  listScoredMatches: mocks.listScoredMatches,
  listStageEntries: mocks.listStageEntries,
  readScheduleRevision: mocks.readScheduleRevision,
  setMatchStartAtomicallyV2: vi.fn(),
  correctMatchScoreAtomicallyV2: mocks.correctMatchScoreAtomicallyV2,
}));
vi.mock('@/lib/stages/propagate', () => ({
  placementSeedsForStageData: vi.fn(() => new Map()),
  planPropagation: mocks.planPropagation,
  propagationBlockMessage: vi.fn(() => 'BLOCKED'),
}));

import { forfeitMatch, type ScoreState } from '@/app/(app)/t/[id]/scoring/actions';
import { NOT_FORFEITABLE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { defaultStageConfig } from './config';
import type { ScoredMatchRecord } from './results';
import { matchRef } from './schedule';
import type { StageRecord } from './types';

const TOURNAMENT = '10000000-0000-4000-8000-000000000001';
const DIVISION = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '50000000-0000-4000-8000-000000000001';
const MATCH_ID = '70000000-0000-4000-8000-000000000001';
const TEAM_A = '60000000-0000-4000-8000-000000000001';
const TEAM_B = '60000000-0000-4000-8000-000000000002';
const GENERIC = '無法儲存，請稍後再試。';
const MOVED = '這場比賽的資料已更新，請重新整理頁面後再試。';
const INITIAL: ScoreState = { error: null, savedAt: null };
const STAGE: StageRecord = {
  id: STAGE_ID, divisionId: DIVISION, stageOrder: 1, name: '預賽',
  format: 'round_robin', config: { ...defaultStageConfig('round_robin'), pointsToWin: 11 }, status: 'active',
};
const MATCH: ScoredMatchRecord = {
  id: MATCH_ID, stageId: STAGE_ID, matchKey: 'rr:r1:m1', roundNo: 1,
  groupNo: null, teamAId: TEAM_A, teamBId: TEAM_B,
  scoreA: null, scoreB: null, endScores: null, matchNo: 1,
  courtNo: 1, scheduledAt: null, exactTime: true, conditional: false,
  status: 'pending', actualStartedAt: null,
};

function formFor(side: string = 'a', match: ScoredMatchRecord = MATCH): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    tournamentId: TOURNAMENT, matchId: match.id, forfeitSide: side,
    expectedRevision: '7', expectedStageId: match.stageId, expectedMatchKey: match.matchKey,
    expectedTeamAId: match.teamAId ?? '', expectedTeamBId: match.teamBId ?? '',
    expectedScoreA: match.scoreA === null ? '' : String(match.scoreA),
    expectedScoreB: match.scoreB === null ? '' : String(match.scoreB),
    expectedStatus: match.status, expectedStartedAt: match.actualStartedAt ?? '',
    expectedEndScores: JSON.stringify(match.endScores?.map(({ a, b }) => [a, b]) ?? null),
  })) form.set(key, value);
  return form;
}

function expectNoWrite(): void {
  expect(mocks.correctMatchScoreAtomicallyV2).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ id: TOURNAMENT });
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.listStages.mockResolvedValue([STAGE]);
  mocks.listScoredMatches.mockResolvedValue([MATCH]);
  mocks.listStageEntries.mockResolvedValue([]);
  mocks.listTeams.mockResolvedValue([]);
  mocks.planPropagation.mockReturnValue({ updates: [], blocked: [], voided: [] });
  mocks.correctMatchScoreAtomicallyV2.mockResolvedValue({ ok: true, code: 'applied' });
});

describe('forfeitMatch', () => {
  it('keeps the login redirect and writes nothing for an unauthenticated caller', async () => {
    mocks.requireUser.mockImplementation(() => redirect('/login'));
    await expect(forfeitMatch(INITIAL, new FormData())).rejects.toThrow('NEXT_REDIRECT');
    expectNoWrite();
  });

  it('hides another owner’s tournament', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);
    expect((await forfeitMatch(INITIAL, formFor())).error).toBe('找不到這場賽事，或賽事已刪除。');
    expect(mocks.getTournamentDetail).toHaveBeenCalledExactlyOnceWith(TOURNAMENT, 'owner');
    expectNoWrite();
  });

  it.each([['c'], [''], ['A']])('rejects forfeitSide %j before reading a snapshot', async (side) => {
    expect((await forfeitMatch(INITIAL, formFor(side))).error).toBe(GENERIC);
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('writes the opponent’s pointsToWin:0 through the existing score RPC when side a forfeits', async () => {
    expect(await forfeitMatch(INITIAL, formFor('a'))).toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.correctMatchScoreAtomicallyV2).toHaveBeenCalledExactlyOnceWith(
      TOURNAMENT, 7,
      {
        id: MATCH_ID, tournamentId: TOURNAMENT, divisionId: DIVISION,
        stageId: STAGE_ID, matchKey: MATCH.matchKey, teamAId: TEAM_A, teamBId: TEAM_B,
        scoreA: null, scoreB: null, endScores: null, status: 'pending', actualStartedAt: null,
      },
      { scoreA: 0, scoreB: 11, endScores: null, status: 'done' },
      'a',
    );
    // the propagation rehearsal ran against the rows as they would be after the write
    const rehearsed = mocks.planPropagation.mock.calls.at(-1)![1] as ScoredMatchRecord[];
    expect(rehearsed.find((entry) => entry.id === MATCH_ID)).toMatchObject({ scoreA: 0, scoreB: 11, status: 'done' });
    expect(mocks.revalidatePath.mock.calls).toEqual(
      ['standings', 'schedule', 'bracket'].map((route) => [`/t/${TOURNAMENT}/${route}`]),
    );
  });

  it('side b forfeiting gives side a the win', async () => {
    await forfeitMatch(INITIAL, formFor('b'));
    expect(mocks.correctMatchScoreAtomicallyV2.mock.calls[0][3]).toEqual(
      { scoreA: 11, scoreB: 0, endScores: null, status: 'done' },
    );
  });

  it('accepts a globally advanced revision when the target is unchanged', async () => {
    mocks.readScheduleRevision.mockResolvedValue(8);
    expect((await forfeitMatch(INITIAL, formFor())).error).toBeNull();
    expect(mocks.listScoredMatches).toHaveBeenCalled();
    expect(mocks.correctMatchScoreAtomicallyV2).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['expectedTeamAId', TEAM_B], ['expectedScoreA', '0'], ['expectedStatus', 'playing'],
    ['expectedMatchKey', 'rr:r1:m2'],
  ])('rejects drift in %s', async (field, value) => {
    const form = formFor();
    form.set(field, value);
    expect((await forfeitMatch(INITIAL, form)).error).toBe(MOVED);
    expectNoWrite();
  });

  // The server re-reads the match; the request may agree with the stored row and still be ineligible.
  it.each([
    ['finished', { ...MATCH, status: 'done' as const, scoreA: 11, scoreB: 3 }],
    ['pending with a stray score', { ...MATCH, scoreA: 1, scoreB: 0 }],
    ['a bye (single elimination, one side empty)', { ...MATCH, matchKey: 'se:r1:m1', teamBId: null }],
    ['waiting on a feeder (both teams empty)', { ...MATCH, teamAId: null, teamBId: null }],
  ])('does not forfeit a %s match even when the request matches it', async (_label, match) => {
    mocks.listScoredMatches.mockResolvedValue([match]);
    const result = await forfeitMatch(INITIAL, formFor('a', match));
    expect(result.error).not.toBeNull();
    expect(result.savedAt).toBeNull();
    expectNoWrite();
  });

  it('does not forfeit a match the stage has voided', async () => {
    const reset = { ...MATCH, matchKey: 'de:gf:2', conditional: true };
    mocks.listScoredMatches.mockResolvedValue([reset]);
    mocks.planPropagation.mockReturnValue({ updates: [], blocked: [], voided: [matchRef(STAGE_ID, reset.matchKey)] });
    expect((await forfeitMatch(INITIAL, formFor('a', reset))).error).toBe(NOT_FORFEITABLE_ERROR);
    expectNoWrite();
  });

  it('reports a refused write (not_published) without revalidating', async () => {
    mocks.correctMatchScoreAtomicallyV2.mockResolvedValue({ ok: false, code: 'not_published' });
    expect((await forfeitMatch(INITIAL, formFor())).error).not.toBeNull();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

it.each([0, 5])('forfeits playing score %i, retaining the start expectation', async (scoreA) => {
  const match = { ...MATCH, status: 'playing' as const, scoreA, scoreB: 3, endScores: [{ a: scoreA, b: 3 }], actualStartedAt: '2026-11-11T01:00:00Z' };
  mocks.listScoredMatches.mockResolvedValue([match]);
  expect((await forfeitMatch(INITIAL, formFor('a', match))).error).toBeNull();
  expect(mocks.correctMatchScoreAtomicallyV2).toHaveBeenCalledWith(TOURNAMENT, 7, expect.objectContaining({ scoreA, scoreB: 3, status: 'playing', actualStartedAt: match.actualStartedAt, endScores: match.endScores }), { scoreA: 0, scoreB: 11, endScores: null, status: 'done' }, 'a');
});
