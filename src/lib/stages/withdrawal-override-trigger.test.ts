vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmations', () => ({ listGroupConfirmations: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmation', async (original) => ({ ...await original<typeof import('./group-confirmation')>(), confirmationRequirement: vi.fn(() => null) }));
/**
 * #168 S1 — the Server Actions around 主辦方調整.
 *
 * Data access is mocked (the same way as `advancement-action.test.ts`); the
 * derivation is the real one (`applyAdvancementOverrides`, `replacementCandidates`,
 * the saved-draw rewrite inside `planNextStageDraw`), so what reaches the RPC
 * mocks is what the database would receive.
 */
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), getTournamentDetail: vi.fn(), listDivisionTargets: vi.fn(),
  listTeamsForDivision: vi.fn(), listStagesForDivision: vi.fn(),
  listMatchesForDivision: vi.fn(), listStageEntriesForDivision: vi.fn(),
  readScheduleRevision: vi.fn(), readCurrentAdvancementSnapshot: vi.fn(),
  readWithdrawnAdvancementSnapshot: vi.fn(async () => null),
  applyAdvancementAtomically: vi.fn(), redrawAdvancementAtomically: vi.fn(),
  planAdvancement: vi.fn(), planNextStageDraw: vi.fn(),
  buildStageStandings: vi.fn(), placementSeedsForStageData: vi.fn(),
  planStagePropagation: vi.fn(), cryptoRng: vi.fn(), revalidatePath: vi.fn(),
  listAdvancementOverrides: vi.fn(), overrideAdvancementAtomically: vi.fn(),
  revertAdvancementOverrideAtomically: vi.fn(),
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
  planNextStageDraw: mocks.planNextStageDraw,
}));
vi.mock('@/lib/stages/advancement-overrides', () => ({
  listAdvancementOverrides: mocks.listAdvancementOverrides,
  overrideAdvancementAtomically: mocks.overrideAdvancementAtomically,
  revertAdvancementOverrideAtomically: mocks.revertAdvancementOverrideAtomically,
}));
vi.mock('@/lib/stages/results', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./results')>()),
  buildStageStandings: mocks.buildStageStandings,
  countOutstanding: vi.fn(),
}));
vi.mock('@/lib/stages/propagate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./propagate')>()),
  placementSeedsForStageData: mocks.placementSeedsForStageData,
  planStagePropagation: mocks.planStagePropagation,
  propagationBlockMessage: vi.fn(() => 'blocked'),
}));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: mocks.cryptoRng }));

import { generateSingleElimination } from '@/lib/engine';
import {
  recordAdvancementOverride,
  revertAdvancementOverride,
} from '@/app/(app)/t/[id]/standings/override-actions';

import {
  type AdvancementCandidate,
  type AdvancementOverride,
  type AdvancementPlan,
} from './advance';
import { defaultStageConfig } from './config';
import { placeholderEntrants } from './types';
import type { MatchRecord, StageRecord } from './types';

const realAdvance = await vi.importActual<typeof import('./advance')>('./advance');

const tournamentId = '10000000-0000-4000-8000-000000000001';
const divisionId = '20000000-0000-4000-8000-000000000001';
const sourceId = '30000000-0000-4000-8000-000000000001';
const targetId = '30000000-0000-4000-8000-000000000002';

/** `team(2, 3)`: group 2, finishing rank 3. */
const team = (group: number, rank: number) =>
  `4000000${group}-0000-4000-8000-00000000000${rank}`;
const g1r2 = team(1, 2);
const g1r3 = team(1, 3);

