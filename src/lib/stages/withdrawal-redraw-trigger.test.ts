import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  changeStageStructureAtomically: vi.fn(),
  cryptoRng: vi.fn(),
  deleteStage: vi.fn(),
  getTournamentDetail: vi.fn(),
  insertStage: vi.fn(),
  listCurrentDrawRecords: vi.fn(),
  listCurrentDrawSnapshots: vi.fn(),
  listDivisionTargets: vi.fn(),
  listMatches: vi.fn(),
  listMatchesForDivision: vi.fn(),
  listScoredMatches: vi.fn(),
  listStageEntries: vi.fn(),
  listStageEntriesForDivision: vi.fn(),
  listStages: vi.fn(),
  listStagesForDivision: vi.fn(),
  listTeams: vi.fn(),
  listTeamsForDivision: vi.fn(),
  moveStage: vi.fn(),
  persistDivisionSchedulesAtomically: vi.fn(),
  persistSwissRoundAtomically: vi.fn(),
  persistTournamentScheduleAtomically: vi.fn(),
  previewStageStructureChange: vi.fn(),
  readEventSchedule: vi.fn(),
  readSchedulePolicy: vi.fn(async () => ({ mode: 'sequential' as const, fillIdleCourts: true })),
  readScheduleRevision: vi.fn(),
  readDrawSnapshot: vi.fn(),
  readTournamentIdForStage: vi.fn(),
  redrawStageAtomically: vi.fn(),
  replaceDivisionStagePlanAtomically: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
  updateStage: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: mocks.cryptoRng }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/divisions/repository', () => ({
  readEventSchedule: mocks.readEventSchedule,
  readSchedulePolicy: mocks.readSchedulePolicy,
}));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeams: mocks.listTeams,
  listTeamsForDivision: mocks.listTeamsForDivision,
}));
vi.mock('@/lib/stages/repository', () => ({
  changeStageStructureAtomically: mocks.changeStageStructureAtomically,
  deleteStage: mocks.deleteStage,
  insertStage: mocks.insertStage,
  listCurrentDrawRecords: mocks.listCurrentDrawRecords,
  listCurrentDrawSnapshots: mocks.listCurrentDrawSnapshots,
  listMatches: mocks.listMatches,
  listMatchesForDivision: mocks.listMatchesForDivision,
  listScoredMatches: mocks.listScoredMatches,
  listStageEntries: mocks.listStageEntries,
  listStageEntriesForDivision: mocks.listStageEntriesForDivision,
  listStages: mocks.listStages,
  listStagesForDivision: mocks.listStagesForDivision,
  moveStage: mocks.moveStage,
  persistDivisionSchedulesAtomically: mocks.persistDivisionSchedulesAtomically,
  persistSwissRoundAtomically: mocks.persistSwissRoundAtomically,
  persistTournamentScheduleAtomically: mocks.persistTournamentScheduleAtomically,
  previewStageStructureChange: mocks.previewStageStructureChange,
  readScheduleRevision: mocks.readScheduleRevision,
  readTournamentIdForStage: mocks.readTournamentIdForStage,
  redrawStageAtomically: mocks.redrawStageAtomically,
  readDrawSnapshot: mocks.readDrawSnapshot,
  replaceDivisionStagePlanAtomically: mocks.replaceDivisionStagePlanAtomically,
  STAGE_GRAPH_LOCKED_ERROR: '階段圖已鎖定',
  updateStage: mocks.updateStage,
}));

import type { DrawSnapshot } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import type { StageRecord } from '@/lib/stages/types';
import type { TeamRecord, TournamentDetail } from '@/lib/teams/repository';
import {
  redrawStage,
} from '@/app/(app)/t/[id]/stages/actions';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const TOURNAMENT_ID = '10000000-0000-4000-8000-000000000001';
const DIVISION_ID = '20000000-0000-4000-8000-000000000001';
const STAGE_ID = '30000000-0000-4000-8000-000000000001';
const TEAM_IDS = [
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000003',
  '40000000-0000-4000-8000-000000000004',
];

const DETAIL: TournamentDetail = {
  id: TOURNAMENT_ID,
  name: '抽籤整合測試',
  venue: null,
  publicSlug: 'draw-action-test',
  isPublic: false,
  publishedAt: null,
  createdAt: '2026-09-01T00:00:00.000Z',
  teamCount: TEAM_IDS.length,
  stageCount: 1,
  units: {},
};

function roster(ids: readonly string[] = TEAM_IDS): TeamRecord[] {
  return ids.map((id, index) => ({
    id,
    divisionId: DIVISION_ID,
    name: `隊伍 ${index + 1}`,
    org: `單位 ${index + 1}`,
    seed: index + 1,
    teamNo: index + 1,
    ...EMPTY_TEAM_STAFF,
  }));
}

function stage(): StageRecord {
  return {
    id: STAGE_ID,
    divisionId: DIVISION_ID,
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: { ...defaultStageConfig('round_robin'), groupCount: 1 },
    status: 'active',
  };
}

function redrawForm(reason = '  重新抽籤測試  '): FormData {
  const form = new FormData();
  form.set('tournamentId', TOURNAMENT_ID);
  form.set('divisionId', DIVISION_ID);
  form.set('stageId', STAGE_ID);
  form.set('reason', reason);
  return form;
}

function groupSnapshot(ids: readonly string[] = TEAM_IDS): Extract<DrawSnapshot, { kind: 'groups' }> {
  return {
    version: 1,
    kind: 'groups',
    method: 'random',
    sameUnit: 'separate',
    groupCount: 1,
    inputTeamIds: [...ids].sort(),
    groups: [[...ids]],
  };
}

function configureRedraw(): void {
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.getTournamentDetail.mockResolvedValue(DETAIL);
  mocks.listDivisionTargets.mockResolvedValue([
    { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 1 },
  ]);
  mocks.listStagesForDivision.mockResolvedValue([stage()]);
  mocks.listTeamsForDivision.mockResolvedValue(roster());
  mocks.listCurrentDrawSnapshots.mockResolvedValue({ [STAGE_ID]: groupSnapshot() });
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.cryptoRng.mockReturnValue(() => 0.5);
  mocks.redrawStageAtomically.mockResolvedValue({ ok: true, revision: 8, stageId: STAGE_ID, version: 2, snapshot: groupSnapshot() });
}

const sweepSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/teams/withdrawal-sweep', () => ({sweepAfterWrite:sweepSpy}));

it('S11 redrawStage success triggers once, failure never',async()=>{
 configureRedraw();sweepSpy.mockClear();
 expect(await redrawStage(redrawForm())).toEqual({error:null,savedAt:expect.any(Number)});
 expect(sweepSpy).toHaveBeenCalledExactlyOnceWith(TOURNAMENT_ID);
 sweepSpy.mockClear();mocks.redrawStageAtomically.mockResolvedValueOnce({ok:false,code:'stale_revision'});
 expect((await redrawStage(redrawForm())).error).not.toBeNull();expect(sweepSpy).not.toHaveBeenCalled();
});
