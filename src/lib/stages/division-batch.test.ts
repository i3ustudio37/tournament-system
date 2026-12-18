import { describe, expect, it } from 'vitest';

import { threeDivisionEvent } from './trial-fixtures';
import { seededRng } from './trial';
import { generateTournamentSchedule, type GeneratedStage } from './generate';
import { buildGenerateReadiness, planTrial } from './generate-readiness';
import {
  planDivisionBatch,
  RENUMBER_NOTICE,
  RETAINED_NO_YIELD_NOTE,
  type BatchPlan,
} from './division-batch';
import { generateBarModel } from './generation-status';
import { eventTimestamp } from './mapping';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

type Event = ReturnType<typeof threeDivisionEvent>;

function teamsOf(event: Event, only?: readonly string[]) {
  return event.divisions
    .filter((entry) => only === undefined || only.includes(entry.division.id))
    .flatMap((entry) => entry.roster.map((team) => ({ ...team, divisionId: entry.division.id })));
}

function plan(
  event: Event,
  mode: 'ready' | 'all',
  matches: ScoredMatchRecord[] = [],
  options: { teams?: ReturnType<typeof teamsOf>; stages?: StageRecord[] } = {},
): BatchPlan {
  return planDivisionBatch({
    mode,
    tournamentId: 'tournament-1',
    schedule: event.schedule,
    teams: options.teams ?? teamsOf(event),
    stages: options.stages ?? event.stages,
    matches,
    drawSnapshots: {},
    rng: () => seededRng('batch'),
  });
}

function expectPlan(result: BatchPlan) {
  if (!result.ok) throw new Error(result.error);
  return result;
}

/** The rows of a generation, read back as stored matches (what the database would hold). */
function stored(generated: readonly GeneratedStage[]): ScoredMatchRecord[] {
  return generated.flatMap((entry) => entry.rows.map((row, index): ScoredMatchRecord => ({
    id: `m:${entry.stage.id}:${row.match_key}:${index}`,
    stageId: entry.stage.id,
    matchKey: row.match_key,
    roundNo: row.round_no,
    groupNo: row.group_no ?? null,
    teamAId: row.team_a_id ?? null,
    teamBId: row.team_b_id ?? null,
    scoreA: null,
    scoreB: null,
    matchNo: row.match_no ?? null,
    endScores: null,
    actualStartedAt: null,
    courtNo: row.court_no ?? null,
    scheduledAt: row.scheduled_at ?? null,
    exactTime: false,
    conditional: false,
    status: 'pending',
  })));
}

/** A and B written; C has no matches yet. */
function withAAndB() {
  const event = threeDivisionEvent();
  const first = expectPlan(plan(event, 'ready', [], {
    teams: teamsOf(event, ['A', 'B']),
    stages: event.stages.filter((stage) => stage.divisionId !== 'C'),
  }));

  return { event, matches: stored(first.generated), first };
}

