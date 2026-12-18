import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  findScheduleConflicts: vi.fn(),
  loadPreparationData: vi.fn(),
}));

vi.mock('@/lib/preparation-data', () => ({ loadPreparationData: mocks.loadPreparationData }));
vi.mock('@/lib/stages/schedule', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/stages/schedule')>(),
  assessManualSchedule: (context: unknown) => ({ hard: mocks.findScheduleConflicts(context), warnings: [] }),
}));

import { evaluateGenerateCheck, loadPublishOverview } from './publication-overview';
import { fixtureSchedule } from '@/lib/divisions/fixtures';
import type { StageConfig } from '@/lib/engine';
import type { GenerateReadinessView } from '@/lib/stages/generate-readiness';
import { trialSchedule } from '@/lib/stages/trial';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TournamentDetail, TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DIVISION_A = '22222222-2222-4222-8222-222222222222';
const DIVISION_B = '33333333-3333-4333-8333-333333333333';
const STAGE_A = '55555555-5555-4555-8555-555555555555';
const STAGE_B = '66666666-6666-4666-8666-666666666666';
const REGENERATE = '請重新產生「男子組」的賽程。';
const OPENING_FORMATS = [
  ['雙循環', 'round_robin', 4],
  ['瑞士制', 'swiss', 6],
  ['分組雙敗', 'group_double_elim', 8],
] as const;
type OpeningFormat = (typeof OPENING_FORMATS)[number][1];

