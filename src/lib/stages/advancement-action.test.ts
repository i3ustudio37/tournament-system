vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmations', () => ({ listGroupConfirmations: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmation', async (original) => ({ ...await original<typeof import('./group-confirmation')>(), confirmationRequirement: vi.fn(() => null) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), getTournamentDetail: vi.fn(), listDivisionTargets: vi.fn(),
  listTeamsForDivision: vi.fn(), listStagesForDivision: vi.fn(),
  listMatchesForDivision: vi.fn(), listStageEntriesForDivision: vi.fn(),
  readScheduleRevision: vi.fn(), readCurrentAdvancementSnapshot: vi.fn(),
  readWithdrawnAdvancementSnapshot: vi.fn(async () => null),
  applyAdvancementAtomically: vi.fn(), redrawAdvancementAtomically: vi.fn(),
  planAdvancement: vi.fn(), planNextStageDraw: vi.fn(), resolveAdvancement: vi.fn(),
  buildStageStandings: vi.fn(), placementSeedsForStageData: vi.fn(),
  planStagePropagation: vi.fn(), cryptoRng: vi.fn(), revalidatePath: vi.fn(),
  listAdvancementOverrides: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stages/tie-resolutions', () => ({ listTieResolutions: vi.fn(async () => []) }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeamsForDivision: mocks.listTeamsForDivision,
}));
vi.mock('@/lib/stages/repository', () => ({
  listStagesForDivision: mocks.listStagesForDivision,
  listMatchesForDivision: mocks.listMatchesForDivision,
  listStageEntriesForDivision: mocks.listStageEntriesForDivision,
  readScheduleRevision: mocks.readScheduleRevision,
  readCurrentAdvancementSnapshot: mocks.readCurrentAdvancementSnapshot,
  readWithdrawnAdvancementSnapshot: mocks.readWithdrawnAdvancementSnapshot,
  applyAdvancementAtomically: mocks.applyAdvancementAtomically,
  redrawAdvancementAtomically: mocks.redrawAdvancementAtomically,
}));
vi.mock('@/lib/stages/advance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/stages/advance')>()),
  planAdvancement: mocks.planAdvancement,
  planEliminationAdvancement: vi.fn(),
  planNextStageDraw: mocks.planNextStageDraw,
  resolveAdvancement: mocks.resolveAdvancement,
}));
vi.mock('@/lib/stages/advancement-overrides', () => ({
  listAdvancementOverrides: mocks.listAdvancementOverrides,
}));
vi.mock('@/lib/stages/results', () => ({
  buildStageStandings: mocks.buildStageStandings,
  countOutstanding: vi.fn(),
}));
vi.mock('@/lib/stages/propagate', () => ({
  placementSeedsForStageData: mocks.placementSeedsForStageData,
  planStagePropagation: mocks.planStagePropagation,
  propagationBlockMessage: vi.fn(),
  resolveStagePlacements: vi.fn(),
}));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: mocks.cryptoRng }));

import { advanceToNextStage, redrawAdvancement } from '@/app/(app)/t/[id]/standings/actions';

const tournamentId = '10000000-0000-4000-8000-000000000001';
const divisionId = '20000000-0000-4000-8000-000000000001';
const sourceId = '30000000-0000-4000-8000-000000000001';
const targetId = '30000000-0000-4000-8000-000000000002';
const teamIds = [
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
];
const matchId = '50000000-0000-4000-8000-000000000001';
const candidateRows = teamIds.map((teamId, index) => ({ teamId, group: index + 1, rank: 1 }));
const snapshot = {
  version: 1, kind: 'advancement', method: 'draw-v1', pairingRule: 'draw-v1',
  byeRule: null, sourceGroupCount: 2, inputTeamIds: teamIds,
  qualified: candidateRows, fillers: [],
  seeds: candidateRows.map((candidate, index) => ({ ...candidate, seed: index + 1,
    source: 'qualified' })),
  byeTeamIds: [], firstRound: [{ matchKey: 'se:r1:m1',
    teamAId: teamIds[0], teamBId: teamIds[1] }],
};
const previous = { error: null, savedAt: null, advanced: 0 };

