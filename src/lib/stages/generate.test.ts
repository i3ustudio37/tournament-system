import { describe, expect, it } from 'vitest';

import type { CourtSharing, DrawSnapshot, StageConfig, StageFormat, Team } from '@/lib/engine';
import {
  MINUTES_PER_DAY,
  drawBracketOrder,
  drawGroupDoubleElimination,
  drawGroups,
  drawSwissOrder,
  isWalkover,
  occupancyMinutes,
  swapInSnapshot,
} from '@/lib/engine';

import type { Division, EventSchedule } from '@/lib/divisions/types';
import {
  fixtureCourts,
  fixtureDays,
  fixtureDivisionWith,
  fixtureSchedule,
  type FixtureOptions,
} from '@/lib/divisions/fixtures';

import {
  generateTournamentSchedule,
  type DivisionGenerationInput,
  type GenerationSuccess,
  type GenerationInput,
} from './generate';
import type { RetainedMatch } from './retained-matches';
import { summarizeStoredDivision } from './retained-matches';
import { eventTimestamp } from './mapping';
import { eventMinute } from './schedule';
import type { StageRecord } from './types';
import { isPlaceholderTeamId } from './types';

const SCHEDULE = fixtureSchedule();

/** 一場賽事的場地與比賽日，攤成 `run` 的覆寫。 */
function event(options: FixtureOptions) {
  return { resources: fixtureSchedule(options) };
}