function match(overrides: Partial<MatchRecord>): MatchRecord {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    stageId: STAGE_A,
    matchKey: 'r1:m1',
    roundNo: 1,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-09-25T09:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

function team(id: string, divisionId: string, teamNo: number): TeamRecord {
  return { id, divisionId, name: `隊伍 ${teamNo}`, org: null, seed: null, teamNo, ...EMPTY_TEAM_STAFF };
}

function stage(id: string, divisionId: string): StageRecord {
  return {
    id,
    divisionId,
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: {
      format: 'round_robin',
      pointsToWin: 13,
      groupCount: 1,
      time: { mode: 'timed', minutes: 60, bufferMinutes: 0 },
    },
    status: 'draft',
  };
}

function readiness(overrides: Partial<GenerateReadinessView['divisions'][number]> = {}): GenerateReadinessView {
  const fits = {
    state: 'fits' as const,
    summary: { divisionId: '', matchCount: 1, start: null, end: null },
    closingMinute: null,
  };
  const division = (id: string, name: string) => ({
    id, name, ready: true, teamCount: 2, stageCount: 1, stageSummary: null, courtNos: [1], checks: [], fit: fits,
  });
  return {
    divisions: [
      { ...division(DIVISION_A, '男子組'), ...overrides },
      division(DIVISION_B, '女子組'),
    ],
    readyCount: 2,
    total: 2,
    temporaryDraw: false,
  } as GenerateReadinessView;
}

describe('evaluateGenerateCheck', () => {
  it('passes when every division is ready and fits', () => {
    expect(evaluateGenerateCheck(readiness(), null)).toEqual({
      ready: true,
      detail: '2 個組別的隊伍、賽制、比賽日、場地與時間都已確認',
    });
  });

  it('names the divisions that are not ready', () => {
    expect(evaluateGenerateCheck(readiness({ ready: false }), null)).toEqual({
      ready: false,
      detail: '男子組還沒有通過產生賽程檢查。',
    });
  });

  it('fails a division whose matches do not fit the time', () => {
    const unplaced = { state: 'unplaced' as const, unplaced: 2, rounds: [], availability: { days: [], availableMinutes: 0 }, closingMinute: null };
    expect(evaluateGenerateCheck(readiness({ fit: unplaced }), null).ready).toBe(false);
  });

  it('fails when the whole event cannot be generated', () => {
    expect(evaluateGenerateCheck(readiness(), '有正在進行的比賽，請先完成計分後再重新產生。')).toEqual({
      ready: false,
      detail: '有正在進行的比賽，請先完成計分後再重新產生。',
    });
  });

  it('fails an event without divisions', () => {
    expect(evaluateGenerateCheck({
      divisions: [], readyCount: 0, total: 0, temporaryDraw: false,
      courtSharing: { policy: { mode: 'sequential', fillIdleCourts: true }, sharesCourts: false, comparison: null, fillFallback: null },
    }, null).ready).toBe(false);
  });
});

describe('loadPublishOverview', () => {
  let prepared: Record<string, unknown>;
  let tournament: TournamentDetail;
  let schedule: ReturnType<typeof fixtureSchedule>;

  function load(overrides: Record<string, unknown> = {}) {
    mocks.loadPreparationData.mockResolvedValue({ ...prepared, ...overrides });
    return loadPublishOverview(TOURNAMENT_ID, OWNER_ID);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    const baseSchedule = fixtureSchedule({ courtCount: 2 });
    schedule = {
      ...baseSchedule,
      days: [
        { ...baseSchedule.days[0], date: '2026-09-26' },
        { ...baseSchedule.days[0], id: 'day-2', dayOrder: 2, date: '2026-09-25' },
      ],
      divisions: [
        { ...baseSchedule.divisions[0], id: DIVISION_A, name: '男子組' },
        { ...baseSchedule.divisions[0], id: DIVISION_B, divisionOrder: 2, name: '女子組' },
      ],
    };
    tournament = {
      id: TOURNAMENT_ID,
      name: '秋季公開賽',
      venue: '市立體育館',
      publicSlug: 'autumn-open',
      isPublic: true,
      publishedAt: '2026-09-24T08:00:00.000Z',
      createdAt: '2026-09-20T00:00:00.000Z',
      teamCount: 3,
      stageCount: 2,
      units: {},
    };
    const teams = [team('team-1', DIVISION_A, 1), team('team-2', DIVISION_A, 2), team('team-3', DIVISION_B, 3)];
    const matches = [
      match({ id: 'match-1', teamAId: 'team-1', teamBId: 'team-2', scoreA: 13, scoreB: 8, status: 'done' }),
      match({ id: 'match-2', teamAId: 'team-1', teamBId: 'team-2', status: 'playing' }),
      // Not placed yet: both a court and a time are missing, but both sides are known.
      match({ id: 'match-3', teamAId: 'team-1', teamBId: 'team-2', courtNo: null, scheduledAt: null }),
      // A walkover row: one side, no court, no time. Nobody plays it.
      match({ id: 'match-4', matchKey: 'se:r1:m2', teamAId: 'team-1', teamBId: null, courtNo: null, scheduledAt: null }),
      match({ id: 'match-5', stageId: STAGE_B, teamAId: 'team-3', teamBId: 'team-3x', courtNo: 2 }),
    ];

    prepared = {
      snapshot: {
        tournament,
        schedule,
        teams,
        stages: [stage(STAGE_A, DIVISION_A), stage(STAGE_B, DIVISION_B)],
        matches,
        revision: 8,
      },
      readiness: readiness(),
      blockedReason: null,
    };
    mocks.findScheduleConflicts.mockReturnValue([]);
  });

  it('only clears a non-fitting trial when the publication counterfactual passed', async () => {
    const strict = { ...readiness(), divisions: readiness().divisions.map((division) => ({
      ...division, fit: { state: 'error', message: '試排尚有未排場次' },
    })) };
    const original = await load({ readiness: strict, blockedReason: '試排尚有未排場次' });
    expect(original?.checklist.ready).toBe(false);
    const relaxed = await load({ readiness: strict, blockedReason: '試排尚有未排場次', publicationRetry: readiness() });
    expect(relaxed?.checklist.ready).toBe(true);
    expect(relaxed?.warnings).toEqual([{ kind: 'trial_team_buffer', refs: [], message: '試排時間不足以保留所有隊伍的換場緩衝' }]);
  });

  it('aggregates publication, match, date, score, progress and the three checks', async () => {
    const overview = await load();

    expect(mocks.loadPreparationData).toHaveBeenCalledWith(TOURNAMENT_ID, OWNER_ID, true);
    expect(overview).toEqual({
      isPublished: true,
      publishedAt: '2026-09-24T08:00:00.000Z',
      publicSlug: 'autumn-open',
      divisionCount: 2,
      matchCount: 5,
      byeCount: 1,
      playableMatchCount: 4,
      eventDateLabel: '9/25（五） – 9/26（六）',
      conflictCount: 0,
      unplacedMatchCount: 1,
      scoredMatchCount: 1,
      progress: { total: 4, done: 1, playing: 1, donePercent: 25, playingPercent: 25 },
      bracketHref: `/t/${TOURNAMENT_ID}?step=generate&d=1&view=bracket`,
      divisionMatchCounts: [
        { id: DIVISION_A, name: '男子組', matchCount: 3, byeCount: 1, stageCount: 1, stagesWithMatches: 1 },
        { id: DIVISION_B, name: '女子組', matchCount: 1, byeCount: 0, stageCount: 1, stagesWithMatches: 1 },
      ],
      divisions: [
        { id: DIVISION_A, name: '男子組', teamCount: 2 },
        { id: DIVISION_B, name: '女子組', teamCount: 1 },
      ],
      checklist: {
        ready: true,
        passed: 3,
        total: 3,
        items: [
          {
            key: 'generate-check',
            label: '產生賽程檢查已通過',
            ready: true,
            detail: '2 個組別的隊伍、賽制、比賽日、場地與時間都已確認',
            href: `/t/${TOURNAMENT_ID}?step=generate`,
            linkLabel: '查看',
          },
          {
            key: 'division-matches',
            label: '每個組別都有賽程',
            ready: true,
            detail: '男子組 需出賽 3 場、女子組 1 場',
            href: `/t/${TOURNAMENT_ID}?step=generate&view=table`,
            linkLabel: '查看賽程表',
          },
          {
            key: 'schedule-conflicts',
            label: '沒有排程衝突',
            ready: true,
            detail: '手動調整過的場次也沒有撞場地或撞隊伍',
            href: `/t/${TOURNAMENT_ID}?step=generate&view=table`,
            linkLabel: '查看賽程表',
          },
        ],
      },
    });
  });

  it('keeps the three existing checks for published events', async () => {
    const overview = await load();
    expect(overview?.checklist.items.map((item) => item.key)).toEqual([
      'generate-check', 'division-matches', 'schedule-conflicts',
    ]);
  });

  describe('draft roster and stored schedule', () => {
    const configs: Record<OpeningFormat, Partial<StageConfig>> = {
      round_robin: { cycleCount: 2, groupMethod: 'random', sameUnit: 'separate' },
      swiss: { roundCount: 4 },
      group_double_elim: { groupCount: 2, groupMethod: 'random', sameUnit: 'separate',
        placementRule: 'band', tieMode: 'playoff', placementScope: 2 },
    };

    function draft(format: OpeningFormat, teamCount: number, laterStage = format === 'group_double_elim') {
      const base = fixtureSchedule({ courtCount: 4 });
      const division = { ...base.divisions[0], id: DIVISION_A, name: '男子組' };
      const event = { ...base, divisions: [division] };
      const currentTeams = Array.from({ length: teamCount }, (_, index) =>
        team(`team-${index + 1}`, division.id, index + 1),
      );
      const defaults = stage(STAGE_A, division.id);
      const opening: StageRecord = {
        ...defaults,
        format,
        config: {
          ...defaults.config, format, ...configs[format],
          advanceCount: laterStage ? 4 : null,
          time: { mode: 'timed', minutes: 20, bufferMinutes: 0 },
        },
      };
      const final: StageRecord = {
        ...stage(STAGE_B, division.id), name: '決賽', stageOrder: 2, format: 'single_elim',
        config: { format: 'single_elim', pointsToWin: 13, time: opening.config.time },
      };
      const stages = laterStage ? [opening, final] : [opening];
      const { result } = trialSchedule({
        tournamentId: TOURNAMENT_ID,
        resources: event,
        divisions: [{ division, stages, roster: currentTeams }],
      });
      if (!result.ok) throw new Error(result.error);
      const matches = result.stages.flatMap(({ rows }) => rows.map((row) => match({
        id: `${row.stage_id}:${row.match_key}`,
        stageId: row.stage_id,
        matchKey: row.match_key,
        roundNo: row.round_no,
        groupNo: row.group_no ?? null,
        teamAId: row.team_a_id ?? null,
        teamBId: row.team_b_id ?? null,
        courtNo: row.court_no ?? null,
        scheduledAt: row.scheduled_at ?? null,
      })));
      return {
        tournament: { ...tournament, isPublic: false, publishedAt: null },
        schedule: event, teams: currentTeams, stages, matches, revision: 8,
      };
    }

    async function check(snapshot: ReturnType<typeof draft>, ready: boolean) {
      // Keep the existing readiness check passing, as it can after roster confirmation.
      const { divisions, ...view } = readiness();
      const overview = await load({ snapshot, readiness: { ...view, divisions: divisions.slice(0, 1), total: 1, readyCount: 1 } });
      const checklist = overview?.checklist;
      expect(checklist?.items.filter(({ key }) => key !== 'roster-schedule')
        .map(({ ready }) => ready)).toEqual([true, true, true]);
      expect(checklist?.ready).toBe(ready);
      return checklist?.items.find(({ key }) => key === 'roster-schedule');
    }

    it.each(OPENING_FORMATS)('%s rejects an added team after roster confirmation', async (_name, format, count) => {
      const snapshot = draft(format, count);
      const teams = [...snapshot.teams, team(`team-${count + 1}`, DIVISION_A, count + 1)];
      await expect(check({ ...snapshot, teams }, false)).resolves.toMatchObject({
        ready: false, detail: REGENERATE, href: `/t/${TOURNAMENT_ID}?step=generate&d=1`,
      });
    });

    it.each(OPENING_FORMATS)('%s rejects deletion with the old match rows still placed', async (_name, format, count) => {
      const snapshot = draft(format, count);
      const removed = snapshot.matches.find(({ teamAId, teamBId }) => teamAId !== null && teamBId !== null)?.teamAId;
      expect(removed).toBeDefined();
      const teams = snapshot.teams.filter(({ id }) => id !== removed);
      const matches = snapshot.matches.map((row) => ({
        ...row,
        teamAId: row.teamAId === removed ? null : row.teamAId,
        teamBId: row.teamBId === removed ? null : row.teamBId,
      }));
      await expect(check({ ...snapshot, teams, matches }, false)).resolves.toMatchObject({
        ready: false, detail: REGENERATE,
      });
    });

    it.each(OPENING_FORMATS)('%s allows publication after regenerating for the updated roster', async (_name, format, count) => {
      await expect(check(draft(format, count + 1), true)).resolves.toMatchObject({ ready: true });
    });

    it.each(OPENING_FORMATS)('%s keeps an unchanged schedule publishable', async (_name, format, count) => {
      await expect(check(draft(format, count), true)).resolves.toMatchObject({ ready: true });
    });

    it('names only the division whose schedule omits a roster team', async () => {
      const first = draft('round_robin', 4);
      const second = { ...first.schedule.divisions[0], id: DIVISION_B, name: '女子組', divisionOrder: 2 };
      const snapshot = {
        ...first,
        schedule: { ...first.schedule, divisions: [...first.schedule.divisions, second] },
        stages: [...first.stages, { ...first.stages[0], id: STAGE_B, divisionId: DIVISION_B }],
        teams: [...first.teams, ...first.teams.map(({ teamNo }) => team(`b-${teamNo}`, DIVISION_B, teamNo)),
          team('b-5', DIVISION_B, 5)],
        matches: [...first.matches, ...first.matches.map((row) => ({
          ...row, id: `b-${row.id}`, stageId: STAGE_B,
          teamAId: row.teamAId?.replace('team-', 'b-') ?? null,
          teamBId: row.teamBId?.replace('team-', 'b-') ?? null,
        }))],
      };
      const overview = await load({ snapshot });
      expect(overview?.checklist.ready).toBe(false);
      expect(overview?.checklist.items.find(({ key }) => key === 'roster-schedule')).toMatchObject({
        ready: false, detail: '請重新產生「女子組」的賽程。', href: `/t/${TOURNAMENT_ID}?step=generate&d=2`,
      });
    });

    it.each(['swiss', 'group_double_elim'] as const)('%s rejects deletion of a team with an opening bye', async (format) => {
      const snapshot = draft(format, 7);
      const bye = snapshot.matches.find((row) => row.courtNo === null && row.scheduledAt === null
        && (row.teamAId !== null || row.teamBId !== null));
      expect(bye).toBeDefined();
      const removed = bye?.teamAId ?? bye?.teamBId;
      const teams = snapshot.teams.filter(({ id }) => id !== removed);
      const matches = snapshot.matches.map((row) => row === bye ? { ...row, teamAId: null, teamBId: null } : row);
      await expect(check({ ...snapshot, teams, matches }, false)).resolves.toMatchObject({
        ready: false, detail: REGENERATE,
      });
    });

    it('keeps a multi-stage schedule publishable before the later stage is drawn', async () => {
      const snapshot = draft('round_robin', 6, true);
      const laterMatches = snapshot.matches.filter(({ stageId }) => stageId === STAGE_B);
      expect(laterMatches.length).toBeGreaterThan(0);
      expect(laterMatches.every(({ teamAId, teamBId }) => teamAId === null && teamBId === null)).toBe(true);
      await expect(check(snapshot, true)).resolves.toMatchObject({ ready: true });
    });

    it('keeps a multi-stage schedule publishable when the later stage has only its qualifiers', async () => {
      const snapshot = draft('round_robin', 6, true);
      const matches = snapshot.matches.map((row) => row.stageId === STAGE_B && row.roundNo === 1
        ? { ...row, teamAId: snapshot.teams[0].id, teamBId: snapshot.teams[1].id } : row);
      await expect(check({ ...snapshot, matches }, true)).resolves.toMatchObject({ ready: true });
    });
  });

  it('fails the generate check and blocks publishing when readiness does not pass', async () => {
    const overview = await load({ readiness: readiness({ ready: false }) });

    expect(overview?.checklist.items[0]).toMatchObject({ key: 'generate-check', ready: false, linkLabel: '前往處理' });
    expect(overview?.checklist.ready).toBe(false);
    expect(overview?.checklist.passed).toBe(2);
  });

  it('fails the per-division check when a division has no matches', async () => {
    const { snapshot } = prepared as { snapshot: { matches: MatchRecord[] } };
    const overview = await load({
      snapshot: { ...snapshot, matches: snapshot.matches.filter((entry) => entry.stageId !== STAGE_B) },
    });

    expect(overview?.divisionMatchCounts).toEqual([
      { id: DIVISION_A, name: '男子組', matchCount: 3, byeCount: 1, stageCount: 1, stagesWithMatches: 1 },
      { id: DIVISION_B, name: '女子組', matchCount: 0, byeCount: 0, stageCount: 1, stagesWithMatches: 0 },
    ]);
    expect(overview?.checklist.items[1]).toMatchObject({
      key: 'division-matches',
      ready: false,
      detail: '女子組還沒有賽程（男子組 需出賽 3 場、女子組 0 場）。',
      linkLabel: '前往產生賽程',
    });
    expect(overview?.checklist.ready).toBe(false);
  });

  it('does not count a walkover row as a division having a schedule', async () => {
    const { snapshot } = prepared as { snapshot: { matches: MatchRecord[] } };
    const walkoverOnly = match({
      id: 'walkover', stageId: STAGE_B, matchKey: 'se:r1:m1', teamAId: 'team-3', teamBId: null, courtNo: null, scheduledAt: null,
    });
    const overview = await load({
      snapshot: { ...snapshot, matches: [...snapshot.matches.filter((entry) => entry.stageId !== STAGE_B), walkoverOnly] },
    });

    expect(overview?.divisionMatchCounts[1]).toMatchObject({ matchCount: 0 });
    expect(overview?.checklist.items[1].ready).toBe(false);
  });

  it('fails when no schedule has been generated', async () => {
    const { snapshot } = prepared as { snapshot: object };
    const overview = await load({ snapshot: { ...snapshot, matches: [] } });

    expect(overview?.matchCount).toBe(0);
    expect(overview?.checklist.items[1].ready).toBe(false);
    expect(overview?.checklist.ready).toBe(false);
  });

  it('fails the conflict check and reports the count', async () => {
    mocks.findScheduleConflicts.mockReturnValue([
      { kind: 'court_double_booked', refs: ['a', 'b'], message: '場地重疊' },
    ]);
    const overview = await load();

    expect(overview?.conflictCount).toBe(1);
    expect(overview?.checklist.items[2]).toMatchObject({
      key: 'schedule-conflicts',
      ready: false,
      detail: '有 1 個排程衝突，請先到賽程表調整。',
      linkLabel: '前往賽程表處理',
    });
    expect(overview?.checklist.ready).toBe(false);
  });

  it('blocks matches that overlap despite having different start times', async () => {
    const { findScheduleConflicts } = await vi.importActual<typeof import('@/lib/stages/schedule')>(
      '@/lib/stages/schedule',
    );
    mocks.findScheduleConflicts.mockImplementation(findScheduleConflicts);

    const first = stage('stage-1', DIVISION_A);
    first.config = { ...first.config, time: { mode: 'timed', minutes: 60, bufferMinutes: 0 } };
    const teams = [
      team('team-a', DIVISION_A, 1),
      team('team-b', DIVISION_A, 2),
      team('team-c', DIVISION_A, 3),
      team('team-d', DIVISION_A, 4),
    ];
    const matches = [
      match({ id: 'match-1', stageId: first.id, matchKey: 'rr:g1:r1:m1', groupNo: 1, teamAId: 'team-a', teamBId: 'team-b', scheduledAt: '2026-09-26T09:00:00+08:00' }),
      match({ id: 'match-2', stageId: first.id, matchKey: 'rr:g1:r1:m2', groupNo: 1, teamAId: 'team-c', teamBId: 'team-d', scheduledAt: '2026-09-26T09:30:00+08:00' }),
    ];
    const { snapshot } = prepared as { snapshot: object };
    const overview = await load({ snapshot: { ...snapshot, teams, stages: [first], matches } });

    expect(overview?.conflictCount).toBe(1);
    expect(overview?.checklist.items).toContainEqual(
      expect.objectContaining({ key: 'schedule-conflicts', ready: false }),
    );
    expect(overview?.checklist.ready).toBe(false);
  });

  it('returns null when the owner-scoped preparation snapshot is unavailable', async () => {
    mocks.loadPreparationData.mockResolvedValue(null);

    await expect(loadPublishOverview(TOURNAMENT_ID, OWNER_ID)).resolves.toBeNull();
  });
});
