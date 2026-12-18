vi.mock('@/lib/stages/group-confirmation-guard', () => ({ scoreConfirmationGuard: vi.fn(async () => null) }));
import { beforeEach, expect, it, vi } from 'vitest';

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
import { defaultStageConfig } from './config';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

const TOURNAMENT = '10000000-0000-4000-8000-000000000001';
const DIVISION = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '50000000-0000-4000-8000-000000000001';
const MATCH_ID = '70000000-0000-4000-8000-000000000001';
const TEAM_A = '60000000-0000-4000-8000-000000000001';
const TEAM_B = '60000000-0000-4000-8000-000000000002';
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



const sweepSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/teams/withdrawal-sweep', () => ({sweepAfterWrite:sweepSpy}));

it.each([saveScore,forfeitMatch])('S11 scoring success triggers once, failure never; keeps return shape',async(action)=>{
 sweepSpy.mockClear();
 expect(await action(INITIAL,formFor())).toEqual({error:null,savedAt:expect.any(Number)});
 expect(sweepSpy).toHaveBeenCalledExactlyOnceWith(TOURNAMENT);
 sweepSpy.mockClear();mocks.correctMatchScoreAtomicallyV2.mockResolvedValue({ok:false,code:'stale_target'});
 expect((await action(INITIAL,formFor())).error).not.toBeNull();expect(sweepSpy).not.toHaveBeenCalled();
});
it('S11 manual and automatic core submit identical expected/next payload',async()=>{
 const {prepareForfeit,commitForfeitScore}=await import('@/lib/teams/forfeit-core');
 await forfeitMatch(INITIAL,formFor());
 const manual=mocks.correctMatchScoreAtomicallyV2.mock.calls[0];
 const prepared=prepareForfeit({stages:[STAGE],matches:[MATCH],placementSeedsByStage:new Map()},MATCH,STAGE,'a');
 expect(prepared.ok).toBe(true);if(!prepared.ok)throw new Error(prepared.error);
 await commitForfeitScore(TOURNAMENT,7,manual[2],prepared.value,'a');
 expect(mocks.correctMatchScoreAtomicallyV2.mock.calls[1]).toEqual(manual);
});

it('manual forfeit with a configured winning score writes 7:0', async () => {
  mocks.listStages.mockResolvedValue([{ ...STAGE, config: { ...STAGE.config, forfeitWinScore: 7 } }]);
  expect((await forfeitMatch(INITIAL, formFor('b'))).error).toBeNull();
  expect(mocks.correctMatchScoreAtomicallyV2.mock.calls[0][3])
    .toEqual({ scoreA: 7, scoreB: 0, endScores: null, status: 'done' });
});
it('S11 saveScore reopen commits playing once and triggers pending-only wrapper',async()=>{
 const done={...MATCH,status:'done' as const,scoreA:0,scoreB:13};mocks.listScoredMatches.mockResolvedValue([done]);
 const form=formFor('a',done);form.set('intent','reopen');sweepSpy.mockClear();
 expect((await saveScore(INITIAL,form)).error).toBeNull();
 expect(mocks.correctMatchScoreAtomicallyV2).toHaveBeenCalledTimes(1);
 expect(mocks.correctMatchScoreAtomicallyV2.mock.calls[0][3]).toEqual({scoreA:0,scoreB:13,status:'playing',endScores:null});
 expect(sweepSpy).toHaveBeenCalledExactlyOnceWith(TOURNAMENT);
});
