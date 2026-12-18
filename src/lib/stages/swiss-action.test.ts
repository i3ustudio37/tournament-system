import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  deleteStage: vi.fn(),
  getTournamentDetail: vi.fn(),
  insertStage: vi.fn(),
  listDivisionTargets: vi.fn(),
  listScoredMatches: vi.fn(),
  listMatchesForDivision: vi.fn(),
  listStageEntriesForDivision: vi.fn(),
  listStages: vi.fn(),
  listStagesForDivision: vi.fn(),
  listTeams: vi.fn(),
  listTeamsForDivision: vi.fn(),
  listTeamWithdrawals: vi.fn(async (): Promise<{ teamId: string; withdrawnAt: string }[]> => []),
  moveStage: vi.fn(),
  persistSwissRoundAtomically: vi.fn(),
  persistTournamentScheduleAtomically: vi.fn(),
  readEventSchedule: vi.fn(),
  readSchedulePolicy: vi.fn(async () => ({ mode: 'sequential' as const, fillIdleCourts: true })),
  readScheduleRevision: vi.fn(),
  revalidatePath: vi.fn(),
  requireUser: vi.fn(),
  updateStage: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/teams/withdrawal', () => ({ listTeamWithdrawals: mocks.listTeamWithdrawals }));
vi.mock('@/lib/teams/withdrawal-sweep', () => ({ sweepAfterWrite: vi.fn() }));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: vi.fn() }));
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
  deleteStage: mocks.deleteStage,
  insertStage: mocks.insertStage,
  listScoredMatches: mocks.listScoredMatches,
  listMatchesForDivision: mocks.listMatchesForDivision,
  listStageEntriesForDivision: mocks.listStageEntriesForDivision,
  listStages: mocks.listStages,
  listStagesForDivision: mocks.listStagesForDivision,
  moveStage: mocks.moveStage,
  persistSwissRoundAtomically: mocks.persistSwissRoundAtomically,
  persistTournamentScheduleAtomically: mocks.persistTournamentScheduleAtomically,
  readScheduleRevision: mocks.readScheduleRevision,
  updateStage: mocks.updateStage,
}));

import { drawSwissRound } from '@/app/(app)/t/[id]/stages/actions';
import {
  FIXTURE_EVENT_DATE,
  fixtureDivisionWith,
  fixtureSchedule,
} from '@/lib/divisions/fixtures';
import type { EventSchedule } from '@/lib/divisions/types';
import type { TablesInsert } from '@/lib/supabase/database.types';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type {
  DivisionRosterTarget,
  TeamRecord,
  TournamentDetail,
} from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIVISION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_DIVISION_ID = '33333333-3333-4333-8333-333333333333';
const STAGE_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_STAGE_ID = '55555555-5555-4555-8555-555555555555';

function at(clock: string): string {
  return `${FIXTURE_EVENT_DATE}T${clock}:00+08:00`;
}

function eventSchedule(): EventSchedule {
  const base = fixtureSchedule({
    courtCount: 4,
    dayStartMinute: 9 * 60,
    dayEndMinute: 18 * 60,
  });

  return {
    ...base,
    divisions: [
      { ...base.divisions[0], id: DIVISION_ID, name: '公開組' },
      fixtureDivisionWith(base.days, {
        id: OTHER_DIVISION_ID,
        name: '另一組',
        divisionOrder: 2,
        courtNos: [1, 2, 3, 4],
      }),
    ],
  };
}

function targetStage(): StageRecord {
  return {
    id: STAGE_ID,
    divisionId: DIVISION_ID,
    stageOrder: 1,
    name: '公開組瑞士制',
    format: 'swiss',
    config: {
      format: 'swiss',
      pointsToWin: 13,
      roundCount: 2,
      advanceCount: null,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 5 },
    },
    status: 'active',
  };
}

function siblingStage(): StageRecord {
  return {
    id: OTHER_STAGE_ID,
    divisionId: OTHER_DIVISION_ID,
    stageOrder: 1,
    name: '另一組循環賽',
    format: 'round_robin',
    config: {
      format: 'round_robin',
      pointsToWin: 13,
      groupCount: 1,
      advanceCount: null,
      time: { mode: 'timed', minutes: 80, bufferMinutes: 20 },
    },
    status: 'active',
  };
}

function targetTeams(): TeamRecord[] {
  return Array.from({ length: 8 }, (_unused, index) => ({
    id: `target-team-${index + 1}`,
    divisionId: DIVISION_ID,
    name: `公開組 ${index + 1}`,
    org: null,
    seed: index + 1,
    teamNo: index + 1,
    ...EMPTY_TEAM_STAFF,
  }));
}

function completedTargetRoundOne(teams: readonly TeamRecord[]): MatchRecord[] {
  return Array.from({ length: 4 }, (_unused, index) => ({
    id: `target-r1-${index + 1}`,
    stageId: STAGE_ID,
    matchKey: `swiss:r1:m${index + 1}`,
    roundNo: 1,
    groupNo: null,
    teamAId: teams[index].id,
    teamBId: teams[index + 4].id,
    scoreA: 13,
    scoreB: 7,
    matchNo: index + 1,
    courtNo: index + 1,
    scheduledAt: at('09:00'),
    exactTime: true,
    conditional: false,
    status: 'done',
  }));
}

