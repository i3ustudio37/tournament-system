import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as oneDivisionActions from '@/app/(app)/t/[id]/generate-one-actions';
import type { GenerateDivisionsState } from '@/app/(app)/t/[id]/generate-one-actions';
import { generateDivisionSchedules } from '@/app/(app)/t/[id]/stages/actions';
import { fixtureDivisionWith, fixtureSchedule } from '@/lib/divisions/fixtures';
import { LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';

import * as batch from './division-batch';
import { cryptoRng } from './draw.server';
import { eventTimestamp } from './mapping';
import * as stagesRepository from './repository';
import type { ScoredMatchRecord } from './results';
import { stageOf, teamsOf } from './trial-fixtures';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getTournamentDetail: vi.fn(),
  listTeams: vi.fn(),
  readEventSchedule: vi.fn(),
  readSchedulePolicy: vi.fn(),
  readScheduleRevision: vi.fn(),
  listStages: vi.fn(),
  listCurrentDrawSnapshots: vi.fn(),
  listScoredMatches: vi.fn(),
  revalidatePath: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listTeams: mocks.listTeams,
}));
vi.mock('@/lib/divisions/repository', () => ({
  readEventSchedule: mocks.readEventSchedule,
  readSchedulePolicy: mocks.readSchedulePolicy,
}));
vi.mock('./repository', async (importOriginal) => ({
  ...await importOriginal<typeof stagesRepository>(),
  listStages: mocks.listStages,
  listCurrentDrawSnapshots: mocks.listCurrentDrawSnapshots,
  listScoredMatches: mocks.listScoredMatches,
  readScheduleRevision: mocks.readScheduleRevision,
}));

const { generateOneDivisionSchedule } = oneDivisionActions;
const tournamentId = 'c0d50402-0000-4000-8000-000000000001';
const divisionId = 'c0d50403-0000-4000-8000-000000000011';
const otherDivisionId = 'c0d50403-0000-4000-8000-000000000012';
const foreignDivisionId = 'c0d50403-0000-4000-8000-000000000013';
const stageId = 'c0d50404-0000-4000-8000-000000000011';
const otherStageId = 'c0d50404-0000-4000-8000-000000000012';
const userId = 'c0d50401-0000-4000-8000-000000000001';
const revision = 7;
const notFound = '找不到這場賽事，或賽事已刪除。';
const genericError = '儲存失敗，請稍後再試一次。';
const driftError = '賽程資源剛被其他分頁更新，請重新整理後再產生。';

const initial: GenerateDivisionsState = {
  error: null,
  savedAt: null,
  warnings: [],
  matchCount: 0,
  generatedDivisionIds: [],
  renumbered: false,
  unplaced: [],
};

function scheduleOf(endMinute = 18 * 60) {
  const schedule = fixtureSchedule({ courtCount: 1, dayEndMinute: endMinute });
  return {
    ...schedule,
    divisions: [
      { ...schedule.divisions[0], id: divisionId, name: '公開組' },
      fixtureDivisionWith(schedule.days, { id: otherDivisionId, name: '樂活組', divisionOrder: 2, courtNos: [1] }),
    ],
  };
}

const schedule = scheduleOf();
const stageConfig = {
  pointsToWin: 13, groupCount: 1, advanceCount: null,
  time: { mode: 'timed', minutes: 40, bufferMinutes: 10 },
} as const;
const stages = [
  stageOf(stageId, 1, '循環賽', 'round_robin', stageConfig, divisionId),
  stageOf(otherStageId, 1, '循環賽', 'round_robin', stageConfig, otherDivisionId),
];
const teams = schedule.divisions.flatMap((division) =>
  teamsOf(2, division.divisionOrder).map((team) => ({ ...team, divisionId: division.id })));
