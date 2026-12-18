import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as generate from '@/app/(app)/t/[id]/generate-v2-actions';
import * as edit from '@/app/(app)/t/[id]/schedule-edit-actions';
import { fixtureDivisionWith, fixtureSchedule } from '@/lib/divisions/fixtures';
import { LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';
import { TOURNAMENT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';

import { cryptoRng } from './draw.server';
import { generateTournamentSchedule } from './generate';
import * as placement from './locked-placement';
import type { ScheduleEditMatch } from './locked-placement';
import { eventTimestamp } from './mapping';
import { stageOf, teamsOf } from './trial-fixtures';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), detail: vi.fn(), teams: vi.fn(), schedule: vi.fn(),
  policy: vi.fn(), revision: vi.fn(), stages: vi.fn(), draws: vi.fn(),
  matches: vi.fn(), locks: vi.fn(), calls: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/calls/repository', () => ({ listMatchCalls: mocks.calls }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({ eq: () => ({ order: () => ({ range: () => ({ overrideTypes: mocks.locks }) }) }) }),
    }),
  }),
}));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: mocks.detail, listTeams: mocks.teams }));
vi.mock('@/lib/divisions/repository', () => ({ readEventSchedule: mocks.schedule, readSchedulePolicy: mocks.policy }));
vi.mock('./repository', async (load) => ({
  ...await load<typeof import('./repository')>(),
  listStages: mocks.stages, listCurrentDrawSnapshots: mocks.draws, listScoredMatches: mocks.matches,
  readScheduleRevision: mocks.revision,
}));

const tournamentId = 'c0d50402-0000-4000-8000-000000000001';
const divisionId = 'c0d50403-0000-4000-8000-000000000011';
const otherDivisionId = 'c0d50403-0000-4000-8000-000000000012';
const foreign = 'c0d50403-0000-4000-8000-000000000013';
const stageId = 'c0d50404-0000-4000-8000-000000000011';
const otherStageId = 'c0d50404-0000-4000-8000-000000000012';
const owner = 'c0d50401-0000-4000-8000-000000000001';
const dayId = 'c0d50406-0000-4000-8000-000000000003';
const matchId = 'c0d50405-0000-4000-8000-000000000011';
const otherMatchId = 'c0d50405-0000-4000-8000-000000000012';
const revision = 7;
const notFound = '找不到這場賽事，或賽事已刪除。';
const generic = '儲存失敗，請稍後再試一次。';
const drift = '賽程資源剛被其他分頁更新，請重新整理後再產生。';
const editDrift = '無法編輯賽程，資料已更新，請重新整理後再試一次。';
const lockedMove = '無法移動已鎖定的場次。';
const lockedSwap = '無法對調已鎖定的場次。';

const initial: generate.GenerateDivisionsV2State = {
  error: null, savedAt: null, warnings: [], matchCount: 0, generatedDivisionIds: [],
  renumbered: false, unplaced: [], blockedLockedMatches: [],
};
const editInitial: edit.ScheduleEditState = { error: null, savedAt: null, conflicts: [] };

const base = fixtureSchedule({ courtCount: 2, dayEndMinute: 1080 });
const days = [{ ...base.days[0], id: dayId }];
const schedule = {
  ...base, days, divisions: [
    fixtureDivisionWith(days, { id: divisionId, name: '公開組', divisionOrder: 1, courtNos: [1, 2] }),
    fixtureDivisionWith(days, { id: otherDivisionId, name: '樂活組', divisionOrder: 2, courtNos: [1, 2] }),
  ],
};
const config = {
  pointsToWin: 13, groupCount: 1, advanceCount: null, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
} as const;
const stages = [
  stageOf(stageId, 1, '循環賽', 'round_robin', config, divisionId),
  stageOf(otherStageId, 1, '循環賽', 'round_robin', config, otherDivisionId),
];
const teamList = schedule.divisions.flatMap(({ id, divisionOrder }) =>
  teamsOf(2, divisionOrder).map((team) => ({ ...team, divisionId: id })));
const first: ScheduleEditMatch = {
  id: matchId, stageId, matchKey: 'rr:g1:r1:m1', roundNo: 1, groupNo: 1,
  teamAId: teamList[0].id, teamBId: teamList[1].id, scoreA: null, scoreB: null,
  endScores: null, actualStartedAt: null, matchNo: 1, courtNo: 1,
  scheduledAt: eventTimestamp(days[0].date, 540), exactTime: true, conditional: false,
  status: 'pending', scheduleLocked: false,
};
const other: ScheduleEditMatch = {
  ...first, id: otherMatchId, stageId: otherStageId, teamAId: teamList[2].id, teamBId: teamList[3].id,
  matchNo: 8, scheduledAt: eventTimestamp(days[0].date, 600),
};

function rows(matches: readonly ScheduleEditMatch[]) {
  mocks.matches.mockResolvedValue(matches);
  mocks.locks.mockResolvedValue({
    error: null, data: matches.map(({ id, scheduleLocked }) => ({ id, schedule_locked: scheduleLocked })),
  });
}