describe('planDivisionBatch', () => {
  it('ready on an empty event generates every division, as the old whole-event flow did', () => {
    const event = threeDivisionEvent();
    const result = expectPlan(plan(event, 'ready'));

    expect(result.targetDivisionIds).toEqual(['A', 'B', 'C']);
    expect(result.retained).toEqual([]);
    expect(result.renumber).toEqual([]);
    expect(result.warnings).not.toContain(RENUMBER_NOTICE);

    const snapshots = Object.fromEntries(result.generated.flatMap((entry) =>
      entry.drawSnapshot === undefined ? [] : [[entry.stage.id, entry.drawSnapshot] as const]));
    const old = generateTournamentSchedule({
      tournamentId: 'tournament-1',
      resources: event.schedule,
      divisions: event.divisions,
      drawSnapshots: snapshots,
    });

    expect(old.ok).toBe(true);
    expect(result.generated.map((entry) => entry.rows)).toEqual(old.ok ? old.stages.map((entry) => entry.rows) : []);
  });

  it('ready skips an unready division without drawing or failing', () => {
    const event = threeDivisionEvent();
    const result = expectPlan(plan(event, 'ready', [], { teams: teamsOf(event, ['A', 'B']) }));

    expect(result.targetDivisionIds).toEqual(['A', 'B']);
    expect(result.generated.map((entry) => entry.stage.divisionId)).not.toContain('C');
    expect(result.statuses.get('C')?.state).toBe('unready');
  });

  it('fills a late division around the generated ones and renumbers by time', () => {
    const { event, matches } = withAAndB();
    const result = expectPlan(plan(event, 'ready', matches));

    expect(result.targetDivisionIds).toEqual(['C']);
    expect(result.warnings).toContain(RENUMBER_NOTICE);
    // 保留 A、B 的全部場次；只有有場地與時間的可改號場次進清單。
    expect(result.retained).toHaveLength(matches.length);
    const placed = matches.filter((match) => match.courtNo !== null && match.scheduledAt !== null);
    expect(result.renumber).toHaveLength(placed.length);

    // 沒有空號：C 的場次加上 A、B 的場次連號 1..N。
    const numbers = [
      ...result.generated.flatMap((entry) => entry.rows.flatMap((row) => row.match_no == null ? [] : [row.match_no])),
      ...result.renumber.map((entry) => entry.matchNo),
    ].sort((x, y) => x - y);
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_u, index) => index + 1));

    // C 的場次不與 A、B 已排的場地時間重疊（含緩衝）。
    const fresh = result.generated.flatMap((entry) => entry.rows).flatMap((row) =>
      row.court_no == null || row.scheduled_at == null ? [] : [{ court: row.court_no, at: Date.parse(row.scheduled_at) }]);
    const occupancy = 50 * 60_000;
    for (const next of fresh) {
      for (const old of result.retained) {
        if (old.courtNo !== next.court || old.scheduledAt === null) continue;
        const start = Date.parse(old.scheduledAt);
        const length = old.occupancyMinutes * 60_000;
        expect(next.at < start + length && start < next.at + occupancy).toBe(false);
      }
    }
  });

  it('all regenerates every generated and ready division and keeps nothing', () => {
    const { event, matches } = withAAndB();
    const result = expectPlan(plan(event, 'all', matches));

    expect(result.targetDivisionIds).toEqual(['A', 'B', 'C']);
    expect(result.retained).toEqual([]);
    expect(result.renumber).toEqual([]);
  });

  it('all refuses, naming it, when a generated division no longer passes its checks', () => {
    const { event, matches } = withAAndB();
    const result = plan(event, 'all', matches, { teams: teamsOf(event, ['A', 'C']) });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain('樂活組');
    // `ready` is not affected by a generated division's checks.
    expect(plan(event, 'ready', matches, { teams: teamsOf(event, ['A', 'C']) }).ok).toBe(true);
  });

  it('a partly generated division is ready: the whole division is redone and no stage is left bare', () => {
    const { event, matches } = withAAndB();
    // 賽制頁改了 A 的第 2 階段：A2 的場次被清掉，A1 還在。
    const partial = matches.filter((match) => match.stageId !== 'A2');
    const result = expectPlan(plan(event, 'ready', partial));

    expect(result.statuses.get('A')).toMatchObject({ state: 'ready', partial: true });
    expect(result.targetDivisionIds).toEqual(['A', 'C']);
    const covered = new Set(result.generated.filter((entry) => entry.rows.length > 0).map((entry) => entry.stage.id));
    expect(['A1', 'A2', 'C1'].every((id) => covered.has(id))).toBe(true);
    // A 組自己的舊場次不是保留場次；B 組的才是。
    expect(new Set(result.retained.map((match) => match.divisionId))).toEqual(new Set(['B']));
  });

  describe('a ready division that does not fit the gaps', () => {
    /** C 的場地（5～8 號）整天排滿，另一個組別佔住。 */
    function packedCourts() {
      const { event, matches } = withAAndB();
      const date = event.schedule.days[0].date;
      const fillers: ScoredMatchRecord[] = [5, 6, 7, 8].flatMap((court) =>
        Array.from({ length: 19 }, (_u, index): ScoredMatchRecord => ({
          ...matches[0],
          id: `fill-${court}-${index}`,
          matchKey: `fill:${court}:${index}`,
          teamAId: null,
          teamBId: null,
          matchNo: null,
          courtNo: court,
          scheduledAt: eventTimestamp(date, 8 * 60 + index * 50),
        })));

      return { event, matches: [...matches, ...fillers] };
    }

    it('is still ready, its bar button fills the gaps, and the batch fails without a write', () => {
      const { event, matches } = packedCourts();
      const input = { schedule: event.schedule, teams: teamsOf(event), stages: event.stages, matches };
      const readiness = buildGenerateReadiness(input);
      const c = readiness.divisions.find((entry) => entry.id === 'C')!;

      expect(c.generation).toEqual({ state: 'ready', partial: false, checksFailed: false });
      expect(c.fit.state).toBe('unplaced');
      expect(generateBarModel(readiness.divisions.map((entry) => ({
        id: entry.id, name: entry.name, generation: entry.generation,
      })), false).primary.label).toBe('把女子組補進空檔');

      const result = plan(event, 'ready', matches);

      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toContain(RETAINED_NO_YIELD_NOTE);
      expect(!result.ok && result.diagnostics?.unplaced.map((entry) => entry.divisionId)).toEqual(['C']);

      // 「全部重新產生」包含女子組，而且排得下（A、B 不再佔著那幾面場地整天）。
      const all = plan(event, 'all', matches);
      expect(all.ok && all.targetDivisionIds).toEqual(['A', 'B', 'C']);
    });
  });
});