function siblingOccupancy(): MatchRecord[] {
  return Array.from({ length: 4 }, (_unused, index) => ({
    id: `sibling-${index + 1}`,
    stageId: OTHER_STAGE_ID,
    matchKey: `rr:g1:r1:m${index + 1}`,
    roundNo: 1,
    groupNo: 1,
    teamAId: `sibling-a-${index + 1}`,
    teamBId: `sibling-b-${index + 1}`,
    scoreA: 13,
    scoreB: 7,
    matchNo: index + 5,
    courtNo: index + 1,
    scheduledAt: at('09:50'),
    exactTime: true,
    conditional: false,
    status: 'done',
  }));
}

describe('drawSwissRound', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setup() {
    const teams = targetTeams();
    const stage = targetStage();
    const otherStage = siblingStage();
    const targetMatches = completedTargetRoundOne(teams);
    const allMatches = [...targetMatches, ...siblingOccupancy()];
    const schedule = eventSchedule();
    const divisions: DivisionRosterTarget[] = [
      { id: DIVISION_ID, name: '公開組', divisionOrder: 1, stageCount: 1 },
      { id: OTHER_DIVISION_ID, name: '另一組', divisionOrder: 2, stageCount: 1 },
    ];
    const detail: TournamentDetail = {
      id: TOURNAMENT_ID,
      name: '跨組別共用場地測試',
      venue: null,
      publicSlug: 'cross-division-test',
      isPublic: false,
      publishedAt: null,
      createdAt: '2026-08-01T00:00:00.000Z',
      teamCount: 16,
      stageCount: 2,
      units: {},
    };

    mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
    mocks.getTournamentDetail.mockResolvedValue(detail);
    mocks.listDivisionTargets.mockResolvedValue(divisions);
    mocks.listStagesForDivision.mockResolvedValue([stage]);
    mocks.listStages.mockResolvedValue([stage, otherStage]);
    mocks.listTeamsForDivision.mockResolvedValue(teams);
    mocks.listMatchesForDivision.mockResolvedValue(targetMatches);
    mocks.listScoredMatches.mockResolvedValue(allMatches.map((match) => ({
      ...match,
      endScores: null,
    })));
    mocks.listStageEntriesForDivision.mockResolvedValue(
      teams.map((team, index) => ({
        stageId: STAGE_ID,
        teamId: team.id,
        groupNo: null,
        seedInStage: index + 1,
      })),
    );
    mocks.readEventSchedule.mockResolvedValue(schedule);
    mocks.readScheduleRevision.mockResolvedValue(8);
    mocks.persistSwissRoundAtomically.mockResolvedValue({
      ok: true,
      revision: 9,
      inserted: 4,
    });

    const formData = new FormData();
    formData.set('tournamentId', TOURNAMENT_ID);
    formData.set('divisionId', DIVISION_ID);
    formData.set('stageId', STAGE_ID);
    return formData;
  }

  it('fails the draw when the withdrawal list cannot be read', async () => {
    const formData = setup();
    mocks.listTeamWithdrawals.mockRejectedValueOnce(new Error('offline'));

    await expect(drawSwissRound({ error: null, savedAt: null }, formData)).resolves.toEqual({
      error: '無法讀取退賽名單，請重新整理後再抽下一輪。', savedAt: null,
    });
    expect(mocks.persistSwissRoundAtomically).not.toHaveBeenCalled();
  });

  it('keeps a new round off courts occupied by another division', async () => {
    const formData = setup();

    await expect(
      drawSwissRound({ error: null, savedAt: null }, formData),
    ).resolves.toEqual({ error: null, savedAt: expect.any(Number) });

    const persistCall = mocks.persistSwissRoundAtomically.mock.calls[0];
    const writtenRows = persistCall?.[4] as
      | TablesInsert<'matches'>[]
      | undefined;

    expect(persistCall?.slice(0, 4)).toEqual([
      TOURNAMENT_ID,
      DIVISION_ID,
      STAGE_ID,
      8,
    ]);
    expect(mocks.readScheduleRevision.mock.invocationCallOrder[0]).toBeLessThan(
      Math.min(
        mocks.listStages.mock.invocationCallOrder[0],
        mocks.listTeamsForDivision.mock.invocationCallOrder[0],
        mocks.listScoredMatches.mock.invocationCallOrder[0],
        mocks.listStageEntriesForDivision.mock.invocationCallOrder[0],
        mocks.readEventSchedule.mock.invocationCallOrder[0],
        mocks.readSchedulePolicy.mock.invocationCallOrder[0],
        mocks.listTeamWithdrawals.mock.invocationCallOrder[0],
      ),
    );
    expect(writtenRows).toHaveLength(4);
    expect(writtenRows?.map((row) => row.scheduled_at)).toEqual([
      at('11:30'),
      at('11:30'),
      at('11:30'),
      at('11:30'),
    ]);
  });
});