function roster(count: number, prefix = 0): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    // Shaped like a UUID so nothing mistakes it for a placeholder. `prefix`
    // keeps two divisions' rosters disjoint — 隊伍不跨組別。
    id: `${prefix}000000${index}-0000-4000-8000-000000000000`.slice(0, 36),
    name: `隊伍 ${prefix}-${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function stage(
  id: string,
  stageOrder: number,
  name: string,
  format: StageFormat,
  config: Omit<StageConfig, 'format'>,
  divisionId = 'div-1',
): StageRecord {
  return {
    id,
    stageOrder,
    name,
    format,
    config: { format, ...config },
    divisionId,
    status: 'draft',
  };
}

const QUALIFYING = stage('stage-1', 1, '預賽', 'round_robin', {
  pointsToWin: 11,
  groupCount: 3,
  advanceCount: 6,
  time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
});

const FINAL = stage('stage-2', 2, '決賽', 'double_elim', {
  pointsToWin: 13,
  grandFinal: 'reset',
  advanceCount: null,
  time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
});

/** 一個組別的完整賽制，四隊單循環共 6 場：40 分鐘實打 + 10 分鐘換場。 */
const SOLO_ROUND_ROBIN = stage(
  'stage-a',
  1,
  '單一階段',
  'round_robin',
  {
    pointsToWin: 13,
    groupCount: 1,
    advanceCount: null,
    time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
  },
  'div-a',
);

/** 同樣六場，但 45 分鐘實打 + 10 分鐘換場，而且屬於另一個組別。 */
const SOLO_OPEN = stage(
  'stage-b',
  1,
  '單一階段',
  'round_robin',
  {
    pointsToWin: 13,
    groupCount: 1,
    advanceCount: null,
    time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
  },
  'div-b',
);

/**
 * 覆寫的形狀。
 *
 * `stages` / `roster` / `division` 是「這場賽事只有一個組別」那條路的捷徑，因為
 * 絕大多數的問題和組別無關；要真的排兩個組別就直接傳 `divisions`。
 */
interface RunOverrides {
  resources?: EventSchedule;
  drawSnapshots?: Readonly<Record<string, DrawSnapshot>>;
  divisions?: readonly DivisionGenerationInput[];
  division?: Division;
  stages?: readonly StageRecord[];
  roster?: readonly Team[];
  scoredMatches?: readonly { stageId: string; matchKey: string; matchNo: number | null }[];
  existingMatches?: GenerationInput['existingMatches'];
}

function run(overrides: RunOverrides = {}) {
  const resources = overrides.resources ?? SCHEDULE;

  return generateTournamentSchedule({
    tournamentId: 'tournament-1',
    resources,
    existingMatches: overrides.existingMatches,
    ...(overrides.drawSnapshots === undefined ? {} : { drawSnapshots: overrides.drawSnapshots }),
    ...(overrides.scoredMatches === undefined ? {} : { scoredMatches: overrides.scoredMatches }),
    divisions: overrides.divisions ?? [
      {
        division: overrides.division ?? resources.divisions[0],
        stages: overrides.stages ?? [QUALIFYING, FINAL],
        roster: overrides.roster ?? roster(12),
      },
    ],
  });
}

function expectOk(result: ReturnType<typeof run>): GenerationSuccess {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result;
}

/** `[start, end)` in minutes from midnight, for a row that was scheduled. */
function window(scheduledAt: string, occupancy: number): [number, number] {
  const at = new Date(scheduledAt);
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes() + 8 * 60;
  return [minute, minute + occupancy];
}

describe('generateTournamentSchedule', () => {
  it.each([
    ['2026-12-12', '2026-12-13'],
    ['2026-12-12', '2026-12-20'],
    ['2026-12-31', '2027-01-02'],
    ['2028-02-27', '2028-02-29'],
    ['2026-01-01', '2027-01-02'],
  ])('writes a second-day match on %s → %s', (firstDate, secondDate) => {
    const resources = fixtureSchedule({
      courtCount: 1,
      extraDays: [{ date: secondDate, dayOrder: 2, startMinute: 540, endMinute: 1080, breaks: [] }],
    });
    resources.days[0] = { ...resources.days[0], date: firstDate };
    const division = fixtureDivisionWith(resources.days, {
      id: SOLO_ROUND_ROBIN.divisionId, name: '第 2 天組別', divisionOrder: 1, courtNos: [1], dayIndexes: [1],
    });
    const result = expectOk(run({ resources, division, stages: [SOLO_ROUND_ROBIN], roster: roster(2) }));
    expect(result.stages[0].rows.map((row) => [row.scheduled_at, row.court_no, row.match_no]))
      .toEqual([[`${secondDate}T09:00:00+08:00`, 1, 1]]);
    expect(result.divisionSummaries[0]).toMatchObject({
      start: { dayIndex: 1, minute: 540 }, end: { dayIndex: 1, minute: 580 },
    });
  });

  it('keeps 24:00 on the match start date and leaves a match in a gap outside the summary bounds', () => {
    const late = {
      stageId: SOLO_ROUND_ROBIN.id, courtNo: 1, scheduledAt: '2026-12-12T23:20:00+08:00',
    };
    const gap = { ...late, scheduledAt: '2026-12-13T23:59:00+08:00' };
    expect(summarizeStoredDivision(SOLO_ROUND_ROBIN.divisionId, [SOLO_ROUND_ROBIN], [late, gap],
      ['2026-12-12', '2026-12-20'])).toMatchObject({
      matchCount: 2, start: { dayIndex: 0, minute: 1400 }, end: { dayIndex: 0, minute: 1440 },
    });
  });

  it('requests a matching group snapshot for a stage with the new draw settings', () => {
    const configured = stage('draw-groups', 1, '抽籤分組', 'round_robin', {
      pointsToWin: 11,
      groupCount: 3,
      groupMethod: 'random',
      sameUnit: 'separate',
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });
    const missing = run({ stages: [configured] });

    expect(missing).toMatchObject({
      ok: false,
      needsDraw: [{ stageId: 'draw-groups', kind: 'groups', options: {
        method: 'random', sameUnit: 'separate', groupCount: 3,
      } }],
    });

    const entrants = roster(12);
    const snapshot = drawGroups(
      entrants,
      { method: 'random', sameUnit: 'separate', groupCount: 3 },
      () => 0.31,
    );
    const wrongKind = drawBracketOrder(entrants, () => 0.41);
    expect(run({
      stages: [configured],
      roster: entrants,
      drawSnapshots: { [configured.id]: wrongKind },
    })).toMatchObject({ ok: false, needsDraw: [{ stageId: configured.id, kind: 'groups' }] });

    const generated = expectOk(run({
      stages: [configured],
      roster: entrants,
      drawSnapshots: { [configured.id]: snapshot },
    }));
    expect(generated.stages[0].drawSnapshot).toEqual(snapshot);
  });

  it('reuses the adjusted current snapshot when generating a new full schedule', () => {
    const configured = stage('manual-groups', 1, '手動分組', 'round_robin', {
      pointsToWin: 11,
      groupCount: 3,
      groupMethod: 'random',
      sameUnit: 'separate',
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });
    const entrants = roster(12);
    const draw = drawGroups(
      entrants,
      { method: 'random', sameUnit: 'separate', groupCount: 3 },
      () => 0.31,
    );
    const manual = swapInSnapshot(draw, entrants[0].id, entrants[4].id);
    if (manual.kind !== 'groups') throw new Error('expected an adjusted groups snapshot');
    const generated = expectOk(run({
      stages: [configured],
      roster: entrants,
      drawSnapshots: { [configured.id]: manual },
    }));

    expect(generated.stages[0].drawSnapshot).toEqual(manual);
    expect(generated.stages[0].drawSnapshot?.adjusted).toBe(true);
    expect(Object.fromEntries(generated.stages[0].entryRows.map((row) => [row.team_id, row.group_no])))
      .toEqual(Object.fromEntries(manual.groups.flatMap((group, index) =>
        group.map((teamId) => [teamId, index + 1]),
      )));
  });

  it('draws and replays a grouped double-elimination schedule from its persisted snapshot', () => {
    const configured = stage('group-double-elim', 1, '分組雙敗', 'group_double_elim', {
      pointsToWin: 13,
      groupCount: 2,
      groupMethod: 'random',
      sameUnit: 'allow',
      placementRule: 'band',
      placementScope: 4,
      tieMode: 'playoff',
      advanceCount: 4,
      time: { mode: 'timed', minutes: 15, bufferMinutes: 0 },
    });
    const final = stage('group-double-elim-final', 2, '決賽', 'single_elim', {
      pointsToWin: 13,
      placementScope: 2,
      tieMode: 'playoff',
      advanceCount: null,
      time: { mode: 'timed', minutes: 15, bufferMinutes: 0 },
    });
    const entrants = roster(8);
    const stages = [configured, final];
    const missing = run({ stages, roster: entrants });
    expect(missing).toMatchObject({
      ok: false,
      needsDraw: [{
        stageId: configured.id,
        kind: 'group_double_elim',
        options: { method: 'random', sameUnit: 'allow', groupCount: 2 },
      }],
    });

    const snapshot = drawGroupDoubleElimination(entrants, {
      method: 'random',
      sameUnit: 'allow',
      groupCount: 2,
    }, () => 0.37);
    const generated = expectOk(run({
      stages,
      roster: entrants,
      drawSnapshots: { [configured.id]: snapshot },
    }));
    const replay = expectOk(run({
      stages,
      roster: entrants,
      drawSnapshots: { [configured.id]: structuredClone(snapshot) },
    }));

    expect(generated.stages[0].drawSnapshot).toEqual(snapshot);
    expect(replay.stages[0].rows.map((row) => [row.match_key, row.group_no, row.team_a_id, row.team_b_id]))
      .toEqual(generated.stages[0].rows.map((row) => [row.match_key, row.group_no, row.team_a_id, row.team_b_id]));
    expect(generated.stages[0].rows).toHaveLength(10);
    expect(generated.stages[0].rows.every((row) => row.match_key.startsWith(`gde:g${row.group_no}:`))).toBe(true);
    expect(new Set(generated.stages[0].entryRows.map((row) => row.group_no))).toEqual(new Set([1, 2]));
    expect(generated.stages[0].entryRows.map((row) => row.seed_in_stage)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('uses the contract defaults when only one optional group setting is present', () => {
    const configured = stage('partial-draw-settings', 1, '部分新設定', 'round_robin', {
      pointsToWin: 11,
      groupCount: 3,
      groupMethod: 'seed',
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });

    expect(run({ stages: [configured] })).toMatchObject({
      ok: false,
      needsDraw: [{ stageId: configured.id, kind: 'groups', options: {
        method: 'seed', sameUnit: 'separate', groupCount: 3,
      } }],
    });
  });

  it('requests bracket snapshots only in the opted-in snapshot workflow and then uses them', () => {
    const configured = stage('draw-bracket', 1, '淘汰賽抽籤', 'single_elim', {
      pointsToWin: 13,
      placementScope: 2,
      tieMode: 'playoff',
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });
    const entrants = roster(6).map((team, index) => ({
      ...team,
      seed: index < 2 ? index + 1 : null,
    }));

    const legacy = expectOk(run({ stages: [configured], roster: entrants }));
    expect(legacy.stages[0]).not.toHaveProperty('drawSnapshot');
    expect(run({ stages: [configured], roster: entrants, drawSnapshots: {} }))
      .toMatchObject({ ok: false, needsDraw: [{ stageId: 'draw-bracket', kind: 'bracket' }] });

    const snapshot = drawBracketOrder(entrants, () => 0.27);
    const wrongKind = drawGroups(
      entrants,
      { method: 'seed', sameUnit: 'allow', groupCount: 1 },
      () => 0.19,
    );
    expect(run({
      stages: [configured],
      roster: entrants,
      drawSnapshots: { [configured.id]: wrongKind },
    })).toMatchObject({ ok: false, needsDraw: [{ stageId: configured.id, kind: 'bracket' }] });

    const generated = expectOk(run({
      stages: [configured],
      roster: entrants,
      drawSnapshots: { [configured.id]: snapshot },
    }));
    expect(generated.stages[0].drawSnapshot).toEqual(snapshot);
  });

  it('draws qualifying from the roster and the final from placeholders', () => {
    const result = expectOk(run());
    const [qualifying, final] = result.stages;

    expect(qualifying.entrants).toHaveLength(12);
    expect(qualifying.entrants.every((team) => !isPlaceholderTeamId(team.id))).toBe(true);

    expect(final.entrants).toHaveLength(6);
    expect(final.entrants.every((team) => isPlaceholderTeamId(team.id))).toBe(true);
  });

  it('generates a later GDE stage from placeholders without requesting or persisting a draw snapshot', () => {
    const qualifiers = stage('stage-gde', 2, '分組雙敗複賽', 'group_double_elim', {
      pointsToWin: 13,
      groupCount: 2,
      groupMethod: 'seed',
      sameUnit: 'separate',
      pairingRule: 'avoid-v1',
      placementRule: 'band',
      placementScope: 2,
      tieMode: 'playoff',
      advanceCount: 4,
      time: { mode: 'timed', minutes: 20, bufferMinutes: 0 },
    });
    const final = stage('stage-final', 3, '決賽', 'single_elim', {
      pointsToWin: 13,
      placementScope: 2,
      tieMode: 'playoff',
      advanceCount: null,
      time: { mode: 'timed', minutes: 20, bufferMinutes: 0 },
    });

    const generated = expectOk(run({ stages: [QUALIFYING, qualifiers, final], roster: roster(12) }));
    const later = generated.stages.find((entry) => entry.stage.id === qualifiers.id);

    expect(later).toBeDefined();
    expect(later?.entrants).toHaveLength(6);
    expect(later?.entrants.every((team) => isPlaceholderTeamId(team.id))).toBe(true);
    expect(later?.drawSnapshot).toBeUndefined();
    expect(later?.entryRows).toEqual([]);
    expect(later?.rows.every((row) => row.team_a_id === null && row.team_b_id === null)).toBe(true);
    expect(later?.rows.every((row) => row.match_key.startsWith(`gde:g${row.group_no}:`))).toBe(true);
    expect(new Set(later?.rows.map((row) => row.group_no))).toEqual(new Set([1, 2]));

    const rowsPerGroup = [1, 2].map((group) =>
      later?.rows.filter((row) => row.group_no === group).map((row) => row.match_key),
    );
    expect(rowsPerGroup[0]).toHaveLength(rowsPerGroup[1]?.length ?? 0);
  });

  it('splits twelve teams into three groups of six matches each', () => {
    const [qualifying] = expectOk(run()).stages;

    expect(qualifying.rows).toHaveLength(18);
    expect(new Set(qualifying.rows.map((row) => row.group_no))).toEqual(new Set([1, 2, 3]));
  });

  it('writes stage entries for the first stage only', () => {
    const [qualifying, final] = expectOk(run()).stages;

    expect(qualifying.entryRows).toHaveLength(12);
    expect(new Set(qualifying.entryRows.map((row) => row.group_no))).toEqual(new Set([1, 2, 3]));
    expect(final.entryRows).toEqual([]);
  });

  it('marks every estimated time as inexact', () => {
    // Both stages are `ends` / `open`, so no clock time is authoritative.
    for (const entry of expectOk(run()).stages) {
      for (const row of entry.rows) expect(row.exact_time).toBe(false);
    }
  });

  it('marks a timed stage exact', () => {
    const timed = stage('stage-1', 1, '預賽', 'round_robin', {
      pointsToWin: 11,
      groupCount: 3,
      advanceCount: null,
      time: { mode: 'timed', minutes: 40, bufferMinutes: 10 },
    });

    const [only] = expectOk(run({ stages: [timed] })).stages;

    expect(only.rows.every((row) => row.exact_time)).toBe(true);
  });

  it('never books a team on two courts at once', () => {
    const result = expectOk(run());
    const busy = new Map<string, [number, number][]>();

    for (const entry of result.stages) {
      const play = entry.stage.config.time.mode === 'ends' ? 40 : 45;

      for (const row of entry.rows) {
        if (row.scheduled_at == null) continue;

        const span = window(row.scheduled_at, play);

        for (const teamId of [row.team_a_id, row.team_b_id]) {
          if (teamId == null) continue;

          for (const other of busy.get(teamId) ?? []) {
            expect(span[0] < other[1] && other[0] < span[1]).toBe(false);
          }

          busy.set(teamId, [...(busy.get(teamId) ?? []), span]);
        }
      }
    }
  });

  it('never books a court on two matches at once', () => {
    const result = expectOk(run());
    const byCourt = new Map<number, [number, number][]>();

    for (const entry of result.stages) {
      const play = entry.stage.config.time.mode === 'ends' ? 40 : 45;

      for (const row of entry.rows) {
        if (row.scheduled_at == null || row.court_no == null) continue;

        const span = window(row.scheduled_at, play);

        for (const other of byCourt.get(row.court_no) ?? []) {
          expect(span[0] < other[1] && other[0] < span[1]).toBe(false);
        }

        byCourt.set(row.court_no, [...(byCourt.get(row.court_no) ?? []), span]);
      }
    }
  });

  it('starts the final only after qualifying has finished', () => {
    const [qualifying, final] = expectOk(run()).stages;

    const qualifyingEnd = Math.max(
      ...qualifying.rows.flatMap((row) =>
        row.scheduled_at == null ? [] : [window(row.scheduled_at, 40)[1]],
      ),
    );

    const finalStart = Math.min(
      ...final.rows.flatMap((row) =>
        row.scheduled_at == null ? [] : [window(row.scheduled_at, 45)[0]],
      ),
    );

    expect(finalStart).toBeGreaterThanOrEqual(qualifyingEnd);
  });

  it('keeps play out of a lunch break', () => {
    const result = expectOk(
      run(
        event({
          courtCount: 3,
          dayStartMinute: 9 * 60,
          breaks: [{ startMinute: 12 * 60, durationMinutes: 60, label: '午休' }],
        }),
      ),
    );

    for (const entry of result.stages) {
      const play = entry.stage.config.time.mode === 'ends' ? 40 : 45;

      for (const row of entry.rows) {
        if (row.scheduled_at == null) continue;

        const [start, end] = window(row.scheduled_at, play);

        expect(start < 13 * 60 && 12 * 60 < end).toBe(false);
      }
    }
  });

  it('refuses the whole write when matches do not fit in the day', () => {
    // One court and a day that starts at 23:00: there is an hour of play left
    // and dozens of matches to place, so almost nothing can be scheduled. A
    // partial write is the thing to avoid — a row with no court and no time is
    // indistinguishable from a walkover once it is in the table.
    const result = run(event({ courtCount: 1, dayStartMinute: 23 * 60 }));

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(result.error).toContain('排不進比賽時間裡');
    expect(result.error).toContain('已經取消寫入');
    // Both levers are named: capacity, and the length of a single match.
    expect(result.error).toContain('場地數量');
    expect(result.error).toContain('單場時間');
    // 整場賽事一次排，所以排不下的那幾場屬於哪一個組別非說不可——要調的是那個組
    // 別的天數與場地。
    expect(result.error).toContain('「預設組別」');
  });

  it('names the division whose matches did not fit, and only that one', () => {
    // 兩個組別，只有一個排不下：A 組獨佔 1 號場，一整天打得完 6 場（4 隊單循
    // 環，每場 40 分鐘 + 10 分鐘換場，09:00 起算最後一場 13:10 開打）。B 組獨佔
    // 2 號場，但它只有 23:00–24:00 這一小時（覆寫），一場 55 分鐘佔用、45 分鐘
    // 實打，塞得下第一場，第二場 23:55 開打會超過午夜，所以 6 場裡有 5 場排不進
    // 去。
    const days = fixtureDays();
    const courts = fixtureCourts(2);
    const alpha = fixtureDivisionWith(days, {
      id: 'div-a',
      name: 'A 組',
      divisionOrder: 1,
      courtNos: [1],
    });
    const beta: Division = {
      ...fixtureDivisionWith(days, {
        id: 'div-b',
        name: 'B 組',
        divisionOrder: 2,
        courtNos: [2],
      }),
      dayWindows: [{ eventDayId: days[0].id, startMinute: 23 * 60, endMinute: 1440 }],
    };

    const result = run({
      resources: { days, courts, divisions: [alpha, beta] },
      divisions: [
        { division: alpha, stages: [SOLO_ROUND_ROBIN], roster: roster(4, 1) },
        { division: beta, stages: [SOLO_OPEN], roster: roster(4, 2) },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error).toContain('「B 組」有 5 場');
    expect(result.error).not.toContain('A 組');
  });

  it('reserves the conditional second grand final', () => {
    const [, final] = expectOk(run()).stages;
    const reset = final.rows.find((row) => row.match_key === 'de:gf:2');

    expect(reset?.conditional).toBe(true);
    expect(reset?.court_no).not.toBeNull();
  });

  it('gives a walkover a row but no court', () => {
    // Five teams in one elimination bracket leaves byes in round 1.
    const single = stage('stage-1', 1, '決賽', 'single_elim', {
      pointsToWin: 13,
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });

    const [only] = expectOk(run({ stages: [single], roster: roster(5) })).stages;
    const walkoverKeys = only.bracket.matches.filter(isWalkover).map((match) => match.key);

    expect(walkoverKeys.length).toBeGreaterThan(0);

    for (const row of only.rows) {
      const isWalkoverRow = walkoverKeys.includes(row.match_key);

      expect(row.court_no === null).toBe(isWalkoverRow);
      expect(row.scheduled_at === null).toBe(isWalkoverRow);
    }
  });

  it('produces round 1 and reserves later Swiss slots for pairing after results', () => {
    const swiss = stage('stage-1', 1, '瑞士制預賽', 'swiss', {
      pointsToWin: 13,
      roundCount: 4,
      advanceCount: 6,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });

    const result = expectOk(run({ stages: [swiss, FINAL], drawSnapshots: { [swiss.id]: drawSwissOrder(roster(12), () => 0.5) } }));
    const [qualifying] = result.stages;

    expect(qualifying.bracket.matches.every((match) => match.key.startsWith('swiss:r1:'))).toBe(true);
    expect(qualifying.rows.filter((row) => row.round_no > 1).map((row) => row.match_key)).toEqual([
      'swiss:r2:m1', 'swiss:r2:m2', 'swiss:r2:m3', 'swiss:r2:m4', 'swiss:r2:m5', 'swiss:r2:m6',
      'swiss:r3:m1', 'swiss:r3:m2', 'swiss:r3:m3', 'swiss:r3:m4', 'swiss:r3:m5', 'swiss:r3:m6',
      'swiss:r4:m1', 'swiss:r4:m2', 'swiss:r4:m3', 'swiss:r4:m4', 'swiss:r4:m5', 'swiss:r4:m6',
    ]);
    expect(qualifying.pendingRounds).toBe(3);
    expect(result.warnings.join('')).toContain('第 1 輪');
    expect(result.warnings.join('')).toContain('時段已預留');
  });

  it('requests a Swiss draw before generating a new opening round', () => {
    const swiss = stage('swiss', 1, '瑞士制', 'swiss', {
      pointsToWin: 13, roundCount: 3, advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    expect(run({ stages: [swiss], roster: roster(5) })).toMatchObject({
      ok: false, needsDraw: [{ stageId: 'swiss', kind: 'swiss' }],
    });
  });

  it.each([4, 5])('adopts legacy Swiss match sides for a %i-team field', (teamCount) => {
    const swiss = stage('swiss', 1, '瑞士制', 'swiss', {
      pointsToWin: 13, roundCount: 3, advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    const teams = roster(teamCount);
    const [a, b, c, d, e] = teams.map(({ id }) => id);
    const existingMatches = [
      { stageId: swiss.id, roundNo: 1, groupNo: null, matchKey: 'swiss:r1:m2', teamAId: a, teamBId: d },
      { stageId: swiss.id, roundNo: 1, groupNo: null, matchKey: 'swiss:r1:m1', teamAId: c, teamBId: b },
      ...(e === undefined ? [] : [{ stageId: swiss.id, roundNo: 1, groupNo: null, matchKey: 'swiss:r1:m3', teamAId: e, teamBId: null }]),
      { stageId: swiss.id, roundNo: 2, groupNo: null, matchKey: 'swiss:r2:m1', teamAId: null, teamBId: null },
    ];
    const options = { stages: [swiss], roster: teams, existingMatches };
    const result = expectOk(run(options)).stages[0];
    const order = [c, a, b, d, ...(e === undefined ? [] : [e])];
    expect(result.drawSnapshot).toEqual({ version: 1, kind: 'swiss', inputTeamIds: teams.map(({ id }) => id).sort(), order });
    expect(result.rows.filter(({ round_no }) => round_no === 1)
      .map(({ match_key, team_a_id, team_b_id }) => [match_key, team_a_id, team_b_id]))
      .toEqual(existingMatches.filter(({ roundNo }) => roundNo === 1).sort((x, y) => x.matchKey.localeCompare(y.matchKey))
        .map(({ matchKey, teamAId, teamBId }) => [matchKey, teamAId, teamBId]));
    expect(result.entryRows.map(({ team_id, seed_in_stage }) => [team_id, seed_in_stage]))
      .toEqual(order.map((id, index) => [id, index + 1]));
    for (const invalid of [
      { ...options, existingMatches: existingMatches.slice(1) },
      { ...options, existingMatches: existingMatches.slice(-1) },
      { ...options, roster: [{ ...teams[0], id: 'replacement' }, ...teams.slice(1)] },
    ]) expect(run(invalid)).toEqual(expect.objectContaining({ ok: false, error: expect.stringContaining('請先清除') }));
  });

  it('keeps the adjusted Swiss pairs when the saved draw is used again with new seeds and match time', () => {
    const swiss = stage('swiss', 1, '瑞士制', 'swiss', {
      pointsToWin: 13, roundCount: 3, advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    const teams = roster(5);
    const [a, b, c, d, e] = teams.map(({ id }) => id);
    const snapshot = swapInSnapshot(drawSwissOrder(teams, () => 0), a, e);
    const drawSnapshots = { [swiss.id]: snapshot };
    const first = expectOk(run({ stages: [swiss], roster: teams, drawSnapshots })).stages[0];
    const replanned = expectOk(run({
      stages: [{ ...swiss, config: { ...swiss.config, time: { ...swiss.config.time, minutes: 40 } } }],
      roster: teams.map((team, index) => ({ ...team, seed: 5 - index })), drawSnapshots,
    })).stages[0];
    const pairs = (stage: typeof first) => stage.rows.filter(({ round_no }) => round_no === 1)
      .map(({ team_a_id, team_b_id }) => [team_a_id, team_b_id]);
    expect(pairs(first)).toEqual([[e, c], [b, d], [a, null]]);
    expect(pairs(replanned)).toEqual(pairs(first));
    expect(replanned.drawSnapshot).toEqual(snapshot);
    expect(replanned.rows.find(({ round_no }) => round_no === 2)?.scheduled_at)
      .not.toBe(first.rows.find(({ round_no }) => round_no === 2)?.scheduled_at);
  });

  it('generates a later Swiss phase with placeholder entrants and without a draw', () => {
    const swiss = stage('swiss-later', 2, '瑞士複賽', 'swiss', {
      pointsToWin: 13, roundCount: 3, advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    const later = expectOk(run({ stages: [QUALIFYING, swiss] })).stages[1];
    expect(later.drawSnapshot).toBeUndefined();
    expect(later.entryRows).toEqual([]);
    expect(later.rows.filter(({ round_no }) => round_no === 1)).toHaveLength(3);
    expect(later.rows.every(({ team_a_id, team_b_id }) => team_a_id === null && team_b_id === null)).toBe(true);
  });

  it('reserves every Swiss round with numbers for even and odd fields, leaving the odd bye unnumbered', () => {
    const swiss = stage('swiss-numbering', 1, '瑞士制', 'swiss', {
      pointsToWin: 13,
      roundCount: 3,
      advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });

    for (const teamCount of [4, 5]) {
      const teams = roster(teamCount);
      const result = expectOk(run({ stages: [swiss], roster: teams, drawSnapshots: { [swiss.id]: drawSwissOrder(teams, () => 0.5) } }));
      const rows = result.stages[0].rows;
      const reserved = rows.filter((row) => row.round_no > 1);
      const placed = rows.filter((row) => row.match_no !== null);

      expect(reserved).toHaveLength(2 * Math.floor(teamCount / 2));
      expect(reserved.every((row) => row.team_a_id === null && row.team_b_id === null)).toBe(true);
      expect(reserved.every((row) => row.court_no !== null && row.scheduled_at !== null)).toBe(true);
      expect(new Set(placed.map((row) => row.match_no)).size).toBe(placed.length);

      const chronological = [...placed].sort((a, b) => {
        const byTime = Date.parse(a.scheduled_at ?? '') - Date.parse(b.scheduled_at ?? '');
        if (byTime !== 0) return byTime;
        if (a.court_no !== b.court_no) return (a.court_no ?? 0) - (b.court_no ?? 0);
        return a.match_key < b.match_key ? -1 : a.match_key > b.match_key ? 1 : 0;
      });
      expect(chronological.map((row) => row.match_no)).toEqual(
        Array.from({ length: placed.length }, (_unused, index) => index + 1),
      );

      if (teamCount % 2 === 1) {
        const bye = rows.find((row) => row.round_no === 1 && row.match_no === null);
        expect(bye).toMatchObject({ court_no: null, scheduled_at: null, match_no: null });
      }
    }
  });

  it('schedules the next stage after all reserved Swiss slots and numbers the whole event by time', () => {
    const swiss = stage('swiss-before-finals', 1, '瑞士預賽', 'swiss', {
      pointsToWin: 13,
      roundCount: 3,
      advanceCount: 2,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    const final = stage('final-after-swiss', 2, '決賽', 'single_elim', {
      pointsToWin: 13,
      advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    const teams = roster(4);
    const result = expectOk(run({ stages: [swiss, final], roster: teams, drawSnapshots: { [swiss.id]: drawSwissOrder(teams, () => 0.5) } }));
    const swissRows = result.stages[0].rows;
    const finalRows = result.stages[1].rows;
    const reserved = swissRows.filter((row) => row.round_no > 1);
    const lastReservedEnd = Math.max(...reserved.map((row) => Date.parse(row.scheduled_at ?? '') + 35 * 60_000));
    const firstFinalAt = Math.min(...finalRows.map((row) => Date.parse(row.scheduled_at ?? '')));

    expect(firstFinalAt).toBeGreaterThanOrEqual(lastReservedEnd);

    const placed = result.stages.flatMap((entry) => entry.rows)
      .filter((row) => row.match_no !== null);
    const stageOrderByRow = new Map(
      result.stages.flatMap((entry) => entry.rows.map((row) => [row, entry.stage.stageOrder] as const)),
    );
    const byTime = [...placed].sort((a, b) => {
      const byStart = Date.parse(a.scheduled_at ?? '') - Date.parse(b.scheduled_at ?? '');
      if (byStart !== 0) return byStart;
      if (a.court_no !== b.court_no) return (a.court_no ?? 0) - (b.court_no ?? 0);
      const stageOrderDifference = (stageOrderByRow.get(a) ?? 0) - (stageOrderByRow.get(b) ?? 0);
      if (stageOrderDifference !== 0) return stageOrderDifference;
      return a.match_key === b.match_key ? 0 : a.match_key < b.match_key ? -1 : 1;
    });
    expect(byTime.map((row) => row.match_no)).toEqual(
      Array.from({ length: placed.length }, (_unused, index) => index + 1),
    );
  });

  it('keeps the assigned number of a scored match and skips it while renumbering others', () => {
    const swiss = stage('swiss-scored', 1, '瑞士制', 'swiss', {
      pointsToWin: 13,
      roundCount: 3,
      advanceCount: null,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    });
    const result = expectOk(run({
      stages: [swiss],
      roster: roster(4),
      drawSnapshots: { [swiss.id]: drawSwissOrder(roster(4), () => 0.5) },
      scoredMatches: [{ stageId: swiss.id, matchKey: 'swiss:r1:m1', matchNo: 42 }],
    }));
    const rows = result.stages[0].rows;
    const numbered = rows.flatMap((row) => typeof row.match_no === 'number' ? [row.match_no] : []);

    expect(rows.find((row) => row.match_key === 'swiss:r1:m1')?.match_no).toBe(42);
    expect(new Set(numbered).size).toBe(numbered.length);
    expect(numbered.filter((number) => number !== 42).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('schedules each round-robin rematch after its team turnaround', () => {
    const result = expectOk(run({ stages: [SOLO_ROUND_ROBIN], roster: roster(4) }));
    const snapshot = result.stages[0].rows.map(({ match_key, court_no, scheduled_at }) => ({
      match_key,
      court_no,
      scheduled_at,
    }));

    expect(snapshot).toMatchInlineSnapshot(`
      [
        {
          "court_no": 1,
          "match_key": "rr:g1:r1:m1",
          "scheduled_at": "2026-08-15T09:00:00+08:00",
        },
        {
          "court_no": 2,
          "match_key": "rr:g1:r1:m2",
          "scheduled_at": "2026-08-15T09:00:00+08:00",
        },
        {
          "court_no": 3,
          "match_key": "rr:g1:r2:m1",
          "scheduled_at": "2026-08-15T09:50:00+08:00",
        },
        {
          "court_no": 1,
          "match_key": "rr:g1:r2:m2",
          "scheduled_at": "2026-08-15T09:50:00+08:00",
        },
        {
          "court_no": 2,
          "match_key": "rr:g1:r3:m1",
          "scheduled_at": "2026-08-15T10:40:00+08:00",
        },
        {
          "court_no": 1,
          "match_key": "rr:g1:r3:m2",
          "scheduled_at": "2026-08-15T10:40:00+08:00",
        },
      ]
    `);
  });

  it('refuses to invent a calendar', () => {
    // 取代了以前那條「賽事沒有填 event_date」：比賽日現在是真的資料列，而引擎的
    // 時間原點就是第一天的午夜，所以沒有比賽日等於沒有原點可以換算。
    const result = run({ resources: { ...SCHEDULE, days: [] } });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('比賽日');
  });

  it('refuses when there is not even a division', () => {
    const result = run({ divisions: [] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('組別');
  });

  it('refuses a division that has not been given any days', () => {
    const noDays = { ...SCHEDULE.divisions[0], dayIndexes: [], dayWindows: [] };
    const result = run({ division: noDays });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('預設組別');
    expect(result.error).toContain('哪幾天');
  });

  it('refuses a division that has not been given any courts', () => {
    const result = run({ division: { ...SCHEDULE.divisions[0], courtNos: [] } });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('預設組別');
    expect(result.error).toContain('場地');
  });

  it('refuses a division whose courts are all outside the pool', () => {
    // 場地池只有 1–3 號場。列著 7 號場的組別不是「排不下」——加幾天都沒有用，
    // 所以它要在排程之前就被擋下來，而不是掉進「有 N 場排不進比賽時間裡」。
    const result = run({ division: { ...SCHEDULE.divisions[0], courtNos: [7] } });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('場地');
    expect(result.error).not.toContain('排不進');
  });

  it('refuses when nothing has been configured', () => {
    const result = run({ stages: [] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // 階段是組別的，所以說不出東西的時候也要說是哪一組沒有階段。
    expect(result.error).toContain('預設組別');
  });

  it('refuses a stage config that has drifted out of range', () => {
    const broken = stage('stage-1', 1, '預賽', 'round_robin', {
      pointsToWin: 11,
      groupCount: 9,
      advanceCount: 6,
      time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
    });

    const result = run({ stages: [broken, FINAL] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('分組數量');
  });

  it('names the division a broken stage belongs to', () => {
    // 兩個組別都可以有一個叫「預賽」的第 1 階段——`stage_order` 的唯一性是組別內
    // 的。所以只說「『預賽』的設定有問題」會讓主辦方去翻錯的那一組。
    const broken = stage(
      'stage-b',
      1,
      '預賽',
      'round_robin',
      {
        pointsToWin: 11,
        groupCount: 9,
        advanceCount: null,
        time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      },
      'div-b',
    );

    const days = fixtureDays();
    const courts = fixtureCourts(2);
    const alpha = fixtureDivisionWith(days, {
      id: 'div-a',
      name: 'A 組',
      divisionOrder: 1,
      courtNos: [1, 2],
    });
    const beta = fixtureDivisionWith(days, {
      id: 'div-b',
      name: 'B 組',
      divisionOrder: 2,
      courtNos: [1, 2],
    });

    const result = run({
      resources: { days, courts, divisions: [alpha, beta] },
      divisions: [
        { division: alpha, stages: [SOLO_ROUND_ROBIN], roster: roster(4, 1) },
        { division: beta, stages: [broken], roster: roster(4, 2) },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('「B 組」');
    expect(result.error).toContain('分組數量');
  });

  it('refuses when the previous stage never said how many advance', () => {
    const noAdvance = stage('stage-1', 1, '預賽', 'round_robin', {
      pointsToWin: 11,
      groupCount: 3,
      advanceCount: null,
      time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
    });

    const result = run({ stages: [noAdvance, FINAL] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('晉級隊伍數');
  });

  it('refuses a field too small to play', () => {
    const result = run({ roster: roster(1), stages: [QUALIFYING] });

    expect(result.ok).toBe(false);
  });

  it('is deterministic: the same inputs give the same keys', () => {
    const first = expectOk(run());
    const second = expectOk(run());

    expect(second.stages.map((entry) => entry.rows.map((row) => row.match_key))).toEqual(
      first.stages.map((entry) => entry.rows.map((row) => row.match_key)),
    );
    expect(second.stages.map((entry) => entry.rows.map((row) => row.scheduled_at))).toEqual(
      first.stages.map((entry) => entry.rows.map((row) => row.scheduled_at)),
    );
  });
});

// ---------------------------------------------------------------------------
// 整場賽事一次排：共用場地才是這件事存在的理由
// ---------------------------------------------------------------------------

describe('generateTournamentSchedule across divisions', () => {
  /**
   * 三面場地，A 組拿 1、2 號，B 組拿 2、3 號——2 號場是兩組共用的那一面。
   *
   * 刻意重疊而不是各分各的：兩個組別各用各的場地時，一個組別一個組別分開排也不
   * 會出事，那種佈局測不出任何東西。
   */
  function twoDivisions() {
    const days = fixtureDays();
    const courts = fixtureCourts(3);
    const alpha = fixtureDivisionWith(days, {
      id: 'div-a',
      name: 'A 組',
      divisionOrder: 1,
      courtNos: [1, 2],
    });
    const beta = fixtureDivisionWith(days, {
      id: 'div-b',
      name: 'B 組',
      divisionOrder: 2,
      courtNos: [2, 3],
    });

    return {
      resources: { days, courts, divisions: [alpha, beta] },
      divisions: [
        { division: alpha, stages: [SOLO_ROUND_ROBIN], roster: roster(4, 1) },
        { division: beta, stages: [SOLO_OPEN], roster: roster(4, 2) },
      ],
    };
  }

  /** 一個階段的比賽佔住場地多久（含換場緩衝）。 */
  const OCCUPANCY = new Map([
    ['stage-a', 5 * 8 + 10],
    ['stage-b', 45 + 10],
  ]);

  /** 實際比賽時間，也就是隊伍真正走不開的那一段。 */
  const PLAY = new Map([
    ['stage-a', 5 * 8],
    ['stage-b', 45],
  ]);

  function placedRows(result: GenerationSuccess) {
    return result.stages.flatMap((entry) =>
      entry.rows.map((row) => ({
        stageId: entry.stage.id,
        court: row.court_no ?? null,
        start: row.scheduled_at == null ? null : window(row.scheduled_at, 0)[0],
        teams: [row.team_a_id, row.team_b_id].filter((id): id is string => id != null),
      })),
    );
  }

  it('gives both divisions a full schedule in one pass', () => {
    const result = expectOk(run(twoDivisions()));

    // 四隊單循環 = 6 場，兩個組別各一個階段。
    expect(result.stages.map((entry) => entry.rows.length)).toEqual([6, 6]);
    expect(placedRows(result).every((row) => row.court !== null && row.start !== null)).toBe(true);
  });

  it('opens both divisions at 09:00 instead of running them one after the other', () => {
    const rows = placedRows(expectOk(run(twoDivisions())));

    // 一個組別排完再排下一個的話，B 組的第一場會落在 A 組打完之後；整場一起排
    // 的時候，兩邊都在場館開門那一刻開打——A 組用 1 號場，B 組用 3 號場。
    for (const stageId of ['stage-a', 'stage-b']) {
      const starts = rows.filter((row) => row.stageId === stageId).map((row) => row.start);

      expect(Math.min(...(starts as number[]))).toBe(9 * 60);
    }
  });

  it('lets the two divisions take turns on the court they share', () => {
    const rows = placedRows(expectOk(run(twoDivisions())));
    const onCourtTwo = new Set(
      rows.filter((row) => row.court === 2).map((row) => row.stageId),
    );

    expect(onCourtTwo).toEqual(new Set(['stage-a', 'stage-b']));
  });

  it('never books one court for two divisions at once', () => {
    const rows = placedRows(expectOk(run(twoDivisions())));
    const byCourt = new Map<number, [number, number][]>();

    for (const row of rows) {
      if (row.court === null || row.start === null) continue;

      // 場地佔用含換場緩衝：緩衝是給場地整理用的，那段時間場地一樣不能給別人。
      const span: [number, number] = [row.start, row.start + OCCUPANCY.get(row.stageId)!];

      for (const other of byCourt.get(row.court) ?? []) {
        expect(span[0] < other[1] && other[0] < span[1]).toBe(false);
      }

      byCourt.set(row.court, [...(byCourt.get(row.court) ?? []), span]);
    }

    // 共用的那一面場地真的排了東西，否則上面的迴圈什麼都沒有檢查到。
    expect((byCourt.get(2) ?? []).length).toBeGreaterThan(1);
  });

  it('never books a team on two courts at once, whichever division they are in', () => {
    const rows = placedRows(expectOk(run(twoDivisions())));
    const busy = new Map<string, [number, number][]>();

    for (const row of rows) {
      if (row.start === null) continue;

      const span: [number, number] = [row.start, row.start + PLAY.get(row.stageId)!];

      for (const teamId of row.teams) {
        for (const other of busy.get(teamId) ?? []) {
          expect(span[0] < other[1] && other[0] < span[1]).toBe(false);
        }

        busy.set(teamId, [...(busy.get(teamId) ?? []), span]);
      }
    }

    expect(busy.size).toBe(8);
  });

  it('is deterministic however the divisions are handed over', () => {
    const forwards = expectOk(run(twoDivisions()));
    const input = twoDivisions();
    const backwards = expectOk(
      run({ resources: input.resources, divisions: [...input.divisions].reverse() }),
    );

    // 順序由 `division_order` 決定，不由陣列順序決定。
    const shape = (result: GenerationSuccess) =>
      [...placedRows(result)].sort((x, y) => (x.stageId < y.stageId ? -1 : 1));

    expect(shape(backwards)).toEqual(shape(forwards));
  });

  it('covers a three-day handoff in the local generation integration scenario', () => {
    // Three bounded days make the shared-court handoff visible: B starts at 08:00 on
    // day 1 using 3–6, A starts at 09:00, and C has a shorter day-2 window while
    // sharing 1–2 with A across the remaining calendar.
    const dayStart = 8 * 60;
    const dayEnd = 12 * 60;
    const days = fixtureDays({
      dayStartMinute: dayStart,
      dayEndMinute: dayEnd,
      extraDays: [
        {
          date: '2026-08-16',
          dayOrder: 2,
          startMinute: dayStart,
          endMinute: dayEnd,
          breaks: [],
        },
        {
          date: '2026-08-17',
          dayOrder: 3,
          startMinute: dayStart,
          endMinute: dayEnd,
          breaks: [],
        },
      ],
    });
    const courts = fixtureCourts(6);
    const alphaBase = fixtureDivisionWith(days, {
      id: 'div-a',
      name: 'A 組',
      divisionOrder: 1,
      courtNos: [1, 2],
    });
    const alpha: Division = {
      ...alphaBase,
      dayWindows: alphaBase.dayWindows.map((entry) =>
        entry.eventDayId === days[0].id ? { ...entry, startMinute: 9 * 60 } : entry,
      ),
    };
    const betaBase = fixtureDivisionWith(days, {
      id: 'div-b',
      name: 'B 組',
      divisionOrder: 2,
      courtNos: [3, 4, 5, 6],
      dayIndexes: [0],
    });
    const beta: Division = {
      ...betaBase,
      dayWindows: [{ eventDayId: days[0].id, startMinute: 8 * 60, endMinute: dayEnd }],
    };
    const gammaBase = fixtureDivisionWith(days, {
      id: 'div-c',
      name: 'C 組',
      divisionOrder: 3,
      courtNos: [1, 2],
      dayIndexes: [1, 2],
    });
    const gamma: Division = {
      ...gammaBase,
      dayWindows: gammaBase.dayWindows.map((entry) =>
        entry.eventDayId === days[1].id ? { ...entry, endMinute: 11 * 60 } : entry,
      ),
    };
    const singleStage = (id: string, divisionId: string) =>
      stage(
        id,
        1,
        '單一階段',
        'round_robin',
        {
          pointsToWin: 13,
          groupCount: 1,
          advanceCount: null,
          time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
        },
        divisionId,
      );

    const result = expectOk(
      run({
        resources: { days, courts, divisions: [alpha, beta, gamma] },
        divisions: [
          { division: alpha, stages: [singleStage('stage-a-three-day', alpha.id)], roster: roster(5, 1) },
          { division: beta, stages: [singleStage('stage-b-three-day', beta.id)], roster: roster(4, 2) },
          { division: gamma, stages: [singleStage('stage-c-three-day', gamma.id)], roster: roster(4, 3) },
        ],
      }),
    );

    const rowsByDivision = new Map(
      result.stages.map((entry) => [entry.stage.divisionId, entry.rows] as const),
    );
    const rowsFor = (divisionId: string) => rowsByDivision.get(divisionId) ?? [];
    const alphaRows = rowsFor(alpha.id);
    const betaRows = rowsFor(beta.id);
    const gammaRows = rowsFor(gamma.id);
    const placedRows = result.stages.flatMap((entry) =>
      entry.rows.filter(
        (row): row is typeof row & { scheduled_at: string; court_no: number } =>
          row.scheduled_at !== null && row.court_no !== null,
      ),
    );

    // A 5-team round robin emits 10 matches; B and C each emit 6. A successful
    // generation has no unplaced match and every emitted match is scheduled.
    expect(alphaRows).toHaveLength(10);
    expect(betaRows).toHaveLength(6);
    expect(gammaRows).toHaveLength(6);
    expect(placedRows).toHaveLength(22);

    const dates = new Set(placedRows.map((row) => row.scheduled_at.slice(0, 10)));
    expect(dates).toEqual(new Set(days.map((day) => day.date)));

    const alphaDates = new Set(alphaRows.map((row) => row.scheduled_at?.slice(0, 10)));
    expect(alphaRows.every((row) => row.court_no != null && (row.court_no === 1 || row.court_no === 2))).toBe(
      true,
    );
    expect([...alphaDates].every((date) => days.some((day) => day.date === date))).toBe(true);

    const betaDates = new Set(betaRows.map((row) => row.scheduled_at?.slice(0, 10)));
    expect(betaRows.every((row) => row.court_no != null && row.court_no >= 3 && row.court_no <= 6)).toBe(
      true,
    );
    expect(betaDates).toEqual(new Set([days[0].date]));
    expect(betaRows.every((row) => row.scheduled_at != null && window(row.scheduled_at, 0)[0] >= 8 * 60)).toBe(
      true,
    );

    const gammaDates = new Set(gammaRows.map((row) => row.scheduled_at?.slice(0, 10)));
    expect(gammaRows.every((row) => row.court_no != null && (row.court_no === 1 || row.court_no === 2))).toBe(
      true,
    );
    expect(gammaDates).toEqual(new Set(days.slice(1).map((day) => day.date)));

    const occupancyByStage = new Map(
      result.stages.map((entry) => [entry.stage.id, occupancyMinutes(entry.stage.config.time)]),
    );
    const byCourt = new Map<number, [number, number][]>();

    for (const entry of result.stages) {
      const occupancy = occupancyByStage.get(entry.stage.id)!;

      for (const row of entry.rows) {
        if (row.scheduled_at == null || row.court_no == null) continue;

        const start =
          days.findIndex((day) => day.date === row.scheduled_at?.slice(0, 10)) * MINUTES_PER_DAY +
          window(row.scheduled_at, 0)[0];
        const span: [number, number] = [start, start + occupancy];

        for (const other of byCourt.get(row.court_no) ?? []) {
          expect(span[0] < other[1] && other[0] < span[1]).toBe(false);
        }

        byCourt.set(row.court_no, [...(byCourt.get(row.court_no) ?? []), span]);
      }
    }
  });
});

describe('a ranking-only stage that sends every team on', () => {
  it('schedules the next stage for the whole field', () => {
    const rankAll = stage('stage-1', 1, '排名賽', 'round_robin', {
      pointsToWin: 13,
      groupCount: 1,
      advanceCount: 4,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });
    const final = stage('stage-2', 2, '決賽', 'single_elim', {
      pointsToWin: 13,
      placementScope: 4,
      tieMode: 'playoff',
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    });
    const result = expectOk(run({ stages: [rankAll, final], roster: roster(4) }));
    const counts = Object.fromEntries(result.stages.map((entry) => [entry.stage.id, entry.rows.length]));
    expect(counts['stage-1']).toBe(6);
    expect(counts['stage-2']).toBeGreaterThanOrEqual(3);
  });
});

// ---------------------------------------------------------------------------
// 分批產生：targetDivisionIds、retainedMatches、場次號依時間全部重編（#43）
// ---------------------------------------------------------------------------

describe('generateTournamentSchedule in batches', () => {
  const OPEN = { mode: 'timed', minutes: 40, bufferMinutes: 10 } as const;
  const OCCUPANCY = 50;
  const EVENT_DATE = fixtureSchedule().days[0].date;

  /** 三個組別共用 1～2 號場；C 組的名單可以給空（未就緒）。 */
  function event(rosterOfC = 4) {
    const days = fixtureDays({ dayStartMinute: 9 * 60, dayEndMinute: 24 * 60 });
    const courts = fixtureCourts(2);
    const make = (id: string, order: number) =>
      fixtureDivisionWith(days, { id, name: `${id} 組`, divisionOrder: order, courtNos: [1, 2] });
    const a = make('div-a', 1);
    const b = make('div-b', 2);
    const c = make('div-c', 3);
    const rr = (id: string, divisionId: string) =>
      stage(id, 1, '預賽', 'round_robin', { pointsToWin: 13, groupCount: 1, advanceCount: null, time: OPEN }, divisionId);

    return {
      resources: { days, courts, divisions: [a, b, c] },
      entries: [
        { division: a, stages: [rr('sa', 'div-a')], roster: roster(4, 1) },
        { division: b, stages: [rr('sb', 'div-b')], roster: roster(4, 2) },
        { division: c, stages: [rr('sc', 'div-c')], roster: roster(rosterOfC, 3) },
      ] satisfies DivisionGenerationInput[],
    };
  }

  /** 把一次產生的結果當成「已經寫進資料庫的場次」讀回來。 */
  function stored(
    result: GenerationSuccess,
    options: { onlyDivision?: string; mutate?: (match: RetainedMatch) => RetainedMatch } = {},
  ): RetainedMatch[] {
    const stages = new Map(result.stages.map((entry) => [entry.stage.id, entry.stage]));

    return result.stages.flatMap((entry) => entry.rows.flatMap((row): RetainedMatch[] => {
      if (options.onlyDivision !== undefined && row.division_id !== options.onlyDivision) return [];
      const base: RetainedMatch = {
        id: `match:${entry.stage.id}:${row.match_key}`,
        divisionId: String(row.division_id),
        stageId: entry.stage.id,
        stageOrder: stages.get(entry.stage.id)!.stageOrder,
        matchKey: row.match_key,
        matchNo: row.match_no ?? null,
        courtNo: row.court_no ?? null,
        scheduledAt: row.scheduled_at ?? null,
        startMinute: row.scheduled_at == null ? null : eventMinute(row.scheduled_at, EVENT_DATE),
        occupancyMinutes: OCCUPANCY,
        playMinutes: 40,
        teamIds: [row.team_a_id, row.team_b_id].filter((id): id is string => id != null),
        renumberable: row.court_no != null && row.scheduled_at != null,
      };

      return [options.mutate === undefined ? base : options.mutate(base)];
    }));
  }

  function generate(
    entries: readonly DivisionGenerationInput[],
    extra: Partial<Parameters<typeof generateTournamentSchedule>[0]> = {},
  ) {
    return generateTournamentSchedule({
      tournamentId: 'tournament-1',
      resources: event().resources,
      divisions: entries,
      drawSnapshots: {},
      ...extra,
    });
  }

  const spans = (rows: readonly { courtNo: number | null; startMinute: number | null }[]) =>
    rows.flatMap((row) => row.courtNo === null || row.startMinute === null
      ? []
      : [{ court: row.courtNo, start: row.startMinute, end: row.startMinute + OCCUPANCY }]);

  function newRows(result: GenerationSuccess) {
    return result.stages.flatMap((entry) => entry.rows).map((row) => ({
      courtNo: row.court_no ?? null,
      startMinute: row.scheduled_at == null ? null : eventMinute(row.scheduled_at, EVENT_DATE),
      matchNo: row.match_no ?? null,
      matchKey: row.match_key,
      stageId: row.stage_id,
    }));
  }

  it('generates only the target divisions and ignores the others entirely', () => {
    const { entries } = event(0);
    const result = expectOk(generate(entries, { targetDivisionIds: ['div-a', 'div-b'] }));

    expect(result.stages.map((entry) => entry.stage.id)).toEqual(['sa', 'sb']);
    expect(result.divisionSummaries.map((entry) => entry.divisionId)).toEqual(['div-a', 'div-b']);
    // 沒有隊伍的 C 組不擋目標組別；不傳 target 才會被它擋住。
    expect(generate(entries).ok).toBe(false);
  });

  it('refuses a target division that is not in the event', () => {
    const { entries } = event();
    const result = generate(entries, { targetDivisionIds: ['div-a', 'ghost'] });

    expect(result.ok).toBe(false);
    expect(generate(entries, { targetDivisionIds: [] }).ok).toBe(false);
  });

  it('asks for draws of the target divisions only', () => {
    const { entries } = event();
    const knockout = (id: string, divisionId: string) =>
      stage(id, 1, '淘汰', 'single_elim', {
        pointsToWin: 13, advanceCount: null, placementScope: 4, tieMode: 'playoff', time: OPEN,
      }, divisionId);
    const withKnockouts = entries.map((entry) => ({
      ...entry,
      stages: [knockout(`k-${entry.division.id}`, entry.division.id)],
    }));
    const result = generate(withKnockouts, { targetDivisionIds: ['div-b'] });

    expect(result.ok).toBe(false);
    expect(!result.ok && 'needsDraw' in result ? result.needsDraw.map((request) => request.stageId) : [])
      .toEqual(['k-div-b']);
  });

  // 共用場地排法（#44）：設定由 `resources.courtSharing` 一路帶到引擎。
  const withSharing = (courtSharing: CourtSharing | undefined) => ({ ...event().resources, courtSharing });
  const firstStartOf = (result: GenerationSuccess, stageId: string) =>
    Math.min(...newRows(result).filter((row) => row.stageId === stageId).map((row) => row.startMinute!));

  it('#44: sequential is the old behaviour; alternate lets B start before A has finished', () => {
    const { entries } = event();
    const plain = expectOk(generate(entries));
    const sequential = expectOk(generate(entries, { resources: withSharing({ mode: 'sequential', fillIdleCourts: true }) }));
    const alternate = expectOk(generate(entries, { resources: withSharing({ mode: 'alternate', fillIdleCourts: true }) }));

    expect(sequential.stages.map((entry) => entry.rows)).toEqual(plain.stages.map((entry) => entry.rows));
    expect(firstStartOf(alternate, 'sb')).toBeLessThan(firstStartOf(plain, 'sb'));
  });

  it('#44: a batch does not alternate with divisions generated earlier — it only fills gaps', () => {
    const { entries } = event();
    const retained = stored(expectOk(generate(entries.slice(0, 1))));
    const rowsWith = (courtSharing: CourtSharing) => newRows(expectOk(generate(entries, {
      resources: withSharing(courtSharing),
      targetDivisionIds: ['div-b'],
      retainedMatches: retained,
    })));

    expect(rowsWith({ mode: 'alternate', fillIdleCourts: true })).toEqual(
      rowsWith({ mode: 'sequential', fillIdleCourts: true }),
    );
    expect(rowsWith({ mode: 'alternate', fillIdleCourts: false })).toEqual(
      rowsWith({ mode: 'sequential', fillIdleCourts: true }),
    );
  });

  it('is the old behaviour when retainedMatches is an empty list', () => {
    const { entries } = event();
    const plain = expectOk(generate(entries));
    const empty = expectOk(generate(entries, { retainedMatches: [] }));

    expect(empty.stages.map((entry) => entry.rows)).toEqual(plain.stages.map((entry) => entry.rows));
    expect(empty.renumber).toEqual([]);
    expect(plain.renumber).toEqual([]);
  });

  it('fills the gaps between retained matches and never overlaps them', () => {
    const { entries } = event();
    const first = expectOk(generate(entries.slice(0, 1)));
    // A 組的場次之間人為留出空檔：第 3 批（10:40 開始）之後的場次往後挪 120 分鐘。
    const retained = stored(first).map((match): RetainedMatch => {
      if (match.startMinute === null || match.startMinute < 9 * 60 + 100) return match;
      const startMinute = match.startMinute + 120;

      return { ...match, startMinute, scheduledAt: eventTimestamp(EVENT_DATE, startMinute) };
    });
    const result = expectOk(generate(entries, {
      targetDivisionIds: ['div-b'],
      retainedMatches: retained,
    }));
    const occupied = spans(retained);
    const placed = spans(newRows(result).map((row) => ({ courtNo: row.courtNo, startMinute: row.startMinute })));

    expect(placed.length).toBeGreaterThan(0);
    for (const next of placed) {
      for (const old of occupied) {
        expect(next.court === old.court && next.start < old.end && old.start < next.end).toBe(false);
      }
    }
    // 補空檔：A 組在 10:40–12:40 之間沒有場次，B 組從 10:40 起用到那段空檔，而不是排在
    // A 組最後一場（12:40 開始）之後。
    expect(Math.min(...placed.map((span) => span.start))).toBe(9 * 60 + 100);
    expect(Math.min(...placed.map((span) => span.start))).toBeLessThan(
      Math.max(...occupied.map((span) => span.start)),
    );
  });

  it('fills a single division on the second calendar day around a retained division', () => {
    const { resources, entries } = event();
    resources.days.push({
      id: 'day-2', date: '2026-08-23', dayOrder: 2, startMinute: 540, endMinute: 1080, breaks: [],
    });
    const secondDayEntries = entries.slice(0, 2).map((entry) => ({
      ...entry,
      division: { ...entry.division, dayIndexes: [1], dayWindows: [{ eventDayId: 'day-2', startMinute: null, endMinute: null }] },
    }));
    const first = expectOk(generate(secondDayEntries.slice(0, 1), { resources }));
    const retained = stored(first);
    const filled = expectOk(generate(secondDayEntries, {
      resources, targetDivisionIds: ['div-b'], retainedMatches: retained,
    }));
    expect(retained).toHaveLength(6);
    expect(filled.stages.map((entry) => entry.stage.divisionId)).toEqual(['div-b']);
    const placed = newRows(filled);
    expect(placed).toHaveLength(6);
    expect(placed.every((row) => row.startMinute! >= 8 * 1440 + 540)).toBe(true);
    const occupied = spans(retained);
    for (const next of spans(placed)) {
      expect(occupied.some((old) => old.court === next.court && next.start < old.end && old.start < next.end)).toBe(false);
    }
  });

  it('numbers target rows and renumberable retained rows together by time', () => {
    const { entries } = event();
    const first = expectOk(generate(entries.slice(0, 1)));
    const retained = stored(first);
    const result = expectOk(generate(entries, {
      targetDivisionIds: ['div-b'],
      retainedMatches: retained,
    }));
    const target = newRows(result).filter((row) => row.matchNo !== null);
    const everything = [
      ...target.map((row) => ({ start: row.startMinute!, court: row.courtNo!, no: row.matchNo!, own: 'b' })),
      ...result.renumber.map((entry) => {
        const match = retained.find((candidate) => candidate.id === entry.matchId)!;
        return { start: match.startMinute!, court: match.courtNo!, no: entry.matchNo, own: 'a' };
      }),
    ].sort((x, y) => x.no - y.no);

    // 全部 12 場（兩組各 6 場）連號 1..12、沒有空號，而且號碼依時間→場地遞增。
    expect(everything.map((entry) => entry.no)).toEqual(Array.from({ length: 12 }, (_u, i) => i + 1));
    for (let index = 1; index < everything.length; index += 1) {
      const before = everything[index - 1];
      const after = everything[index];
      expect(before.start < after.start || (before.start === after.start && before.court <= after.court)).toBe(true);
    }
    // 清單涵蓋保留組別的每一場可改號場次。
    expect(result.renumber).toHaveLength(retained.filter((match) => match.renumberable).length);
    expect(new Set(result.renumber.map((entry) => entry.matchId)).size).toBe(result.renumber.length);
  });

  it('keeps a non-renumberable retained number and numbers around it', () => {
    const { entries } = event();
    const first = expectOk(generate(entries.slice(0, 1)));
    // A 組第一場已開始：不可改號，號碼 3；有場地沒時間的半排列：不可改號，號碼 9。
    const retained = stored(first).map((match, index): RetainedMatch => {
      if (index === 0) return { ...match, renumberable: false, matchNo: 3 };
      if (index === 1) {
        return { ...match, renumberable: false, matchNo: 9, scheduledAt: null, startMinute: null };
      }
      return match;
    });
    const result = expectOk(generate(entries, {
      targetDivisionIds: ['div-b'],
      retainedMatches: retained,
    }));
    const numbers = [
      ...newRows(result).flatMap((row) => row.matchNo === null ? [] : [row.matchNo]),
      ...result.renumber.map((entry) => entry.matchNo),
    ];

    expect(numbers).not.toContain(3);
    expect(numbers).not.toContain(9);
    expect(new Set(numbers).size).toBe(numbers.length);
    // 10 場要編（B 6 場 + A 4 場可改號）：跳過 3 與 9 之後是 1,2,4,5,6,7,8,10,11,12。
    expect([...numbers].sort((x, y) => x - y)).toEqual([1, 2, 4, 5, 6, 7, 8, 10, 11, 12]);
    // 半排列沒有開始時間，不佔場地：不影響 B 組的排程。
    expect(result.renumber.some((entry) => entry.matchId === retained[0].id)).toBe(false);
    expect(result.renumber.some((entry) => entry.matchId === retained[1].id)).toBe(false);
  });

  it('adjusting A while B is generated and C is not ready leaves B untouched', () => {
    const { entries } = event(0);
    const both = expectOk(generate(entries.slice(0, 2)));
    const retainedB = stored(both, { onlyDivision: 'div-b' });
    const result = expectOk(generate(entries, {
      targetDivisionIds: ['div-a'],
      retainedMatches: retainedB,
    }));

    // 只輸出 A；B 的時間與場地是保留場次，輸出裡沒有它。C 沒有隊伍也不擋。
    expect(result.stages.map((entry) => entry.stage.id)).toEqual(['sa']);
    const placedA = spans(newRows(result).map((row) => ({ courtNo: row.courtNo, startMinute: row.startMinute })));
    for (const next of placedA) {
      for (const old of spans(retainedB)) {
        expect(next.court === old.court && next.start < old.end && old.start < next.end).toBe(false);
      }
    }
    // B 的場次號依時間重編，清單涵蓋 B 的每一場。
    expect(result.renumber).toHaveLength(retainedB.length);
  });
});