describe('planDivisionBatch with onlyDivisionId', () => {
  function planOne(
    event: Event,
    onlyDivisionId: string,
    options: { mode?: 'ready' | 'all'; matches?: ScoredMatchRecord[]; teams?: ReturnType<typeof teamsOf> } = {},
  ) {
    return planDivisionBatch({
      mode: options.mode ?? 'ready',
      onlyDivisionId,
      tournamentId: 'tournament-1',
      schedule: event.schedule,
      teams: options.teams ?? teamsOf(event),
      stages: event.stages,
      matches: options.matches ?? [],
      drawSnapshots: {},
      rng: () => seededRng('batch'),
    });
  }

  it.each(['', 'another-tournament'])('refuses target %j without falling back to the batch', (id) => {
    expect(planOne(threeDivisionEvent(), id, { mode: 'all' })).toEqual({
      ok: false, error: '找不到這場賽事，或賽事已刪除。',
    });
  });

  it('generates just the selected ready division even when others are ready', () => {
    const result = expectPlan(planOne(threeDivisionEvent(), 'B'));

    expect(result.statuses.get('B')?.state).toBe('ready');
    expect(result.targetDivisionIds).toEqual(['B']);
    expect(result.generated.map((entry) => entry.stage.id)).toEqual(['B1', 'B2']);
  });

  it('regenerates the selected generated division with identical plans in both modes', () => {
    const { event, matches } = withAAndB();
    const options = { matches, teams: teamsOf(event, ['A', 'C']) };
    const result = expectPlan(planOne(event, 'A', options));

    expect(result.statuses.get('A')?.state).toBe('generated');
    expect(result.statuses.get('B')?.checksFailed).toBe(true);
    expect(result.targetDivisionIds).toEqual(['A']);
    expect(result.generated.map((entry) => entry.stage.id)).toEqual(['A1', 'A2']);
    expect(planOne(event, 'A', { ...options, mode: 'all' })).toEqual(result);
  });

  it('refuses a known unready division even when other divisions are ready', () => {
    const event = threeDivisionEvent();
    expect(planOne(event, 'B', { teams: teamsOf(event, ['A', 'C']) })).toEqual({
      ok: false, error: '目前沒有可以產生賽程的組別，請先補齊檢查清單。',
    });
  });

  it('names a selected generated division whose checks no longer pass', () => {
    const { event, matches } = withAAndB();
    expect(planOne(event, 'B', { matches, teams: teamsOf(event, ['A', 'C']) })).toEqual({
      ok: false, error: '「樂活組」的檢查沒有通過，請先補齊或修改設定後再重新產生。',
    });
  });

  it('retains all other matches in place and only renumbers eligible matches in time order', () => {
    const { event, matches } = withAAndB();
    const scored = matches.find((match) => match.courtNo !== null && match.scheduledAt !== null)!;
    scored.status = 'done';
    scored.scoreA = 13;
    const result = expectPlan(planOne(event, 'C', { matches }));

    expect(new Set(result.retained.map((match) => match.divisionId))).toEqual(new Set(['A', 'B']));
    expect(result.retained.map(({ id, courtNo, scheduledAt, matchNo, teamIds }) =>
      ({ id, courtNo, scheduledAt, matchNo, teamIds }))).toEqual(matches.map((match) => ({
      id: match.id,
      courtNo: match.courtNo,
      scheduledAt: match.scheduledAt,
      matchNo: match.matchNo,
      teamIds: [match.teamAId, match.teamBId].filter((id) => id !== null),
    })));

    const eligible = matches.filter((match) =>
      match.status === 'pending' && match.courtNo !== null && match.scheduledAt !== null);
    expect(new Set(result.renumber.map((entry) => entry.matchId)))
      .toEqual(new Set(eligible.map((match) => match.id)));
    const numberedByTime = result.renumber.map((entry) => ({
      ...entry,
      time: Date.parse(eligible.find((match) => match.id === entry.matchId)!.scheduledAt!),
    })).sort((a, b) => a.matchNo - b.matchNo).map((entry) => entry.time);
    expect(numberedByTime).toEqual([...numberedByTime].sort((a, b) => a - b));
  });

  it.each(['done', 'playing'] as const)('preserves the target’s %s match or rejects a schedule without room to preserve it', (status) => {
    const event = threeDivisionEvent({ courtCount: 3 });
    const [entry] = event.divisions;
    const stage: StageRecord = { ...entry.stages[0], config: {
      format: 'round_robin', pointsToWin: 13, groupCount: 1,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    } };
    entry.stages = [stage];
    entry.roster = entry.roster.slice(0, 4);
    event.stages = [stage];
    const original = expectPlan(plan(event, 'ready', [], { teams: teamsOf(event, ['A']) }));
    const matches = stored(original.generated);
    const played = matches.find(({ roundNo }) => roundNo === (status === 'done' ? 2 : 1))!;
    Object.assign(played, {
      courtNo: 3, scheduledAt: eventTimestamp(event.schedule.days[0].date, status === 'done' ? 510 : 550),
      status, ...(status === 'done' ? { scoreA: 13, scoreB: 7 } : { actualStartedAt: '2026-08-15T09:10:00+08:00' }),
    });

    const regenerated = plan(event, 'all', matches, { teams: teamsOf(event, ['A']) });
    if (status === 'done' && !regenerated.ok) return;
    const row = expectPlan(regenerated).generated[0].rows.find(({ match_key }) => match_key === played.matchKey);
    expect(row).toMatchObject({ court_no: played.courtNo, scheduled_at: played.scheduledAt, match_no: played.matchNo });
  });
});