function form(entries: Record<string, string | Blob> = {}, id = tournamentId) {
  const form = new FormData();
  form.set('tournamentId', id);
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

function move(fields: Partial<Record<'matchId' | 'dayId' | 'courtNo' | 'startTime' | 'expectedRevision' | 'exactTime' | 'revision', string | Blob>> = {}) {
  return form({ matchId, dayId, courtNo: '2', startTime: '09:30', expectedRevision: '7', ...fields });
}

function swap(fields: Record<string, string | Blob> = {}) {
  return form({ matchA: matchId, matchB: otherMatchId, expectedRevision: '7', ...fields });
}

function acceptGeneration() {
  mocks.rpc.mockResolvedValue({
    data: { ok: true, revision: 8, match_count: 1, entry_count: 2, draws: [] }, error: null,
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: owner });
  mocks.detail.mockResolvedValue({ id: tournamentId, publishedAt: null });
  mocks.teams.mockResolvedValue(teamList);
  mocks.schedule.mockResolvedValue(schedule);
  mocks.policy.mockResolvedValue(LEGACY_COURT_SHARING);
  mocks.revision.mockResolvedValue(revision);
  mocks.stages.mockResolvedValue(stages);
  mocks.draws.mockResolvedValue({});
  mocks.calls.mockResolvedValue([]);
  rows([other]);
  acceptGeneration();
});

function generationForm(entries: Record<string, string | Blob> = {}, id = tournamentId) {
  return form({ expectedRevision: String(revision), ...entries }, id);
}