const otherMatch: ScoredMatchRecord = {
  id: 'c0d50405-0000-4000-8000-000000000012',
  stageId: otherStageId,
  matchKey: 'rr:g1:r1:m1',
  roundNo: 1,
  groupNo: 1,
  teamAId: teams[2].id,
  teamBId: teams[3].id,
  scoreA: null,
  scoreB: null,
  endScores: null,
  matchNo: 8,
  courtNo: 1,
  scheduledAt: eventTimestamp(schedule.days[0].date, 10 * 60),
  exactTime: false,
  conditional: false,
  status: 'pending',
};

function formFor(id = divisionId) {
  const form = new FormData();
  form.set('tournamentId', tournamentId);
  form.set('divisionId', id);
  form.set('mode', 'ready');
  return form;
}

function acceptWrite() {
  mocks.rpc.mockResolvedValue({
    data: { ok: true, revision: revision + 1, match_count: 1, entry_count: 2, draws: [] },
    error: null,
  });
}

const scheduleReads = [mocks.listStages, mocks.listTeams, mocks.readEventSchedule,
  mocks.listCurrentDrawSnapshots, mocks.listScoredMatches, mocks.readSchedulePolicy];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: userId });
  mocks.getTournamentDetail.mockResolvedValue({ id: tournamentId });
  mocks.listTeams.mockResolvedValue(teams);
  mocks.readEventSchedule.mockResolvedValue(schedule);
  mocks.readSchedulePolicy.mockResolvedValue(LEGACY_COURT_SHARING);
  mocks.readScheduleRevision.mockResolvedValue(revision);
  mocks.listStages.mockResolvedValue(stages);
  mocks.listCurrentDrawSnapshots.mockResolvedValue({});
  mocks.listScoredMatches.mockResolvedValue([]);
});

afterEach(() => vi.restoreAllMocks());