describe('the trial and the advice agree with the batch', () => {
  it('trial only the ready divisions and keep the generated ones as retained matches', () => {
    const { event, matches } = withAAndB();
    const input = { schedule: event.schedule, teams: teamsOf(event), stages: event.stages, matches };
    const trial = planTrial(input);

    expect(trial.candidates.map((entry) => entry.division.id)).toEqual(['C']);
    expect(trial.retained).toHaveLength(matches.length);
    expect(trial.statuses.get('A')?.state).toBe('generated');

    const readiness = buildGenerateReadiness(input);
    const a = readiness.divisions.find((entry) => entry.id === 'A')!;
    const c = readiness.divisions.find((entry) => entry.id === 'C')!;

    // 已產生組別：時間讀自已存的場次，不是試排。
    expect(a.generation.state).toBe('generated');
    expect(a.fit.state === 'fits' && a.fit.summary.matchCount).toBe(
      matches.filter((match) => match.stageId.startsWith('A') && match.courtNo !== null).length,
    );
    expect(readiness.readyCount).toBe(3);

    // 預計時間與實際產生一致，而且比沒有保留場次時更晚（A、B 先佔了場地）。
    const batch = expectPlan(plan(event, 'ready', matches));
    const actualEnd = c.fit.state === 'fits' ? c.fit.summary.end : null;
    const lastRow = batch.generated.flatMap((entry) => entry.rows)
      .flatMap((row) => row.scheduled_at == null ? [] : [Date.parse(row.scheduled_at)]);
    const expectedEnd = Math.max(...lastRow) + 40 * 60_000;
    const date = event.schedule.days[0].date;
    expect(actualEnd).not.toBeNull();
    expect(Date.parse(eventTimestamp(date, actualEnd!.dayIndex * 1440 + actualEnd!.minute))).toBe(expectedEnd);

    const alone = buildGenerateReadiness({ ...input, matches: [] }).divisions.find((entry) => entry.id === 'C')!;
    const aloneEnd = alone.fit.state === 'fits' ? alone.fit.summary.end : null;
    expect(actualEnd!.minute).toBeGreaterThanOrEqual(aloneEnd!.minute);
  });

  it('flags a generated division whose checks stopped passing', () => {
    const { event, matches } = withAAndB();
    const readiness = buildGenerateReadiness({
      schedule: event.schedule,
      teams: teamsOf(event, ['A', 'C']),
      stages: event.stages,
      matches,
    });
    const b = readiness.divisions.find((entry) => entry.id === 'B')!;

    expect(b.generation).toEqual({ state: 'generated', partial: false, checksFailed: true });
    expect(b.ready).toBe(false);
  });
});