function form(stageId: string, reason?: string): FormData {
  const data = new FormData();
  data.set('tournamentId', tournamentId);
  data.set('divisionId', divisionId);
  data.set('stageId', stageId);
  if (reason !== undefined) data.set('reason', reason);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ id: tournamentId });
  mocks.listDivisionTargets.mockResolvedValue([{ id: divisionId }]);
  mocks.listStagesForDivision.mockResolvedValue([
    { id: sourceId, divisionId, stageOrder: 1, name: '預賽', format: 'round_robin',
      config: { format: 'round_robin', groupCount: 2, advanceCount: 2 } },
    { id: targetId, divisionId, stageOrder: 2, name: '決賽', format: 'single_elim',
      config: { format: 'single_elim', pairingRule: 'draw-v1' } },
  ]);
  mocks.listTeamsForDivision.mockResolvedValue(teamIds.map((id, index) =>
    ({ id, name: `隊伍 ${index + 1}` })));
  mocks.listMatchesForDivision.mockResolvedValue([{ id: matchId, stageId: targetId,
    matchKey: 'se:r1:m1', teamAId: null, teamBId: null,
    scoreA: null, scoreB: null, status: 'pending' }]);
  mocks.listStageEntriesForDivision.mockResolvedValue([]);
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.listAdvancementOverrides.mockResolvedValue([]);
  mocks.readCurrentAdvancementSnapshot.mockResolvedValue(null);
  mocks.placementSeedsForStageData.mockReturnValue(new Map());
  mocks.planStagePropagation.mockReturnValue({ voided: [], blocked: [], updates: [] });
  mocks.buildStageStandings.mockReturnValue({ tables: candidateRows.map((candidate) => ({
    group: candidate.group, standings: [{ teamId: candidate.teamId, rank: 1,
      won: 1, pointsDiff: 2, pointsFor: 13 }],
  })) });
  mocks.planAdvancement.mockReturnValue({ qualified: candidateRows, contenders: [],
    openPlaces: 0, outstanding: 0, blockedReason: null, advanceCount: 2 });
  mocks.resolveAdvancement.mockReturnValue({ ok: true, order: teamIds, qualifiers: candidateRows });
  mocks.planNextStageDraw.mockReturnValue({ ok: true, value: {
    entryRows: teamIds.map((teamId, index) => ({ tournament_id: tournamentId,
      division_id: divisionId, stage_id: targetId, team_id: teamId,
      group_no: null, seed_in_stage: index + 1 })),
    fills: [{ matchId, matchKey: 'se:r1:m1', teamAId: teamIds[0], teamBId: teamIds[1] }],
    advancementSnapshot: snapshot,
  } });
  mocks.cryptoRng.mockReturnValue(() => 0.5);
  mocks.applyAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.redrawAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8,
    stageId: targetId, version: 2, snapshot });
});

describe('advancement actions', () => {
  it('passes complete standings, server RNG and saved snapshot to the planner and RPC', async () => {
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(snapshot);
    const result = await advanceToNextStage(previous, form(sourceId));
    expect(result.error).toBeNull();
    expect(mocks.planNextStageDraw).toHaveBeenCalledWith(expect.objectContaining({
      sourceStandings: expect.arrayContaining(candidateRows.map((candidate) =>
        expect.objectContaining(candidate))),
      rng: expect.any(Function), savedAdvancementSnapshot: snapshot,
    }));
    expect(mocks.applyAdvancementAtomically).toHaveBeenCalledWith(
      { tournamentId, divisionId, stageId: targetId }, 'owner', 7,
      expect.any(Array), expect.any(Array), snapshot,
    );
  });

  it('redraws only the receiving stage first round with a trimmed reason', async () => {
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(snapshot);
    const result = await redrawAdvancement(previous, form(targetId, '  名單重抽  '));
    expect(result.error).toBeNull();
    expect(mocks.redrawAdvancementAtomically).toHaveBeenCalledWith(
      { tournamentId, divisionId, stageId: targetId }, 'owner', 7, '名單重抽',
      expect.any(Array), [{ match_id: matchId, team_a_id: teamIds[0],
        team_b_id: teamIds[1] }], snapshot,
    );
    expect(mocks.planNextStageDraw).toHaveBeenCalledWith(expect.not.objectContaining({
      savedAdvancementSnapshot: snapshot,
    }));
  });

  it('rejects started receiving matches before redraw RPC', async () => {
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(snapshot);
    mocks.listMatchesForDivision.mockResolvedValueOnce([{ id: matchId, stageId: targetId,
      matchKey: 'se:r1:m1', teamAId: teamIds[0], teamBId: teamIds[1],
      scoreA: null, scoreB: null, status: 'playing' }]);
    const result = await redrawAdvancement(previous, form(targetId, '名單重抽'));
    expect(result.error).toContain('已有進行中');
    expect(mocks.redrawAdvancementAtomically).not.toHaveBeenCalled();
  });
});