describe('generateOneDivisionSchedule', () => {
  it('exports one async action', () => {
    expect(Object.keys(oneDivisionActions)).toEqual(['generateOneDivisionSchedule']);
    expect(generateOneDivisionSchedule.constructor.name).toBe('AsyncFunction');
  });

  it('propagates the login redirect before any tournament or schedule read', async () => {
    const redirect = new Error('NEXT_REDIRECT');
    mocks.requireUser.mockRejectedValue(redirect);
    const persist = vi.spyOn(stagesRepository, 'persistDivisionSchedulesAtomically');

    await expect(generateOneDivisionSchedule(initial, formFor())).rejects.toBe(redirect);
    expect(mocks.getTournamentDetail).not.toHaveBeenCalled();
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    for (const read of scheduleReads) expect(read).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns the batch action’s not-found message for a non-owner', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);
    const persist = vi.spyOn(stagesRepository, 'persistDivisionSchedulesAtomically');

    expect(await generateOneDivisionSchedule(initial, formFor())).toEqual({ ...initial, error: notFound });
    expect((await generateDivisionSchedules(initial, formFor())).error).toBe(notFound);
    expect(mocks.getTournamentDetail.mock.calls).toEqual([[tournamentId, userId], [tournamentId, userId]]);
    expect(mocks.readScheduleRevision).not.toHaveBeenCalled();
    for (const read of scheduleReads) expect(read).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['bad-id', '', foreignDivisionId])('refuses unavailable division %j with the same not-found message', async (id) => {
    const persist = vi.spyOn(stagesRepository, 'persistDivisionSchedulesAtomically');

    expect(await generateOneDivisionSchedule(initial, formFor(id))).toEqual({ ...initial, error: notFound });
    expect(mocks.readEventSchedule.mock.calls).toEqual(id === foreignDivisionId ? [[tournamentId]] : []);
    expect(persist).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('reports the readiness failure only for the owned division', async () => {
    mocks.listTeams.mockResolvedValue(teams.filter((team) => team.divisionId === otherDivisionId));

    expect(await generateOneDivisionSchedule(initial, formFor())).toEqual({
      ...initial, error: '目前沒有可以產生賽程的組別，請先補齊檢查清單。',
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('refuses to regenerate an owned division whose checks no longer pass', async () => {
    mocks.listScoredMatches.mockResolvedValue([otherMatch]);
    mocks.listTeams.mockResolvedValue(teams.filter((team) => team.divisionId === divisionId));

    expect(await generateOneDivisionSchedule(initial, formFor(otherDivisionId))).toEqual({
      ...initial, error: '「樂活組」的檢查沒有通過，請先補齊或修改設定後再重新產生。',
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('normalizes the UUID and writes the server plan and revision despite extra fields and previous state', async () => {
    acceptWrite();
    mocks.listScoredMatches.mockResolvedValue([otherMatch]);
    let policyRead = false;
    mocks.readSchedulePolicy.mockImplementation(async () => {
      await Promise.resolve();
      policyRead = true;
      return LEGACY_COURT_SHARING;
    });
    mocks.readScheduleRevision.mockResolvedValueOnce(revision).mockImplementationOnce(async () => {
      expect(policyRead).toBe(true);
      return revision;
    });
    const plan = vi.spyOn(batch, 'planDivisionBatch');
    const persist = vi.spyOn(stagesRepository, 'persistDivisionSchedulesAtomically');
    const form = formFor(divisionId.toUpperCase());
    form.set('tournamentId', tournamentId.toUpperCase());
    form.set('mode', 'all');
    form.set('schedules', JSON.stringify([otherDivisionId]));
    form.set('revision', '999');
    form.set('expectedRevision', '1000');
    const previous = { ...initial, generatedDivisionIds: [otherDivisionId], warnings: ['untrusted'], matchCount: 999 };

    const result = await generateOneDivisionSchedule(previous, form);

    expect(mocks.getTournamentDetail).toHaveBeenCalledExactlyOnceWith(tournamentId.toUpperCase(), userId);
    expect(mocks.readScheduleRevision.mock.calls).toEqual([[tournamentId], [tournamentId]]);
    const [beforeRead, afterRead] = mocks.readScheduleRevision.mock.invocationCallOrder;
    for (const read of scheduleReads) {
      expect(read).toHaveBeenCalledExactlyOnceWith(tournamentId);
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(beforeRead);
      expect(read.mock.invocationCallOrder[0]).toBeLessThan(afterRead);
    }
    expect(plan).toHaveBeenCalledExactlyOnceWith({
      mode: 'ready', onlyDivisionId: divisionId, tournamentId,
      schedule: { ...schedule, courtSharing: LEGACY_COURT_SHARING },
      teams, stages, matches: [otherMatch], drawSnapshots: {}, rng: cryptoRng,
    });
    const serverPlan = plan.mock.results[0].value;
    if (!serverPlan.ok) throw new Error(serverPlan.error);
    expect(persist).toHaveBeenCalledExactlyOnceWith(
      tournamentId, revision, [divisionId], serverPlan.generated, serverPlan.renumber,
    );
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('persist_division_schedules_v1', {
      p_tournament_id: tournamentId,
      p_expected_revision: revision,
      p_payload: {
        version: 1,
        division_ids: [divisionId],
        stages: [expect.objectContaining({ stage_id: stageId })],
        renumber: [{ match_id: otherMatch.id, match_no: 2 }],
      },
    });
    expect(result).toEqual({
      ...initial, savedAt: expect.any(Number), warnings: serverPlan.warnings,
      matchCount: 1, generatedDivisionIds: [divisionId], renumbered: true,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledAfter(mocks.rpc);
    expect(mocks.revalidatePath.mock.calls.flat()).toEqual([
      ...[divisionId, otherDivisionId].flatMap((id) => ['stages', 'bracket', 'standings']
        .map((section) => `/t/${tournamentId}/d/${id}/${section}`)),
      `/t/${tournamentId}/stages`, `/t/${tournamentId}`, '/', `/t/${tournamentId}/schedule`,
      `/t/${tournamentId}/bracket`, `/t/${tournamentId}/standings`, `/t/${tournamentId}/summary`,
    ]);
  });

  it('lets the existing RPC decide whether a generated division with a scored match can be replaced', async () => {
    acceptWrite();
    const scored = {
      ...otherMatch, stageId, teamAId: teams[0].id, teamBId: teams[1].id,
      status: 'done', scoreA: 13, scoreB: 8,
    } satisfies ScoredMatchRecord;
    mocks.listScoredMatches.mockResolvedValue([scored]);

    expect(await generateOneDivisionSchedule(initial, formFor())).toMatchObject({
      error: null, generatedDivisionIds: [divisionId],
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('persist_division_schedules_v1', expect.objectContaining({
      p_payload: expect.objectContaining({ division_ids: [divisionId], renumber: [] }),
    }));
  });

  it('returns the respective generic messages for an owner-lookup error', async () => {
    mocks.getTournamentDetail.mockRejectedValue(new Error('private database detail'));

    expect(await generateOneDivisionSchedule(initial, formFor())).toEqual({ ...initial, error: genericError });
    expect((await generateDivisionSchedules(initial, formFor())).error).toBe('無法儲存，請稍後再試。');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('returns the batch action’s drift message and never writes on a revision change', async () => {
    const persist = vi.spyOn(stagesRepository, 'persistDivisionSchedulesAtomically');
    mocks.readScheduleRevision
      .mockResolvedValueOnce(revision).mockResolvedValueOnce(revision + 1)
      .mockResolvedValueOnce(revision).mockResolvedValueOnce(revision + 1);

    expect(await generateOneDivisionSchedule(initial, formFor())).toEqual({ ...initial, error: driftError });
    expect((await generateDivisionSchedules(initial, formFor())).error).toBe(driftError);
    expect(persist).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns all five unplaced fields for the target without persisting', async () => {
    mocks.readEventSchedule.mockResolvedValue(scheduleOf(9 * 60 + 20));
    const plan = vi.spyOn(batch, 'planDivisionBatch');
    const persist = vi.spyOn(stagesRepository, 'persistDivisionSchedulesAtomically');

    const result = await generateOneDivisionSchedule(initial, formFor());
    const serverPlan = plan.mock.results[0].value;
    if (serverPlan.ok || serverPlan.diagnostics === undefined) throw new Error('Expected an unplaced match');
    const [diagnostic] = serverPlan.diagnostics.unplaced;
    expect(result).toEqual({
      ...initial,
      error: serverPlan.error,
      unplaced: [{
        divisionId, divisionName: '公開組', unplaced: 1,
        reasons: diagnostic.reasons, rounds: diagnostic.rounds,
      }],
    });
    expect(diagnostic.rounds).toEqual([{
      stageId, stageName: '循環賽', stageOrder: 1, round: 1, unplaced: 1, roundSize: 1,
    }]);
    expect(persist).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ['not_owner', genericError],
    ['invalid_transaction_state', genericError],
    ['stale_revision', '賽程剛剛被其他分頁更新，請重新整理後再產生一次。'],
    ['tournament_published', '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。'],
    ['invalid_payload', genericError],
    ['version_exhausted', '抽籤版本已達上限，無法產生賽程。'],
    ['playing_matches', '目前有比賽正在進行，不能重新產生賽程。'],
    ['scored_match_removed', '已有比分的對戰不在新賽程中，因此沒有寫入任何變更。'],
    ['scored_match_teams_changed', '新賽程會改變已有比分的對戰隊伍，因此沒有寫入任何變更。'],
    ['court_overlap', '新賽程和其他組別已排好的場次在同一面場地上時間重疊，因此沒有寫入任何變更。請重新整理後再產生一次。'],
  ])('uses the real persistence adapter to map RPC refusal %s', async (code, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.rpc.mockResolvedValue({ data: { ok: false, code }, error: null });

    expect(await generateOneDivisionSchedule(initial, formFor())).toEqual({ ...initial, error });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('persist_division_schedules_v1', expect.objectContaining({
      p_expected_revision: revision,
      p_payload: expect.objectContaining({ division_ids: [divisionId] }),
    }));
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