function seededDraw(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const standings: AdvancementCandidate[] = [1, 2].flatMap((group) => [1, 2, 3].map((rank) => ({
  teamId: team(group, rank),
  group,
  rank,
  ranking: { won: 4 - rank, pointsDiff: 30 - rank * 10 - group, pointsFor: 60 - rank * 5, played: 3, pointsAgainst: 20 },
})));
const byRank = (ranks: number[]) => standings.filter((candidate) => ranks.includes(candidate.rank));
const names = new Map(standings.map((candidate) => [candidate.teamId, `隊 ${candidate.group}-${candidate.rank}`]));

const sourceStage: StageRecord = {
  id: sourceId, divisionId, stageOrder: 1, name: '預賽', format: 'round_robin', status: 'draft',
  config: { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 4 },
};
const targetStage: StageRecord = {
  id: targetId, divisionId, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft',
  config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' },
};

function finals(status: MatchRecord['status'] = 'pending'): MatchRecord[] {
  return generateSingleElimination(placeholderEntrants(4), targetStage.config).matches.map((match, index) => ({
    id: `5000000${index + 1}-0000-4000-8000-000000000001`,
    stageId: targetId, matchKey: match.key, roundNo: match.round, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: index + 1, courtNo: 1,
    scheduledAt: '2026-08-01T14:00:00+08:00', exactTime: true, conditional: false,
    status: index === 0 ? status : 'pending',
  }));
}

function plan(overrides: Partial<AdvancementPlan> = {}): AdvancementPlan {
  return { advanceCount: 4, qualified: byRank([1, 2]), contenders: [], openPlaces: 0,
    outstanding: 0, blockedReason: null, ...overrides };
}

function record(
  teamId: string, replacementTeamId: string, createdAt = '2026-10-21T10:00:00.000Z',
): AdvancementOverride {
  return { stageId: sourceId, teamId, kind: 'disqualified', replacementTeamId, createdAt };
}

/** The draw the first send of the natural list would have saved. */
function savedDraw(qualifiers: readonly AdvancementCandidate[] = byRank([1, 2])) {
  const result = realAdvance.planNextStageDraw({
    tournamentId, stage: targetStage, matches: finals(),
    order: qualifiers.map((candidate) => candidate.teamId), qualifiers, sourceGroupCount: 2,
    sourceStandings: standings, rng: seededDraw(31), teamNames: names,
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const previous = { error: null, savedAt: null, advanced: 0 };

function form(fields: Record<string, string | string[]> = {}, stage = sourceId): FormData {
  const data = new FormData();
  data.set('tournamentId', tournamentId);
  data.set('divisionId', divisionId);
  data.set('stageId', stage);
  for (const [name, value] of Object.entries(fields)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(name, entry);
  }
  return data;
}

const recordForm = (fields: Record<string, string | string[]>) => form({
  kind: 'disqualified', reason: '  未出賽  ', ...fields,
});

function entriesOf(teamIds: readonly string[]) {
  return teamIds.map((teamId, index) => ({
    stageId: targetId, teamId, seedInStage: index + 1, groupNo: null,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ id: tournamentId });
  mocks.listDivisionTargets.mockResolvedValue([{ id: divisionId }]);
  mocks.listStagesForDivision.mockResolvedValue([sourceStage, targetStage]);
  mocks.listTeamsForDivision.mockResolvedValue(standings.map((candidate) =>
    ({ id: candidate.teamId, name: names.get(candidate.teamId) })));
  mocks.listMatchesForDivision.mockResolvedValue(finals());
  mocks.listStageEntriesForDivision.mockResolvedValue([]);
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.listAdvancementOverrides.mockResolvedValue([]);
  mocks.readCurrentAdvancementSnapshot.mockResolvedValue(null);
  mocks.placementSeedsForStageData.mockReturnValue(new Map());
  mocks.planStagePropagation.mockReturnValue({ voided: [], blocked: [], updates: [] });
  mocks.buildStageStandings.mockReturnValue({ tables: [1, 2].map((group) => ({
    group,
    standings: standings.filter((candidate) => candidate.group === group).map((candidate) => ({
      teamId: candidate.teamId, rank: candidate.rank, ...candidate.ranking,
    })),
  })) });
  mocks.planAdvancement.mockReturnValue(plan());
  mocks.planNextStageDraw.mockImplementation(realAdvance.planNextStageDraw);
  mocks.cryptoRng.mockImplementation(() => seededDraw(31));
  mocks.applyAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.overrideAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.revertAdvancementOverrideAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.redrawAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
});

const sweepSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/teams/withdrawal-sweep', () => ({sweepAfterWrite:sweepSpy}));

it.each([recordAdvancementOverride,revertAdvancementOverride])('S11 override success triggers once, failure never',async(action)=>{
 sweepSpy.mockClear();
 const revert=action===revertAdvancementOverride;
 const qualifiers=byRank([1,2]).map(candidate=>revert&&candidate.teamId===g1r2?{...candidate,teamId:g1r3}:candidate);
 const saved=savedDraw(qualifiers);
 mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);
 mocks.listStageEntriesForDivision.mockResolvedValue(entriesOf(saved.entryRows.map(row=>row.team_id)));
 if(revert)mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2,g1r3)]);
 const input=revert?form({teamId:g1r2,reason:'誤判'}):recordForm({teamId:g1r2,replacementTeamId:g1r3});
 expect(await action(previous,input)).toEqual({error:null,savedAt:expect.any(Number),advanced:4});
 expect(sweepSpy).toHaveBeenCalledExactlyOnceWith(tournamentId);
 sweepSpy.mockClear();mocks.getTournamentDetail.mockResolvedValue(null);
 expect((await action(previous,input)).error).not.toBeNull();expect(sweepSpy).not.toHaveBeenCalled();
});