describe('S12b generation actions', () => {
  it('records direct regeneration after two finished matches shared a court', async () => {
    mocks.detail.mockResolvedValue({ id: tournamentId, publishedAt: '2026-08-15T00:00:00Z' });
    rows([
      { ...first, status: 'done', scoreA: 13, scoreB: 7 },
      { ...other, status: 'done', scoreA: 13, scoreB: 6, scheduledAt: first.scheduledAt },
    ]);

    const result = await generate.regenerateAllDivisionsV2(initial, generationForm());

    expect(result.error).toBe(placement.LOCKED_GENERATION_ERROR);
    expect(result.blockedLockedMatches.map(({ matchId }) => matchId).sort()).toEqual([matchId, otherMatchId].sort());
    expect(result.blockedLockedMatches.every(({ reason }) => reason === '衝突')).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('refuses to redraw a legacy Swiss opener after its roster changes without calling the RPC', async () => {
    const swiss = stageOf(stageId, 1, '瑞士制', 'swiss', {
      pointsToWin: 13, roundCount: 1, pairingRule: 'avoid-v1', time: config.time,
    }, divisionId);
    const roster = teamsOf(3, 1).map((team) => ({ ...team, divisionId }));
    mocks.stages.mockResolvedValue([swiss, stages[1]]);
    mocks.teams.mockResolvedValue([...roster, ...teamList.filter((team) => team.divisionId !== divisionId)]);
    rows([{ ...first, matchKey: 'swiss:r1:m1', groupNo: null }, other]);

    const result = await generate.generateOneDivisionV2(initial, generationForm({ divisionId }));

    expect(result.error).toBe('「公開組」的「瑞士制」首輪場次不完整或隊伍名單已變更，請先清除賽程，再重新抽籤。');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([true, false])('codex-09 returns retained occupancy to the single-division regenerate caller (locked %s)', async scheduleLocked => {
    const short = {
      ...schedule,
      days: [{ ...days[0], startMinute: 540, endMinute: 660 }],
      divisions: schedule.divisions.map(division => ({ ...division, courtNos: [1] })),
    };
    mocks.schedule.mockResolvedValue(short);
    mocks.teams.mockResolvedValue([...teamList, { ...teamsOf(3, 1)[2], divisionId }]);
    rows([{ ...other, scheduledAt: eventTimestamp(days[0].date, 540), scheduleLocked }]);
    const action = await generate.generateOneDivisionV2(initial, generationForm({ divisionId }));
    expect(action.blockedLockedMatches).toEqual([{
      matchId: other.id, matchNo: other.matchNo, divisionId: otherDivisionId, divisionName: '樂活組',
      reason: '排不進', source: 'retained',
    }]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('exports only the three approved async actions', () => {
    expect(Object.keys(generate).sort()).toEqual(['generateAllDivisionsV2', 'generateOneDivisionV2', 'regenerateAllDivisionsV2']);
    expect(Object.values(generate).every((fn) => fn.constructor.name === 'AsyncFunction')).toBe(true);
  });

  it('preserves the unauthenticated redirect and performs no reads or write', async () => {
    const redirect = new Error('NEXT_REDIRECT');
    mocks.requireUser.mockRejectedValue(redirect);
    await expect(generate.generateOneDivisionV2(initial, generationForm({ divisionId }))).rejects.toBe(redirect);
    for (const fn of [mocks.detail, mocks.revision, mocks.schedule, mocks.rpc]) expect(fn).not.toHaveBeenCalled();
  });

  it('looks up the event with the authenticated owner and gives a non-owner the same not-found result', async () => {
    mocks.detail.mockResolvedValue(null);
    expect((await generate.generateAllDivisionsV2(initial, generationForm({}, tournamentId.toUpperCase()))).error).toBe(notFound);
    expect(mocks.detail).toHaveBeenCalledExactlyOnceWith(tournamentId, owner);
    expect(mocks.schedule).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['', 'not-a-uuid', foreign, new Blob(['division'])])('rejects invalid or unknown divisions (%s)', async (id) => {
    expect((await generate.generateOneDivisionV2(initial, generationForm({ divisionId: id }))).error).toBe(notFound);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects a form with no division for the single-division entry point', async () => {
    expect((await generate.generateOneDivisionV2(initial, generationForm())).error).toBe(notFound);
    expect(mocks.schedule).not.toHaveBeenCalled();
  });

  it('returns the readiness message for an owned unready division', async () => {
    mocks.teams.mockResolvedValue([]);
    expect((await generate.generateOneDivisionV2(initial, generationForm({ divisionId }))).error)
      .toBe('目前沒有可以產生賽程的組別，請先補齊檢查清單。');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('ignores the previous state and extra form fields, normalizes IDs, and uses the matching revision, crypto RNG and empty renumber', async () => {
    const planner = vi.spyOn(placement, 'planLockedDivisionBatch');
    const result = await generate.generateOneDivisionV2({ ...initial, generatedDivisionIds: [foreign], matchCount: 600 },
      generationForm({ divisionId: divisionId.toUpperCase(), mode: 'all', expectedRevision: '7', revision: '99', schedules: '[]' }));
    expect(result).toMatchObject({ error: null, generatedDivisionIds: [divisionId], renumbered: false });
    expect(planner).toHaveBeenCalledWith(expect.objectContaining({ mode: 'ready', onlyDivisionId: divisionId, rng: cryptoRng }));
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('persist_division_schedules_v2', {
      p_tournament_id: tournamentId, p_expected_revision: revision,
      p_payload: {
        version: 1, division_ids: [divisionId], renumber: [],
        stages: [expect.objectContaining({ stage_id: stageId, matches: [expect.objectContaining({ match_no: 9 })] })],
      },
    });
    expect(mocks.revalidatePath.mock.calls.flat()).toEqual([
      ...schedule.divisions.flatMap(({ id }) => ['stages', 'bracket', 'standings'].map((path) => `/t/${tournamentId}/d/${id}/${path}`)),
      `/t/${tournamentId}/stages`, `/t/${tournamentId}`, '/', `/t/${tournamentId}/schedule`,
      `/t/${tournamentId}/bracket`, `/t/${tournamentId}/standings`, `/t/${tournamentId}/summary`,
    ]);
  });

  it.each([
    ['generateAllDivisionsV2', [divisionId]],
    ['regenerateAllDivisionsV2', [divisionId, otherDivisionId]],
  ] as const)('selects %s targets on the server', async (name, expected) => {
    expect((await generate[name](initial, generationForm({ divisionId: foreign, mode: 'bad' }))).generatedDivisionIds).toEqual(expected);
  });

  it('rejects all regeneration when a generated division fails readiness checks', async () => {
    mocks.teams.mockResolvedValue(teamList.filter((team) => team.divisionId !== otherDivisionId));
    expect((await generate.regenerateAllDivisionsV2(initial, generationForm())).error)
      .toBe('「樂活組」的檢查沒有通過，請先補齊或修改設定後再重新產生。');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['generateOneDivisionV2', 'move'],
    ['generateAllDivisionsV2', 'lock'],
    ['regenerateAllDivisionsV2', 'lock'],
  ] as const)('rejects a previously confirmed %s after a concurrent %s', async (name, change) => {
    rows([change === 'move'
      ? { ...other, scheduledAt: eventTimestamp(days[0].date, 630) }
      : { ...other, scheduleLocked: true }]);
    mocks.revision.mockResolvedValue(revision + 1);
    const result = await generate[name](initial, generationForm({ divisionId }));
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(result.error).toBe(drift);
  });

  it.each([null, '', '7e0', '-1', '9007199254740991', new Blob(['7'])])(
    'rejects a missing or invalid expected revision (%s)', async (expectedRevision) => {
      const request = form({ divisionId, ...(expectedRevision === null ? {} : { expectedRevision }) });
      expect((await generate.generateOneDivisionV2(initial, request)).error).toBe(drift);
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it('places the policy and lock reads between the two revision reads and rejects drift', async () => {
    mocks.revision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
    expect((await generate.generateOneDivisionV2(initial, generationForm({ divisionId }))).error).toBe(drift);
    const [before, after] = mocks.revision.mock.invocationCallOrder;
    for (const fn of [mocks.policy, mocks.locks, mocks.matches, mocks.schedule, mocks.stages, mocks.teams, mocks.draws]) {
      expect(fn.mock.invocationCallOrder[0]).toBeGreaterThan(before);
      expect(fn.mock.invocationCallOrder[0]).toBeLessThan(after);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([false, true])('plans a shared-court deadline before calling v2 (fixed blocker: %s)', async (fixedBlocker) => {
    const localSchedule = {
      ...schedule,
      days: [{ ...days[0], startMinute: 480, endMinute: 720 }],
      divisions: schedule.divisions.map((division) => ({
        ...division, courtNos: [1], divisionOrder: division.id === otherDivisionId ? 1 : 2,
      })),
    };
    const definitions = localSchedule.divisions.map((division, index) => ({
      division,
      stages: [stageOf(index === 0 ? stageId : otherStageId, 1, '循環賽', 'round_robin', {
        ...config, groupCount: 1, time: { mode: 'timed', minutes: 40, bufferMinutes: 0 },
      }, division.id)],
      roster: teamsOf(index === 0 ? 3 : 2, index + 1).map((team) => ({ ...team, divisionId: division.id })),
    }));
    const baseline = generateTournamentSchedule({ tournamentId, resources: localSchedule, divisions: definitions });
    if (!baseline.ok) throw new Error(baseline.error);

    const locked = baseline.stages.flatMap(({ stage, rows }) => rows.map((row, index): ScheduleEditMatch => {
      const fixed = (stage.id === stageId && row.round_no === 2) || (stage.id === otherStageId && fixedBlocker);
      return {
        ...first, id: `${stage.id.slice(0, -3)}${stage.id === stageId ? '1' : '2'}${String(index).padStart(2, '0')}`,
        stageId: stage.id, matchKey: row.match_key, roundNo: row.round_no, groupNo: row.group_no ?? null,
        teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
        courtNo: row.court_no ?? null, matchNo: row.match_no ?? null,
        scheduledAt: fixed ? eventTimestamp(days[0].date, stage.id === stageId ? 520 : 480) : row.scheduled_at ?? null,
        exactTime: row.exact_time ?? false, conditional: row.conditional ?? false, scheduleLocked: fixed,
      };
    }));
    mocks.schedule.mockResolvedValue(localSchedule);
    mocks.stages.mockResolvedValue(definitions.flatMap(({ stages }) => stages));
    mocks.teams.mockResolvedValue(definitions.flatMap(({ roster }) => roster));
    rows(locked);

    const actual = await generate.regenerateAllDivisionsV2(initial, generationForm());
    const pin = locked.find(({ stageId: id, scheduleLocked }) => id === stageId && scheduleLocked)!;
    if (fixedBlocker) {
      expect(actual.blockedLockedMatches).toEqual([
        { matchId: pin.id, matchNo: pin.matchNo, divisionId, divisionName: '公開組', reason: '比賽先後', source: 'unlockable' },
      ]);
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
      return;
    }
    expect(actual).toMatchObject({ error: null, matchCount: 4, blockedLockedMatches: [] });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('persist_division_schedules_v2', {
      p_tournament_id: tournamentId, p_expected_revision: revision,
      p_payload: expect.objectContaining({
        version: 1, renumber: [],
        stages: expect.arrayContaining([expect.objectContaining({
          stage_id: stageId,
          matches: expect.arrayContaining([
            expect.objectContaining({ round_no: 1, court_no: 1, scheduled_at: eventTimestamp(days[0].date, 480) }),
            expect.objectContaining({
              match_key: pin.matchKey, match_no: pin.matchNo, court_no: pin.courtNo, scheduled_at: pin.scheduledAt,
              round_no: pin.roundNo, team_a_id: pin.teamAId, team_b_id: pin.teamBId, exact_time: pin.exactTime,
              conditional: pin.conditional,
            }),
          ]),
        })]),
      }),
    });
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it('reports search budget exhaustion without persisting or revalidating', async () => {
    vi.spyOn(placement, 'planLockedDivisionBatch').mockReturnValueOnce({
      ok: false, error: 'budget_exhausted', blockedLockedMatches: [],
    });
    expect(await generate.regenerateAllDivisionsV2(initial, generationForm())).toEqual({
      ...initial,
      error: '無法在限定次數內排出賽程。請調整場地與時間後再產生。',
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('uses the existing save wording for read errors', async () => {
    mocks.detail.mockRejectedValue(new Error('private detail'));
    expect((await generate.generateOneDivisionV2(initial, generationForm({ divisionId }))).error).toBe(generic);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['not_owner', notFound],
    ['stale_revision', '賽程剛剛被其他分頁更新，請重新整理後再產生一次。'],
    ['tournament_published', TOURNAMENT_PUBLISHED_ERROR],
    ['playing_matches', '目前有比賽正在進行，不能重新產生賽程。'],
    ['court_overlap', '新賽程和其他組別已排好的場次在同一面場地上時間重疊，因此沒有寫入任何變更。請重新整理後再產生一次。'],
  ])('maps the real RPC response for %s', async (code, error) => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    expect((await generate.generateOneDivisionV2(initial, generationForm({ divisionId }))).error).toBe(error);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('allows a done and scored match while preserving its number and teams in the payload', async () => {
    rows([{ ...first, status: 'done', scoreA: 13, scoreB: 9, matchNo: 5 }, other]);
    const result = await generate.generateOneDivisionV2(initial, generationForm({ divisionId }));
    expect(result.error).toBeNull();
    expect(mocks.rpc.mock.calls[0][1].p_payload.stages[0].matches[0]).toMatchObject({
      match_no: 5, team_a_id: first.teamAId, team_b_id: first.teamBId,
    });
  });

  it('lists the five unplaced fields and makes no RPC call when the schedule cannot fit', async () => {
    mocks.schedule.mockResolvedValue({ ...schedule, days: [{ ...days[0], endMinute: 560 }] });
    const result = await generate.generateOneDivisionV2(initial, generationForm({ divisionId }));
    expect(result.unplaced).toEqual([{
      divisionId, divisionName: '公開組', unplaced: 1, reasons: expect.any(Array), rounds: expect.any(Array),
    }]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('lists the locked qualifying match after the final starts and never calls v2', async () => {
    const groupStages = [
      stageOf(stageId, 1, '預賽', 'round_robin', { ...config, groupCount: 2, advanceCount: 4 }, divisionId),
      stageOf(otherStageId, 2, '決賽', 'single_elim', { ...config, groupCount: undefined }, divisionId),
    ];
    const roster = teamsOf(8, 1).map((team) => ({ ...team, divisionId }));
    const localSchedule = { ...schedule, divisions: [schedule.divisions[0]] };
    const result = generateTournamentSchedule({
      tournamentId, resources: localSchedule, divisions: [{ division: localSchedule.divisions[0], stages: groupStages, roster }],
    });
    if (!result.ok) throw new Error(result.error);
    const matches = result.stages.flatMap(({ stage, rows }) => rows.map((row, index): ScheduleEditMatch => ({
      ...first, id: `${stage.id.slice(0, -3)}${stage.stageOrder}${String(index).padStart(2, '0')}`,
      stageId: stage.id, matchKey: row.match_key, matchNo: row.match_no ?? null,
      roundNo: row.round_no, teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
      groupNo: row.group_no ?? null, courtNo: row.court_no ?? null, scheduledAt: row.scheduled_at ?? null,
    })));
    const qualifier = matches.find((match) => match.stageId === stageId && match.roundNo === 3)!;
    const final = matches.find((match) => match.stageId === otherStageId && match.roundNo === 1)!;
    Object.assign(qualifier, { scheduleLocked: true, courtNo: 1, scheduledAt: eventTimestamp(days[0].date, 840) });
    Object.assign(final, { scheduleLocked: true, courtNo: 2, scheduledAt: eventTimestamp(days[0].date, 780) });
    mocks.stages.mockResolvedValue(groupStages);
    mocks.teams.mockResolvedValue(roster);
    mocks.schedule.mockResolvedValue(localSchedule);
    rows(matches);
    const action = await generate.generateOneDivisionV2(initial, generationForm({ divisionId }));
    expect(action.blockedLockedMatches).toEqual(expect.arrayContaining([
      { matchId: qualifier.id, matchNo: qualifier.matchNo, divisionId, divisionName: '公開組', reason: '階段先後', source: 'unlockable' },
    ]));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('S12b schedule edit actions', () => {
  beforeEach(() => {
    rows([first, other]);
    mocks.rpc.mockResolvedValue({ data: { version: 1, ok: true, revision: 8 }, error: null });
  });

  it('exports only the four approved async actions', () => {
    expect(Object.keys(edit).sort()).toEqual(['moveMatch', 'renumberByTime', 'setMatchLocks', 'swapMatches']);
    expect(Object.values(edit).every((fn) => fn.constructor.name === 'AsyncFunction')).toBe(true);
  });

  it.each(Object.keys(edit) as Array<keyof typeof edit>)('requires login before any reads for %s', async (name) => {
    const redirect = new Error('NEXT_REDIRECT');
    mocks.requireUser.mockRejectedValue(redirect);
    await expect(edit[name](editInitial, form())).rejects.toBe(redirect);
    expect(mocks.detail).not.toHaveBeenCalled();
    expect(mocks.revision).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('gives the same not-found message for a non-owner and for a missing tournament', async () => {
    mocks.detail.mockResolvedValue(null);
    expect((await edit.moveMatch(editInitial, move())).error).toBe(notFound);
    expect((await edit.moveMatch(editInitial, form({}, 'bad'))).error).toBe(notFound);
    expect(mocks.detail).toHaveBeenCalledExactlyOnceWith(tournamentId, owner);
    expect(mocks.revision).not.toHaveBeenCalled();
  });

  it.each([
    { matchId: 'bad' }, { dayId: 'bad' }, { courtNo: '2.0' }, { startTime: '24:00' },
    { expectedRevision: '-1' }, { expectedRevision: '7.0' }, { expectedRevision: '9007199254740991' },
  ])('refuses malformed edits before reading the snapshot (%s)', async (fields) => {
    expect((await edit.moveMatch(editInitial, move(fields))).error).toMatch(/^無法移動場次/);
    expect(mocks.revision).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([{ matchId: foreign }, { dayId: foreign }])('refuses an ID outside the tournament (%s)', async (fields) => {
    expect((await edit.moveMatch(editInitial, move(fields))).error).toBe(notFound);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('checks edit expectedRevision and current publication inside the sandwich', async () => {
    expect((await edit.moveMatch(editInitial, move({ expectedRevision: '6' }))).error).toBe(editDrift);
    mocks.detail.mockResolvedValueOnce({ id: tournamentId, publishedAt: null })
      .mockResolvedValueOnce({ id: tournamentId, publishedAt: days[0].date });
    expect((await edit.moveMatch(editInitial, move())).error).toBe('無法編輯賽程，這場賽事已發布。');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([{ status: 'playing' as const }, { status: 'done' as const }, { scoreA: 1 }, { actualStartedAt: first.scheduledAt }])(
    'refuses a match carrying results or a started state (%s)', async (change) => {
      rows([{ ...first, ...change }, other]);
      expect((await edit.moveMatch(editInitial, move())).error).toMatch(/^無法移動場次/);
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it('rejects both movement and swaps of locked rows before the RPC', async () => {
    rows([{ ...first, scheduleLocked: true }, other]);
    expect((await edit.moveMatch(editInitial, move())).error).toBe(lockedMove);
    expect((await edit.swapMatches(editInitial, swap())).error).toBe(lockedSwap);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('maps trigger P1210 to the locked movement message', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P1210' } });
    expect((await edit.moveMatch(editInitial, move())).error).toBe(lockedMove);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('warns before a conflict and moves only on confirmation with the same revision', async () => {
    const destination = move({ courtNo: '1', startTime: '10:00', exactTime: 'false', revision: '999' });
    const warning = await edit.moveMatch(editInitial, destination);
    expect(warning.conflicts).toHaveLength(1);
    expect(mocks.rpc).not.toHaveBeenCalled();
    destination.set('warningKey', warning.warningKey!);
    expect((await edit.moveMatch(editInitial, destination)).error).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('adjust_match_v1', {
      p_tournament_id: tournamentId, p_expected_revision: revision, p_match_id: matchId, p_division_id: divisionId,
      p_court_no: 1, p_scheduled_at: other.scheduledAt, p_exact_time: true,
    });
  });

  it.each(['10:40', '10:49'])('warns before moving into the changeover at %s', async (startTime) => {
    mocks.stages.mockResolvedValue(stages.map((stage) => ({
      ...stage, config: { ...stage.config, time: { mode: 'timed', minutes: 40, bufferMinutes: 10 } },
    })));
    const request = move({ courtNo: '1', startTime });
    const result = await edit.moveMatch(editInitial, request);
    expect(result.warnings).toMatchObject([{ kind: 'court_buffer', message: '第 1 場與第 8 場的場地緩衝不足' }]);
    expect(mocks.rpc).not.toHaveBeenCalled();
    request.set('warningKey', result.warningKey!);
    expect((await edit.moveMatch(editInitial, request)).error).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it('allows a court at exactly the end of occupancy', async () => {
    mocks.stages.mockResolvedValue(stages.map((stage) => ({
      ...stage, config: { ...stage.config, time: { mode: 'timed', minutes: 40, bufferMinutes: 10 } },
    })));
    expect(await edit.moveMatch(editInitial, move({ courtNo: '1', startTime: '10:50' })))
      .toMatchObject({ error: null, conflicts: [] });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it('sends only the normalized rows and server revision to swap', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, revision: 8 }, error: null });
    expect((await edit.swapMatches(editInitial, swap({ matchA: matchId.toUpperCase(), courtNo: '4' }))).error).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('swap_matches_v1', {
      p_tournament_id: tournamentId, p_expected_revision: revision, p_match_a: matchId, p_match_b: otherMatchId,
    });
  });

  it('requires a warning key before swapping a long match into a short match’s slot', async () => {
    const at = (minute: number) => eventTimestamp(days[0].date, minute);
    mocks.stages.mockResolvedValue([
      { ...stages[0], config: { ...stages[0].config, time: { mode: 'timed', minutes: 40, bufferMinutes: 0 } } },
      { ...stages[1], config: { ...stages[1].config, time: { mode: 'timed', minutes: 25, bufferMinutes: 0 } } },
    ]);
    rows([
      { ...first, courtNo: 2, scheduledAt: at(540) },
      { ...other, courtNo: 1, scheduledAt: at(540) },
      { ...other, id: foreign, matchKey: 'rr:g1:r1:m2', matchNo: 9,
        teamAId: null, teamBId: null, courtNo: 1, scheduledAt: at(565) },
    ]);

    const request = swap({ confirm: '1' });
    const preview = await edit.swapMatches(editInitial, request);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(preview).toMatchObject({
      status: 'needs_confirmation', revision, warningKey: expect.any(String),
      warnings: [expect.objectContaining({ kind: 'court_double_booked', message: expect.stringMatching(/第 1 場.*第 9 場.*場地 1/) })],
    });

    request.set('warningKey', String(Reflect.get(preview, 'warningKey')));
    mocks.rpc.mockResolvedValue({ data: { ok: true, revision: 8 }, error: null });
    expect(await edit.swapMatches(editInitial, request)).toMatchObject({ error: null, revision: 8 });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('checks calls before asking for confirmation and clears the block after cancellation', async () => {
    const request = move({ courtNo: '1', startTime: '10:00' });
    mocks.calls.mockResolvedValue([{ matchId: otherMatchId }]);
    await expect(edit.moveMatch(editInitial, request)).resolves.toMatchObject({
      error: expect.stringMatching(/第 8 場已叫場，與第 1 場.*取消叫場/), savedAt: null,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.calls.mockResolvedValue([]);
    const preview = await edit.moveMatch(editInitial, request);
    expect(preview.status).toBe('needs_confirmation');
    expect(mocks.rpc).not.toHaveBeenCalled();
    request.set('warningKey', preview.warningKey!);
    expect((await edit.moveMatch(editInitial, request)).savedAt).not.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it('confirms court overlap and team turnaround together with a single write', async () => {
    rows([first, other, { ...first, id: foreign, matchKey: 'rr:g1:r1:m2', matchNo: 9,
      teamBId: null, courtNo: 2, scheduledAt: eventTimestamp(days[0].date, 570) }]);
    const request = move({ courtNo: '1', startTime: '10:00' });
    const preview = await edit.moveMatch(editInitial, request);
    expect(preview.warnings?.map(({ kind }) => kind)).toEqual(['team_buffer', 'court_double_booked']);
    expect(mocks.rpc).not.toHaveBeenCalled();

    request.set('warningKey', preview.warningKey!);
    expect((await edit.moveMatch(editInitial, request)).savedAt).not.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it('replaces the warning key when the intended placement or a warning changes', async () => {
    const request = move({ courtNo: '1', startTime: '10:00' });
    const preview = await edit.moveMatch(editInitial, request);
    request.set('warningKey', preview.warningKey!);
    request.set('startTime', '10:05');
    const moved = await edit.moveMatch(editInitial, request);
    expect(moved.warningKey).not.toBe(preview.warningKey);
    request.set('warningKey', moved.warningKey!);
    rows([first, { ...other, matchNo: 9 }]);
    const renamed = await edit.moveMatch(editInitial, request);
    expect(renamed.warningKey).not.toBe(moved.warningKey);
    expect(renamed.warnings?.[0].message).toContain('第 9 場');
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.revision.mockResolvedValue(revision + 1);
    await expect(edit.moveMatch(editInitial, request)).resolves.toMatchObject({ error: editDrift, savedAt: null });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('surfaces a structured database refusal after a valid confirmation', async () => {
    const request = move({ courtNo: '1', startTime: '10:00' });
    const preview = await edit.moveMatch(editInitial, request);
    request.set('warningKey', preview.warningKey!);
    mocks.rpc.mockResolvedValue({ error: null, data: {
      version: 1, ok: false, code: 'court_overlap_active',
      match: { stage_id: first.stageId, match_key: first.matchKey, match_id: first.id },
      other_match: { stage_id: other.stageId, match_key: other.matchKey, match_id: other.id },
      blocked_matches: [{ match_id: other.id, called: false, started: true }],
    } });
    const result = await edit.moveMatch(editInitial, request);
    expect(result).toMatchObject({ error: expect.stringMatching(/第 8 場已開打，與第 1 場.*場地 1/), savedAt: null });
    expect(result.warningKey).toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('previews a team turnaround warning before locking and keeps both coordinates', async () => {
    rows([first, { ...other, teamAId: first.teamAId, courtNo: 2, scheduledAt: eventTimestamp(days[0].date, 570) }]);
    const request = form({ expectedRevision: '7', locked: 'true', matchIds: matchId });
    const preview = await edit.setMatchLocks(editInitial, request);
    expect(preview.warnings).toMatchObject([{ kind: 'team_buffer', message: expect.stringContaining('09:40') }]);
    expect(mocks.rpc).not.toHaveBeenCalled();
    request.set('warningKey', preview.warningKey!);
    mocks.rpc.mockResolvedValue({ data: { ok: true, revision: 8, changed_count: 1 }, error: null });
    expect((await edit.setMatchLocks(editInitial, request)).savedAt).not.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('set_match_locks_v1', {
      p_tournament_id: tournamentId, p_expected_revision: revision, p_match_ids: [matchId], p_locked: true,
    });
  });

  it('refuses a confirmed swap onto a court outside either division’s allocation', async () => {
    rows([first, { ...other, courtNo: 2 }]);
    mocks.schedule.mockResolvedValue({
      ...schedule, divisions: [{ ...schedule.divisions[0], courtNos: [1] }, schedule.divisions[1]],
    });
    const result = await edit.swapMatches(editInitial, swap({ confirm: '1' }));
    expect(result.error).toMatch(/^無法對調場次/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'empty', ids: [] },
    { label: 'duplicate after normalization', ids: [matchId, matchId.toUpperCase()] },
    { label: 'malformed', ids: [matchId, 'bad'] },
    { label: 'foreign match', ids: [matchId, foreign] },
  ])(
    'rejects a $label lock set', async ({ ids }) => {
      const request = form({ expectedRevision: '7', locked: 'true' });
      for (const id of ids) request.append('matchIds', id);
      expect((await edit.setMatchLocks(editInitial, request)).error).not.toBeNull();
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it('changes only the selected lock bits and reports the count', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, revision: 8, changed_count: 2 }, error: null });
    const request = form({ expectedRevision: '7', locked: 'true' });
    request.append('matchIds', matchId.toUpperCase());
    request.append('matchIds', otherMatchId);
    expect(await edit.setMatchLocks(editInitial, request)).toMatchObject({ error: null, revision: 8, changedCount: 2 });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('set_match_locks_v1', {
      p_tournament_id: tournamentId, p_expected_revision: revision, p_match_ids: [matchId, otherMatchId], p_locked: true,
    });
  });

  it.each([
    ['court_overlap', '場次 1（公開組）與場次 8（樂活組）在場地 1 的佔用時間重疊。'],
    ['team_overlap', '隊伍 1-1在同一時間排了兩場：場次 1（公開組）與場次 8（樂活組）。'],
  ])('returns the title and both matches from %s when locking', async (code, message) => {
    mocks.rpc.mockResolvedValue({
      data: { ok: false, code, match_id: matchId, other_match_id: otherMatchId,
        ...(code === 'team_overlap' && { team_id: teamList[0].id }) },
      error: null,
    });
    const request = form({ expectedRevision: '7', locked: 'true' });
    request.append('matchIds', matchId);
    await expect(edit.setMatchLocks(editInitial, request)).resolves.toMatchObject({
      error: '無法鎖定所選場次',
      conflicts: [message],
      savedAt: null,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('renumbers the whole tournament and ignores extra IDs or numbers', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, revision: 8, changed_count: 3 }, error: null });
    expect(await edit.renumberByTime(editInitial, form({ expectedRevision: '7', divisionId: foreign, matchNo: '99' })))
      .toMatchObject({ error: null, revision: 8, changedCount: 3 });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('renumber_matches_by_time_v1', {
      p_tournament_id: tournamentId, p_expected_revision: revision,
    });
  });
});


describe('F3c generation collisions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireUser.mockResolvedValue({ id: owner });
    mocks.detail.mockResolvedValue({ id: tournamentId, publishedAt: null });
    mocks.revision.mockResolvedValue(revision);
    mocks.stages.mockResolvedValue(stages);
    mocks.draws.mockResolvedValue({});
    mocks.teams.mockResolvedValue(teamList);
    mocks.schedule.mockResolvedValue(schedule);
    mocks.policy.mockResolvedValue(LEGACY_COURT_SHARING);
  });

  it('names the historical pin and the other division without persisting', async () => {
    rows([{ ...first, scheduleLocked: true, scheduledAt: eventTimestamp(days[0].date, 635) }, other]);
    const result = await generate.generateOneDivisionV2(initial, form({ expectedRevision: '7', divisionId }));
    expect(result.conflictMessages).toEqual(['場次 1（公開組）與場次 8（樂活組）在場地 1 的佔用時間重疊。']);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('resolves a new match from the payload when SQL returns a named conflict', async () => {
    rows([other]);
    mocks.rpc.mockResolvedValue({ error: null, data: {
      ok: false, code: 'court_overlap', stage_id: stageId, match_key: first.matchKey,
      other_stage_id: otherStageId, other_match_key: other.matchKey, other_match_id: otherMatchId,
    } });
    const result = await generate.generateOneDivisionV2(initial, form({ expectedRevision: '7', divisionId }));
    expect(result.conflictMessages?.[0]).toMatch(/公開組的循環賽第 1 輪，.*場次 8（樂活組）/);
    expect(result.blockedLockedMatches).toEqual([{
      matchId: otherMatchId, matchNo: 8, divisionId: otherDivisionId, divisionName: '樂活組',
      reason: '衝突', source: 'retained',
    }]);
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
