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
  correctMatchScoreAtomically: mocks.correctMatchScoreAtomicallyV2,
}));
vi.mock('@/lib/stages/propagate', () => ({
  placementSeedsForStageData: vi.fn(() => new Map()),
  planPropagation: mocks.planPropagation,
  propagationBlockMessage: vi.fn(() => 'BLOCKED'),
}));

import { saveScore, forfeitMatch, type ScoreState } from '@/app/(app)/t/[id]/scoring/actions';
import { COURT_DISABLED_ERROR, NOT_FORFEITABLE_ERROR, UNKNOWN_SCORE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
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
    expectedStatus: match.status, expectedStartedAt: match.actualStartedAt ?? '', scoreA: '5', scoreB: '2',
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


it.each([saveScore, forfeitMatch])('allows another match to have advanced the global revision', async (action) => {
  mocks.readScheduleRevision.mockResolvedValue(10);
  expect((await action(INITIAL, formFor())).error).toBeNull();
  expect(mocks.correctMatchScoreAtomicallyV2).toHaveBeenCalledTimes(1);
});
it.each([saveScore, forfeitMatch])('rejects two old screens for the same target with a refresh prompt', async (action) => {
  const old = formFor();
  expect((await action(INITIAL, old)).error).toBeNull();
  mocks.correctMatchScoreAtomicallyV2.mockClear();
  mocks.readScheduleRevision.mockResolvedValue(8);
  mocks.listScoredMatches.mockResolvedValue([{ ...MATCH, scoreA: 5, scoreB: 2, status: 'playing' }]);
  expect((await action(INITIAL, old)).error).toBe(MOVED);
  expect(mocks.correctMatchScoreAtomicallyV2).not.toHaveBeenCalled();
});
it('S4: saveScore maps a disabled court (ZC001, e.g. reopen) to the shared message; other errors stay unknown', async () => {
  mocks.correctMatchScoreAtomicallyV2.mockResolvedValue({ ok: false, code: 'court_disabled' });
  expect(await saveScore(INITIAL, formFor())).toEqual({ ...INITIAL, error: COURT_DISABLED_ERROR });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  mocks.correctMatchScoreAtomicallyV2.mockResolvedValue({ ok: false, code: 'unknown' });
  expect((await saveScore(INITIAL, formFor())).error).toBe(UNKNOWN_SCORE_ERROR);
});
it('rejects a mixed snapshot before the v2 RPC', async () => {
  mocks.readScheduleRevision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  expect((await saveScore(INITIAL, formFor())).error).toBe(MOVED);
  expectNoWrite();
});
it('maps a newly started downstream blocker to a conflict', async () => {
  mocks.correctMatchScoreAtomicallyV2.mockResolvedValue({ ok: false, code: 'blocked_dependency',
    blocked: [{ stageId: STAGE_ID, matchKey: 'rr:r1:m2' }] });
  expect((await saveScore(INITIAL, formFor())).error).toBe(MOVED);
});
