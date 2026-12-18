import { describe, expect, it, vi } from 'vitest';

import { fixtureDivisionWith, fixtureSchedule } from '@/lib/divisions/fixtures';
import { drawBracketOrder, drawGroupDoubleElimination, drawSwissOrder, MINUTES_PER_DAY } from '@/lib/engine';
import { scheduleMatches, type DeadlineSearchOptions } from '@/lib/engine/scheduler';
import type { GeneratedMatch, StageConfig } from '@/lib/engine/types';

import { planNextStageDraw } from './advance';
import { generateTournamentSchedule, type GeneratedStage, type GenerationInput } from './generate';
import {
  assignScheduleV2Numbers, isDrawSlotKey, LOCKED_GENERATION_ERROR, planLockedDivisionBatch, projectedMatch,
  type ScheduleEditMatch,
} from './locked-placement';
import { eventTimestamp } from './mapping';
import { buildDivisionSchedulePayload } from './repository';
import { eventMinute, findScheduleConflicts, matchRef } from './schedule';
import { seededRng } from './trial';
import { stageOf, teamsOf } from './trial-fixtures';

vi.hoisted(() => {
  process.env.SEED_TEST_ALL_NO_AUTORUN = '1';
});
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => { throw new Error('Locked placement tests do not access the database'); },
}));

const { pinnedBaselineCases } = await import('./__fixtures__/pinned-baseline');
const { courtSharingModes, f3bUnpinnedDatasets } = await import('./__fixtures__/f3b-unpinned-baseline');

const schedule = fixtureSchedule({ courtCount: 3, dayEndMinute: 1200 });
const division = schedule.divisions[0];
const date = schedule.days[0].date;
const time = { mode: 'timed', minutes: 30, bufferMinutes: 10 } as const;
const qualifier = stageOf('qualifier', 1, '預賽', 'round_robin', {
  pointsToWin: 13, groupCount: 2, advanceCount: 4, time,
}, division.id);
const final = stageOf('final', 2, '決賽', 'single_elim', {
  pointsToWin: 13, advanceCount: null, time,
}, division.id);
const stages = [qualifier, final];
const teams = teamsOf(8, 1).map((team) => ({ ...team, divisionId: division.id }));
const tournamentId = 'tournament';
const config: StageConfig = { format: 'round_robin', pointsToWin: 13, groupCount: 1, time };

describe('pending Swiss advancement schedules', () => {
  it.each([
    { quotas: [2, 2], rounds: 3 },
    { quotas: [2, 2, 2], rounds: 4 },
    { quotas: [2, 3], rounds: 3 },
    { quotas: [2, 2], rounds: 1 },
  ])('maps $quotas qualifiers into exactly $rounds Swiss rounds', ({ quotas, rounds }) => {
    const divisionId = '77380000-0000-4000-8000-000000000001';
    const resources = fixtureSchedule({ courtCount: quotas.length * 2 });
    resources.divisions[0].id = divisionId;
    const roster = teamsOf(quotas.length * 4, 1).map((team) => ({ ...team, divisionId }));
    const entrants = quotas.reduce((total, quota) => total + quota, 0);
    const source = stageOf('qualifier', 1, '預賽', 'round_robin', {
      pointsToWin: 13,
      groupCount: quotas.length,
      groupMethod: 'random',
      sameUnit: 'separate',
      advanceCount: entrants,
      groupAdvanceCounts: quotas,
      time,
    }, divisionId);
    const swiss = stageOf('swiss-final', 2, '瑞士複賽', 'swiss', {
      pointsToWin: 13, roundCount: rounds, pairingRule: 'avoid-v1', time,
    }, divisionId);
    const input = {
      mode: 'ready' as const, tournamentId, schedule: resources, stages: [source, swiss], teams: roster,
      matches: [], drawSnapshots: {}, rng: () => () => 0.5,
    };
    const planned = planLockedDivisionBatch(input);
    if (!planned.ok) throw new Error(planned.error);
    const batch = buildDivisionSchedulePayload(planned.targetDivisionIds, planned.generated, []);
    const stage = batch?.stages.find(({ stage_id }) => stage_id === swiss.id);
    expect(stage).toMatchObject({ replace_entries: false, entries: [] });
    expect(stage).not.toHaveProperty('draw_snapshot');

    const pairs = Math.floor(entrants / 2);
    const byeKey = entrants % 2 ? `swiss:r1:m${pairs + 1}` : null;
    const expectedKeys = Array.from({ length: rounds }, (_, index) =>
      Array.from({ length: index === 0 ? Math.ceil(entrants / 2) : pairs },
        (_, slot) => `swiss:r${index + 1}:m${slot + 1}`),
    ).flat();
    expect(stage?.matches.map(({ match_key }) => match_key).sort()).toEqual(expectedKeys.sort());
    for (const match of stage!.matches) {
      const bye = match.match_key === byeKey;
      expect(match).toMatchObject({
        team_a_id: null, team_b_id: null, group_no: null, conditional: false,
        court_no: bye ? null : expect.any(Number),
        scheduled_at: bye ? null : expect.any(String),
        match_no: bye ? null : expect.any(Number),
      });
    }

    const sourceEntries = planned.generated.find(({ stage }) => stage.id === source.id)!.entryRows;
    const qualifiers = quotas.flatMap((quota, group) =>
      sourceEntries.filter(({ group_no }) => group_no === group + 1).slice(0, quota)
        .map(({ team_id }, index) => ({ teamId: team_id, group: group + 1, rank: index + 1 })),
    );
    const matches = storedMatches(planned.generated);
    const draw = planNextStageDraw({
      tournamentId, stage: swiss, matches, order: qualifiers.map(({ teamId }) => teamId),
      qualifiers, sourceGroupCount: quotas.length, sourceGroupAdvanceCounts: quotas,
      teamNames: new Map(roster.map(({ id, name }) => [id, name])),
    });
    if (!draw.ok) throw new Error(draw.error);
    expect(draw.value.entryRows).toHaveLength(entrants);
    expect(draw.value.fills).toHaveLength(Math.ceil(entrants / 2));
    const groups = new Map(qualifiers.map(({ teamId, group }) => [teamId, group]));
    for (const fill of draw.value.fills) {
      expect(fill.matchKey).toMatch(/^swiss:r1:/);
      expect(groups.has(fill.teamAId!)).toBe(true);
      if (fill.matchKey === byeKey) {
        expect(fill.teamBId).toBeNull();
      } else {
        expect(groups.has(fill.teamBId!)).toBe(true);
        expect(groups.get(fill.teamAId!)).not.toBe(groups.get(fill.teamBId!));
      }
    }

    const filled = matches.map((match) => {
      const fill = draw.value.fills.find(({ matchId }) => matchId === match.id);
      return fill ? { ...match, teamAId: fill.teamAId, teamBId: fill.teamBId } : match;
    });
    const replanned = planLockedDivisionBatch({ ...input, mode: 'all', matches: filled });
    if (!replanned.ok) throw new Error(replanned.error);
    const next = buildDivisionSchedulePayload(replanned.targetDivisionIds, replanned.generated, []);
    expect(next?.stages.find(({ stage_id }) => stage_id === swiss.id))
      .toMatchObject({ replace_entries: false, entries: [] });
  });
});

const base = generateTournamentSchedule({
  tournamentId, resources: schedule, divisions: [{ division, stages, roster: teams }], drawSnapshots: {},
});
if (!base.ok) throw new Error(base.error);
const generatedStages = base.stages;

const existing = storedMatches(base.stages);

function storedMatches(generated: readonly GeneratedStage[]): ScheduleEditMatch[] {
  return generated.flatMap(({ stage, rows }) => rows.map((row) => ({
    id: `${stage.id}-${row.match_key}`, stageId: stage.id, matchKey: row.match_key,
    roundNo: row.round_no, groupNo: row.group_no ?? null,
    teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
    scoreA: null, scoreB: null, endScores: null, matchNo: row.match_no ?? null,
    courtNo: row.court_no ?? null, scheduledAt: row.scheduled_at ?? null,
    exactTime: row.exact_time ?? false, conditional: row.conditional ?? false,
    status: 'pending', scheduleLocked: false,
  })));
}

it('regenerates a locked second-round match with two stored bye winners', () => {
  const single = { ...final, stageOrder: 1 };
  const roster = teams.slice(0, 5);
  const snapshot = drawBracketOrder(roster, seededRng('locked-bye'));
  const input = {
    mode: 'all' as const, tournamentId, schedule, stages: [single],
    teams: roster, drawSnapshots: { [single.id]: snapshot }, rng: () => seededRng('locked-bye'),
  };
  const initial = planLockedDivisionBatch({ ...input, matches: [] });
  if (!initial.ok) throw new Error(initial.error);
  const matches = storedMatches(initial.generated);
  const locked = matches.find(({ matchKey }) => matchKey === 'se:r2:m2')!;
  locked.teamAId = matches.find(({ matchKey }) => matchKey === 'se:r1:m3')!.teamAId;
  locked.teamBId = matches.find(({ matchKey }) => matchKey === 'se:r1:m4')!.teamAId;
  locked.scheduleLocked = true;
  expect(locked).toMatchObject({ teamAId: expect.any(String), teamBId: expect.any(String) });

  const regenerated = planLockedDivisionBatch({ ...input, matches });
  expect(regenerated).toMatchObject({ ok: true });
  if (!regenerated.ok) return;
  expect(regenerated.generated[0].rows.find(({ match_key }) => match_key === locked.matchKey))
    .toMatchObject({ court_no: locked.courtNo, scheduled_at: locked.scheduledAt, team_a_id: null, team_b_id: null });
});

describe('v2 opening draw projection', () => {
  const single = { ...final, stageOrder: 1 };
  const bracket = drawBracketOrder(teams, seededRng('bracket'));
  const swiss = drawSwissOrder(teams, seededRng('swiss'));
  const grouped = drawGroupDoubleElimination(teams, { groupCount: 2, method: 'random', sameUnit: 'separate' }, seededRng('groups'));

  it.each([
    [single, bracket, 'se:r1:m1', true],
    [{ ...single, format: 'double_elim' }, bracket, 'de:wb:r1:m9', true],
    [{ ...single, format: 'swiss' }, swiss, 'swiss:r1:m4', true],
    [{ ...single, format: 'group_double_elim' }, grouped, 'gde:g10:wb:r1:m2', true],
    [{ ...single, format: 'round_robin' }, grouped, 'rr:g1:r1:m1', false],
    [single, bracket, 'se:r2:m1', false],
    [single, bracket, 'de:lb:r1:m1', false],
    [single, bracket, 'se:r1:m01', false],
    [single, swiss, 'se:r1:m1', false],
    [{ ...single, format: 'swiss' }, swiss, 'swiss:r2:m1', false],
    [{ ...single, format: 'group_double_elim' }, grouped, 'gde:g1:wb:r2:m1', false],
    [single, undefined, 'se:r1:m1', false],
    [final, bracket, 'se:r1:m1', false],
  ] as const)('matches the SQL draw key rules for $2 (expected $3)', (stage, snapshot, key, expected) => {
    expect(isDrawSlotKey(stage, snapshot, key)).toBe(expected);
  });

  const opening = { ...generatedStages[1], stage: single, drawSnapshot: bracket };
  const openingRow = { ...opening.rows.find(({ match_key }) => match_key === 'se:r1:m1')!,
    team_a_id: teams[0].id, team_b_id: null };
  const stored: ScheduleEditMatch = {
    ...storedMatches([opening])[0], matchKey: openingRow.match_key, teamAId: teams[0].id, teamBId: teams[1].id,
  };

  it('writes both draw sides as submitted for an unrecorded row', () => {
    expect(projectedMatch(opening, openingRow, stored, 'v2')).toMatchObject({ teamAId: teams[0].id, teamBId: null });
    expect(projectedMatch(opening, { ...openingRow, team_a_id: null, team_b_id: teams[1].id }, stored, 'v2'))
      .toMatchObject({ teamAId: null, teamBId: teams[1].id });
    expect(projectedMatch(opening, openingRow, undefined, 'v2')).toMatchObject({ teamAId: teams[0].id, teamBId: null });
  });

  it.each<Partial<ScheduleEditMatch>>([
    { scheduleLocked: true }, { scoreA: 0 }, { scoreB: 2 }, { endScores: [{ a: 1, b: 0 }] },
    { status: 'playing' }, { status: 'done' }, { actualStartedAt: '2026-12-06T08:00:00+08:00' },
  ])('retains the old opponent with match protection %j', (protection) => {
    expect(projectedMatch(opening, openingRow, { ...stored, ...protection }, 'v2').teamBId).toBe(teams[1].id);
  });

  it('retains the old opponent for non-opening, snapshot-free, downstream and manual projections', () => {
    expect(projectedMatch(opening, { ...openingRow, match_key: 'se:r2:m1' }, stored, 'v2').teamBId).toBe(teams[1].id);
    expect(projectedMatch({ ...opening, drawSnapshot: undefined }, openingRow, stored, 'v2').teamBId).toBe(teams[1].id);
    expect(projectedMatch({ ...opening, stage: final }, openingRow, stored, 'v2').teamBId).toBe(teams[1].id);
    expect(projectedMatch(opening, openingRow, stored).teamBId).toBe(teams[1].id);
  });

  it('clears the old opponent when a regenerated 8→9 group draw becomes a bye', () => {
    const group = stageOf('groups', 1, '分組雙敗', 'group_double_elim', {
      pointsToWin: 13, groupCount: 2, groupMethod: 'random', sameUnit: 'separate', advanceCount: 4,
      placementScope: 2, placementRule: 'band', tieMode: 'playoff', time,
    }, division.id);
    const teamNumbers = [1, 3, 2, 4, 5, 6, 7, 8, 9];
    const roster = teamsOf(9, 1).map((team, index) => ({
      ...team, name: `隊伍 ${teamNumbers[index]}`, seed: teamNumbers[index] === 2 ? 2 : null,
      divisionId: division.id,
    }));
    const team2 = roster[2].id;
    const team6 = roster[5].id;
    const input = {
      mode: 'all' as const, tournamentId, schedule, stages: [group, final],
      drawSnapshots: {}, matches: [], teams: roster.slice(0, 8), rng: () => seededRng('0'),
    };
    const first = planLockedDivisionBatch(input);
    if (!first.ok) throw new Error(first.error);
    const opening = first.generated[0];
    const matches = storedMatches(first.generated);
    const regenerated = planLockedDivisionBatch({
      ...input, teams: roster, matches, rng: () => seededRng('1'),
      drawSnapshots: { [group.id]: opening.drawSnapshot! },
    });
    if (!regenerated.ok) throw new Error(regenerated.error);
    const entry = regenerated.generated[0];
    const row = entry.rows.find(({ match_key, team_a_id, team_b_id }) =>
      /^gde:g[1-9][0-9]*:wb:r1:/.test(match_key)
      && team_a_id === team2 && team_b_id == null)!;
    expect(row).toBeDefined();
    const old = matches.find(({ stageId, matchKey }) => stageId === group.id && matchKey === row.match_key)!;
    expect(old).toMatchObject({ teamAId: team2, teamBId: team6 });
    expect(projectedMatch(entry, row, old, 'v2')).toMatchObject({ teamAId: team2, teamBId: null });
  });
});

const noDeadlineSearch: DeadlineSearchOptions = {
  onSearch: () => { expect.unreachable('The ordinary diagnostic should skip deadline search'); },
};

function plan(matches: readonly ScheduleEditMatch[], searchOptions?: DeadlineSearchOptions) {
  return planLockedDivisionBatch({
    mode: 'ready', onlyDivisionId: division.id, tournamentId, schedule, stages, teams,
    matches, drawSnapshots: {}, rng: () => () => 0.5,
  }, searchOptions);
}

function pin(match: ScheduleEditMatch, courtNo: number, minute: number): ScheduleEditMatch {
  return { ...match, courtNo, scheduledAt: eventTimestamp(date, minute), scheduleLocked: true };
}

const firstQualifier = existing.find((match) => match.stageId === qualifier.id && match.roundNo === 1)!;
const nextQualifier = existing.find((match) => match.stageId === qualifier.id && match.roundNo === 2)!;
const lastQualifier = existing.find((match) => match.stageId === qualifier.id && match.roundNo === 3)!;
const firstFinal = existing.find((match) => match.stageId === final.id && match.roundNo === 1)!;
const championship = existing.find((match) => match.stageId === final.id && match.roundNo === 2)!;
function replace(...pins: ScheduleEditMatch[]) {
  return existing.map((match) => pins.find(({ id }) => id === match.id) ?? match);
}

describe('pinned schedule placement', () => {
  it('accepts two legacy same-team locks and applies turnaround to newly placed rows', () => {
    const locks = [pin(firstQualifier, 1, 600), pin(nextQualifier, 2, 630)];
    expect([firstQualifier.teamAId, firstQualifier.teamBId]).toContain(nextQualifier.teamAId);
    expect(findScheduleConflicts({
      stages, matches: locks, resources: schedule, divisions: schedule.divisions, eventDate: date, teamNames: new Map(),
    })).toEqual([]);
    const rows = scheduledRows(plan(replace(...locks)));
    expectPinsPreserved(rows, locks);

    const last = rows.find(({ id }) => id === lastQualifier.id)!;
    expect(eventMinute(last.scheduledAt!, date)).toBeGreaterThanOrEqual(670);
  });

  it('accepts a legacy cross-court winner feed between two locks and applies turnaround to the other semifinal', () => {
    const locks = [pin(firstFinal, 1, 800), pin(championship, 2, 830)];
    const rows = scheduledRows(plan(replace(...locks)));
    expectPinsPreserved(rows, locks);
    const other = rows.find(({ stageId, roundNo, matchKey }) => stageId === final.id && roundNo === 1
      && matchKey !== firstFinal.matchKey)!;
    expect(eventMinute(other.scheduledAt!, date)).toBeLessThanOrEqual(790);
  });

  it('places a pin exactly once, leaves earlier court space free, and waits for it before the next round and stage', () => {
    const makeMatch = (key: string, round: number, team = key): GeneratedMatch => ({
      key, round, a: { kind: 'team', teamId: team }, b: { kind: 'team', teamId: `${key}-b` },
    });
    const divisions = [{
      divisionId: 'div', order: 1, courtNos: [1, 2], dayIndexes: [0],
      stages: [
        { stageId: 'a', stageOrder: 1, config, matches: [makeMatch('fixed', 1), makeMatch('same-round', 1), makeMatch('next', 2)] },
        { stageId: 'b', stageOrder: 2, config, matches: [makeMatch('fixed', 1)] },
      ],
    }];
    const result = scheduleMatches(divisions, {
      courtCount: 2, days: [{ startMinute: 540, endMinute: 840 }],
    }, undefined, [{ stageId: 'a', matchKey: 'fixed', courtNo: 1, startMinute: 600 }]);
    expect(result.unplaced).toEqual([]);
    expect(result.placed.map(({ key, court, startMinute }) => [key, court, startMinute])).toEqual([
      ['fixed', 1, 600], ['same-round', 1, 540], ['next', 2, 630], ['fixed', 1, 660],
    ]);
  });

  it('reserves a pinned match’s teams through turnaround, even on another court', () => {
    const match: GeneratedMatch = {
      key: 'one', round: 1, a: { kind: 'team', teamId: 'one' }, b: { kind: 'team', teamId: 'shared' },
    };
    const result = scheduleMatches([{
      divisionId: 'div', order: 1, courtNos: [1, 2], dayIndexes: [0],
      stages: [{ stageId: 'stage', stageOrder: 1, config, matches: [match, { ...match, key: 'two' }] }],
    }], { courtCount: 2, days: [{ startMinute: 540, endMinute: 840 }] },
    undefined, [{ stageId: 'stage', matchKey: 'one', courtNo: 1, startMinute: 550 }]);
    expect(result.placed.find(({ key }) => key === 'two')?.startMinute).toBe(590);
  });

  it('preserves a locked position and match number in the regenerated rows', () => {
    const locked = pin(firstQualifier, 3, 570);
    const result = plan(replace(locked));
    if (!result.ok) throw new Error(result.error);
    expect(result.generated[0].rows.find(({ match_key }) => match_key === locked.matchKey)).toMatchObject({
      court_no: 3, scheduled_at: eventTimestamp(date, 570), match_no: locked.matchNo,
    });
  });

  it('keeps the saved time flag for a scored historical lock after the stage mode has changed', () => {
    const locked = { ...pin(firstQualifier, 3, 570), exactTime: false, scoreA: 13, scoreB: 7, status: 'done' as const };
    const result = plan(replace(locked));
    if (!result.ok) throw new Error(result.error);
    expect(result.generated[0].rows.find(({ match_key }) => match_key === locked.matchKey)).toMatchObject({
      court_no: 3, scheduled_at: eventTimestamp(date, 570), match_no: locked.matchNo, exact_time: false,
      team_a_id: locked.teamAId, team_b_id: locked.teamBId, round_no: locked.roundNo,
    });
    expect(result.generated[0].rows.filter(({ match_key }) => match_key !== locked.matchKey)
      .every(({ exact_time }) => exact_time)).toBe(true);
  });

  it('keeps an unlocked match with a recorded start in its saved coordinate', () => {
    const started: ScheduleEditMatch = {
      ...pin(firstQualifier, 3, 570), scheduleLocked: false, status: 'playing',
      actualStartedAt: eventTimestamp(date, 571),
    };
    const result = plan(replace(started));
    if (!result.ok) throw new Error(result.error);
    expect(result.generated[0].rows.find(({ match_key }) => match_key === started.matchKey)).toMatchObject({
      court_no: 3, scheduled_at: started.scheduledAt, match_no: started.matchNo,
    });
  });

  it('reports a later round that would start before the first round finishes', () => {
    const result = plan(replace(pin(firstQualifier, 1, 630), pin(nextQualifier, 2, 570)));
    expect(result).toMatchObject({
      ok: false,
      blockedLockedMatches: expect.arrayContaining([
        { matchId: firstQualifier.id, matchNo: firstQualifier.matchNo, divisionId: division.id,
          divisionName: division.name, reason: '比賽先後', source: 'unlockable' },
      ]),
    });
  });

  it('checks an elimination match against its actual sources', () => {
    const result = plan(replace(pin(firstFinal, 1, 900), pin(championship, 2, 850)));
    expect(result).toMatchObject({
      ok: false, blockedLockedMatches: expect.arrayContaining([
        expect.objectContaining({ matchId: championship.id, reason: '比賽先後' }),
      ]),
    });
  });

  it('reports a locked qualifying match that runs after the final has started', () => {
    const result = plan(replace(pin(lastQualifier, 1, 720), pin(firstFinal, 2, 700)));
    expect(result).toMatchObject({
      ok: false, blockedLockedMatches: expect.arrayContaining([
        expect.objectContaining({ matchId: lastQualifier.id, reason: '階段先後' }),
      ]),
    });
  });

  it('names both locked matches when they overlap on a court', () => {
    const result = plan(replace(pin(lastQualifier, 1, 720), pin(firstFinal, 1, 720)));
    expect(result).toMatchObject({
      ok: false, blockedLockedMatches: expect.arrayContaining([
        expect.objectContaining({ matchId: lastQualifier.id, reason: '衝突' }),
        expect.objectContaining({ matchId: firstFinal.id, reason: '衝突' }),
      ]),
    });
  });

  it('names a locked match when its round prevents the rest of the draw from fitting', () => {
    const result = plan(replace(pin(firstQualifier, 1, 1170)), noDeadlineSearch);
    expect(result).toMatchObject({
      ok: false, blockedLockedMatches: expect.arrayContaining([
        expect.objectContaining({ matchId: firstQualifier.id, reason: '比賽先後' }),
      ]),
      diagnostics: { unplaced: [expect.objectContaining({ divisionId: division.id })] },
    });
  });

  it('rejects a locked row when regeneration changes the teams', () => {
    const result = plan(replace({ ...firstQualifier, scheduleLocked: true, teamAId: teams[7].id }));
    expect(result).toMatchObject({
      ok: false, blockedLockedMatches: expect.arrayContaining([
        expect.objectContaining({ matchId: firstQualifier.id, reason: '衝突' }),
      ]),
    });
  });
});

describe('locked blocker attribution', () => {
  it('reports only the two pins that violate round order when generation also has unplaced matches', () => {
    const late = pin(firstQualifier, 1, 1170);
    const early = pin(nextQualifier, 2, 570);
    const otherGroup = existing.find((match) => match.stageId === qualifier.id && match.roundNo === 1
      && match.groupNo !== firstQualifier.groupNo)!;
    const unrelated = pin(otherGroup, 3, 540);
    const result = plan(replace(late, early, unrelated), noDeadlineSearch);
    expect(result).toMatchObject({
      ok: false, error: LOCKED_GENERATION_ERROR,
      diagnostics: { unplaced: [expect.objectContaining({ divisionId: division.id })] },
      blockedLockedMatches: [
        expect.objectContaining({ matchId: early.id, reason: '比賽先後' }),
        expect.objectContaining({ matchId: late.id, reason: '比賽先後' }),
      ],
    });
  });

  function sharedCourtCase(dayEndMinute: number) {
    const short = fixtureSchedule({ courtCount: 1, dayEndMinute });
    const owner = fixtureDivisionWith(short.days, { id: 'other', name: '共用組', divisionOrder: 2, courtNos: [1] });
    const target = stageOf('target', 1, '循環賽', 'round_robin', { ...config, groupCount: 1 }, division.id);
    const retained = stageOf('retained', 1, '循環賽', 'round_robin', { ...config, groupCount: 1 }, owner.id);
    const makeRetained = (id: string, minute: number, scheduleLocked: boolean) => ({
      ...pin(firstQualifier, 1, minute), id, stageId: retained.id, matchKey: id,
      teamAId: null, teamBId: null, scheduleLocked,
    });
    const blocker = makeRetained('shared', 540, true);
    const unrelated = makeRetained('unrelated', 700, true);
    const retainedUnlocked = makeRetained('still-retained', 620, false);
    return {
      blocker, unrelated,
      input: {
        mode: 'ready' as const, onlyDivisionId: division.id, tournamentId,
        schedule: { ...short, divisions: [...short.divisions, owner] },
        stages: [target, retained], teams: teams.slice(0, 3),
        matches: [unrelated, retainedUnlocked, blocker], drawSnapshots: {}, rng: () => () => 0.5,
      },
    };
  }

  it.each([650, 690])('isolates a retained lock whose absence improves placement by itself (close %i)', (close) => {
    const { input, blocker } = sharedCourtCase(close);
    const result = planLockedDivisionBatch(input, noDeadlineSearch);
    expect(result).toMatchObject({
      ok: false, error: LOCKED_GENERATION_ERROR,
      blockedLockedMatches: [expect.objectContaining({ matchId: blocker.id, reason: '排不進', source: 'retained' })],
      diagnostics: { unplaced: [expect.objectContaining({ unplaced: close === 650 ? 2 : 1 })] },
    });
    expect(planLockedDivisionBatch({ ...input, matches: [...input.matches].reverse() }, noDeadlineSearch)).toEqual(result);
  });

  it('limits the fallback list to locks that overlap the affected window', () => {
    const { input, blocker } = sharedCourtCase(560);
    expect(planLockedDivisionBatch(input, noDeadlineSearch)).toMatchObject({
      ok: false, error: LOCKED_GENERATION_ERROR,
      blockedLockedMatches: [
        expect.objectContaining({ matchId: blocker.id, reason: '排不進', source: 'retained' }),
      ],
    });
  });

  it('discards partial counterfactual results when the time budget expires', () => {
    const { input, blocker, unrelated } = sharedCourtCase(690);
    unrelated.scheduledAt = eventTimestamp(date, 680);
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(0) // Start the whole planning budget.
      .mockReturnValueOnce(0) // Allow the first candidate (which helps).
      .mockReturnValueOnce(1)
      .mockReturnValue(2_001);
    try {
      expect(planLockedDivisionBatch(input, noDeadlineSearch)).toMatchObject({
        ok: false, error: LOCKED_GENERATION_ERROR,
        blockedLockedMatches: [
          expect.objectContaining({ matchId: blocker.id, reason: '排不進' }),
          expect.objectContaining({ matchId: unrelated.id, reason: '排不進' }),
        ],
      });
    } finally {
      now.mockRestore();
    }
  });

  function testAll() {
    const { input } = pinnedBaselineCases().generation[0];
    const generated = generateTournamentSchedule(input);
    if (!generated.ok) throw new Error(generated.error);
    const matches = storedMatches(generated.stages);
    const schedule = { ...input.resources, days: [...input.resources.days], courts: [...input.resources.courts],
      divisions: input.divisions.map(({ division }) => division) };
    return {
      mode: 'all' as const, tournamentId: input.tournamentId, schedule, matches,
      stages: input.divisions.flatMap(({ stages }) => stages),
      teams: input.divisions.flatMap(({ division, roster }) =>
        roster.map((team) => ({ ...team, divisionId: division.id }))),
      drawSnapshots: input.drawSnapshots!, rng: () => () => 0.5,
    };
  }

  it('attributes match 327 in test-all to the late qualifier alone', () => {
    const input = testAll();
    const [target] = input.schedule.divisions;
    const qualifier = input.stages.find((stage) => stage.divisionId === target.id && stage.stageOrder === 1)!;
    const late = input.matches.find((match) => match.stageId === qualifier.id && match.roundNo === 3)!;
    const eventDate = input.schedule.days[0].date;
    const firstDay = input.matches.filter(({ scheduledAt }) => scheduledAt?.startsWith(eventDate));
    const locked = new Set([
      ...firstDay, ...input.matches.filter((match) => match.stageId === qualifier.id && match.roundNo < 3),
    ].map(({ id }) => id));
    const moreRetained = input.matches.filter((match) => match.courtNo !== null && !locked.has(match.id)
      && !input.stages.some((stage) => stage.id === match.stageId && stage.divisionId === target.id));
    for (const { id } of moreRetained.slice(0, 52 - locked.size)) locked.add(id);
    expect(input.matches).toHaveLength(346);
    expect(locked.size + 1).toBe(53);
    input.matches = input.matches.map((match) => {
      if (match.id === late.id) {
        return { ...match, matchNo: 327, scheduleLocked: true, courtNo: 1,
          scheduledAt: eventTimestamp(eventDate, 2 * MINUTES_PER_DAY + 22 * 60) };
      }
      return { ...match, scheduleLocked: locked.has(match.id), matchNo: match.matchNo === 327 ? late.matchNo : match.matchNo };
    });
    const result = planLockedDivisionBatch({ ...input, onlyDivisionId: target.id }, noDeadlineSearch);
    expect(result).toMatchObject({
      ok: false, error: LOCKED_GENERATION_ERROR,
      diagnostics: { unplaced: [expect.objectContaining({ divisionId: target.id })] },
      blockedLockedMatches: [{ matchId: late.id, matchNo: 327, divisionId: target.id,
        divisionName: target.name, reason: '階段先後' }],
    });
  });

  it('runs all 53 counterfactuals for a 346-match test-all draw within two seconds', () => {
    const input = testAll();
    const target = input.schedule.divisions.at(-1)!;
    const targetStage = input.stages.find((stage) => stage.divisionId === target.id)!;
    const eventDate = input.schedule.days[0].date;
    const occupied = input.matches.filter((match) => match.courtNo !== null && match.stageId !== targetStage.id);
    const candidates = new Set(occupied.slice(0, 53).map(({ id }) => id));
    const targetDay = input.schedule.days[0];
    // The short window forces this division to miss matches in the full draw.
    // All 53 pins are in the other divisions, so they cannot impose a round barrier here.
    input.schedule.divisions = input.schedule.divisions.map((division) => division.id !== target.id ? division : {
      ...division, courtNos: [1], dayIndexes: [0],
      dayWindows: [{ eventDayId: targetDay.id, startMinute: 480, endMinute: 600 }],
    });
    input.matches = input.matches.map((match) => ({ ...match, scheduleLocked: candidates.has(match.id) }));
    expect(input.matches).toHaveLength(346);
    expect(input.matches.filter(({ scheduleLocked }) => scheduleLocked)).toHaveLength(53);
    expect(occupied.some((match) => match.courtNo === 1 && eventMinute(match.scheduledAt!, eventDate) < 600)).toBe(true);
    const now = vi.spyOn(performance, 'now');
    const started = performance.now();
    try {
      const result = planLockedDivisionBatch(input, noDeadlineSearch);
      const elapsed = performance.now() - started;
      expect(result).toMatchObject({
        ok: false,
        diagnostics: { unplaced: [expect.objectContaining({ divisionId: target.id })] },
      });
      // Start/end, planner start, and one budget check before and after each trial.
      expect(now).toHaveBeenCalledTimes(3 + 2 * 53);
      expect(elapsed).toBeLessThan(2_000);
      console.info(`test-all: 346 matches, 53 counterfactuals, ${elapsed.toFixed(1)} ms`);
    } finally {
      now.mockRestore();
    }
  });
});

describe('v2 match numbers (same ASCII ordering as the database)', () => {
  const placed = (
    match_key: string,
    court_no: number | null = 1,
    scheduled_at: string | null = eventTimestamp(date, 540),
  ): GeneratedStage['rows'][number] => ({
    match_key, tournament_id: tournamentId, division_id: division.id, stage_id: final.id, round_no: 1,
    court_no, scheduled_at,
  });
  function numberingStages(): GeneratedStage[] {
    return [
      { ...generatedStages[1], rows: [placed('z'), placed('a'), placed('A'), placed('bye', null, null)] },
      { ...generatedStages[0], rows: [placed('later', 1, eventTimestamp(date, 550)), placed('fixed'), placed('early'), placed('court-two', 2)] },
    ];
  }

  it('keeps existing fixed numbers and appends from the highest one using the exact sort keys', () => {
    const generated = numberingStages();
    expect(assignScheduleV2Numbers(generated, [
      { stageId: qualifier.id, matchKey: 'fixed', matchNo: 9 },
      { stageId: 'other-division', matchKey: 'any', matchNo: 20 },
    ])).toBe(true);
    expect(generated.flatMap(({ rows }) => rows.map(({ match_key, match_no }) => [match_key, match_no]))).toEqual([
      ['z', 24], ['a', 23], ['A', 22], ['bye', null], ['later', 26],
      ['fixed', 9], ['early', 21], ['court-two', 25],
    ]);
  });

  it('starts from 1 with no fixed number and rejects int4 exhaustion', () => {
    const generated = numberingStages();
    expect(assignScheduleV2Numbers(generated, [])).toBe(true);
    expect(generated[1].rows.find(({ match_key }) => match_key === 'early')?.match_no).toBe(1);
    expect(assignScheduleV2Numbers(generated, [
      { stageId: 'another-stage', matchKey: 'any', matchNo: 2_147_483_647 },
    ])).toBe(false);
  });

  it('matches the S12a pgTAP v2 payload with an empty renumber array', () => {
    const generated = [
      { ...generatedStages[0], rows: [placed('lock'), placed('a', 2, eventTimestamp(date, 600)), placed('bye', null, null)] },
      { ...generatedStages[1], rows: [placed('b', 1, eventTimestamp(date, 570))] },
    ];
    expect(assignScheduleV2Numbers(generated, [
      { stageId: qualifier.id, matchKey: 'lock', matchNo: 12 },
      { stageId: 'other', matchKey: 'other', matchNo: 4 },
      { stageId: 'other', matchKey: 'score', matchNo: 2 },
    ])).toBe(true);
    expect(generated.flatMap(({ rows }) => rows.map(({ match_key, match_no }) => [match_key, match_no])))
      .toEqual([['lock', 12], ['a', 14], ['bye', null], ['b', 13]]);
  });
});

function generationToPlan(input: GenerationInput) {
  const result = generateTournamentSchedule(input);
  if (!result.ok) throw new Error(result.error);
  return {
    mode: 'all' as const,
    tournamentId: input.tournamentId,
    schedule: {
      ...input.resources,
      days: [...input.resources.days],
      courts: [...input.resources.courts],
      divisions: input.divisions.map(({ division }) => division),
    },
    stages: input.divisions.flatMap(({ stages }) => stages),
    teams: input.divisions.flatMap(({ division, roster }) =>
      roster.map((team) => ({ ...team, divisionId: division.id }))),
    matches: storedMatches(result.stages),
    drawSnapshots: input.drawSnapshots ?? {},
    rng: () => () => 0.5,
  };
}

type DeadlineFixtureDivision = {
  id: string;
  count: number;
  courts?: number[];
  minutes?: number;
  buffer?: number;
  pin?: { round: number; start: number; court?: number; matchNo?: number };
};

function deadlineFixture(resources: ReturnType<typeof fixtureSchedule>, specs: DeadlineFixtureDivision[]) {
  const input = generationToPlan({
    tournamentId,
    resources: {
      ...resources,
      // Start with room for all stored matches before applying the test windows.
      days: resources.days.map((day) => ({ ...day, endMinute: 1320, breaks: [] })),
    },
    divisions: specs.map(({ id, count, courts, minutes = 40, buffer = 0 }, index) => ({
      division: fixtureDivisionWith(resources.days, {
        id, name: id, divisionOrder: index + 1, courtNos: courts ?? [1],
      }),
      stages: [stageOf(`${id}-rr`, 1, '循環賽', 'round_robin', {
        groupCount: 1, pointsToWin: 13, time: { mode: 'timed', minutes, bufferMinutes: buffer },
      }, id)],
      roster: teamsOf(count, index + 1),
    })),
    drawSnapshots: {},
  });
  input.schedule = { ...input.schedule, days: resources.days };
  for (const { id, pin: fixed } of specs) {
    if (fixed === undefined) continue;
    const row = input.matches.find((match) => match.stageId === `${id}-rr` && match.roundNo === fixed.round
      && match.scheduledAt !== null)!;
    Object.assign(row, pin(row, fixed.court ?? 1, fixed.start), { matchNo: fixed.matchNo ?? row.matchNo });
  }
  return input;
}

function withHours(input: ReturnType<typeof deadlineFixture>, id: string, startMinute: number, endMinute: number) {
  input.schedule.divisions = input.schedule.divisions.map((division) => division.id === id ? {
    ...division, dayWindows: [{ eventDayId: input.schedule.days[0].id, startMinute, endMinute }],
  } : division);
}

function scheduledRows(plan: ReturnType<typeof planLockedDivisionBatch>) {
  if (!plan.ok) throw new Error(JSON.stringify(plan));
  return storedMatches(plan.generated).filter(({ scheduledAt }) => scheduledAt !== null);
}

function starts(rows: ScheduleEditMatch[], id: string) {
  return rows.filter(({ stageId }) => stageId === `${id}-rr`)
    .map(({ scheduledAt }) => eventMinute(scheduledAt!, date));
}

function expectPinsPreserved(rows: ScheduleEditMatch[], matches: ScheduleEditMatch[]) {
  for (const fixed of matches.filter(({ scheduleLocked }) => scheduleLocked)) {
    expect(rows.find(({ id }) => id === fixed.id)).toEqual({ ...fixed, scheduleLocked: false });
  }
}

describe('F3b pinned round deadlines', () => {
  const alpha = { id: '甲', count: 3, pin: { round: 2, start: 520 } };
  const beta = { id: '乙', count: 2 };
  const shared = fixtureSchedule({ courtCount: 1, dayStartMinute: 480, dayEndMinute: 720 });

  it('R2-V9 attributes a retained court even though unlocking it cannot free the slot', () => {
    const input = deadlineFixture(fixtureSchedule({ courtCount: 1, dayStartMinute: 540, dayEndMinute: 660 }), [
      { id: '甲', count: 3, minutes: 30, buffer: 10 },
      { id: '乙', count: 2, minutes: 30, buffer: 10, pin: { round: 1, start: 540 } },
    ]);
    const retained = input.matches.find(({ scheduleLocked }) => scheduleLocked)!;
    const one = { ...input, onlyDivisionId: '甲' };
    const expected = { ok: false, error: LOCKED_GENERATION_ERROR,
      diagnostics: { unplaced: [expect.objectContaining({ divisionId: '甲', unplaced: 1 })] } };
    const blocker = expect.objectContaining({ matchId: retained.id, source: 'retained', reason: '排不進' });
    expect(planLockedDivisionBatch(one)).toMatchObject({
      ...expected, blockedLockedMatches: [blocker],
    });
    expect(planLockedDivisionBatch({ ...one, matches: input.matches.map(row =>
      row === retained ? { ...row, scheduleLocked: false } : row) })).toMatchObject({
      ...expected, blockedLockedMatches: [blocker],
    });
    expect(planLockedDivisionBatch({ ...one, matches: input.matches.filter(row => row !== retained) }).ok).toBe(true);
  });

  it('R2-V11 omits reversed locks from a division on a different court', () => {
    const input = deadlineFixture(fixtureSchedule({ courtCount: 2, dayStartMinute: 480, dayEndMinute: 720 }), [
      { id: '甲', count: 3, courts: [1], minutes: 20, pin: { round: 2, start: 550 } },
      { id: '乙', count: 3, courts: [2], minutes: 20 },
    ]);
    const third = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 3)!;
    Object.assign(third, pin(third, 1, 530));
    withHours(input, '乙', 480, 525);
    const result = planLockedDivisionBatch(input);
    expect(result).toMatchObject({
      ok: false, diagnostics: { unplaced: [expect.objectContaining({ divisionId: '乙', unplaced: 1 })] },
      blockedLockedMatches: [],
    });
    expect(result).not.toHaveProperty('error', LOCKED_GENERATION_ERROR);
  });

  it.each(courtSharingModes)('reserves the only pre-pin slot in $name', ({ policy }) => {
    const input = deadlineFixture(shared, [beta, alpha]);
    const rows = scheduledRows(planLockedDivisionBatch({ ...input, schedule: { ...input.schedule, courtSharing: policy } }));
    expect(rows).toHaveLength(4);
    expect(starts(rows, '甲').slice(0, 2)).toEqual([480, 520]);
    expect([starts(rows, '甲')[2], starts(rows, '乙')[0]].sort()).toEqual([560, 600]);
    if (policy.mode === 'alternate') expect(starts(rows, '乙')).toEqual([560]);
    expectPinsPreserved(rows, input.matches);
  });

  it.each(courtSharingModes)('reserves the slot even when another group opens earlier in $name', ({ policy }) => {
    const input = deadlineFixture(shared, [{ ...alpha, pin: { round: 2, start: 530 } }, beta]);
    withHours(input, '甲', 490, 720);
    const rows = scheduledRows(planLockedDivisionBatch({ ...input, schedule: { ...input.schedule, courtSharing: policy } }));
    expect(rows).toHaveLength(4);
    expect(starts(rows, '甲').slice(0, 2)).toEqual([490, 530]);
    expectPinsPreserved(rows, input.matches);
  });

  it.each(courtSharingModes.flatMap((mode) => [
    { ...mode, secondDate: '2026-08-16', offset: 1440 },
    { ...mode, secondDate: '2026-08-23', offset: 11520 },
  ]))('fills intervals across a break and two courts in $name, second day $secondDate', ({ policy, secondDate, offset }) => {
    const input = deadlineFixture(fixtureSchedule({
      courtCount: 2, dayStartMinute: 480, dayEndMinute: 560,
      breaks: [{ startMinute: 520, durationMinutes: 20 }],
      extraDays: [{ date: secondDate, dayOrder: 2, startMinute: 480, endMinute: 600, breaks: [] }],
    }), [
      { ...beta, buffer: 10 },
      { ...alpha, courts: [1, 2], buffer: 10, pin: { round: 2, start: offset + 480 } },
      { id: '丙', count: 2, courts: [2], buffer: 10, pin: { round: 1, start: 480, court: 2 } },
    ]);
    const rows = scheduledRows(planLockedDivisionBatch({ ...input, schedule: { ...input.schedule, courtSharing: policy } }));
    expect(starts(rows, '甲')).toEqual([480, offset + 480, offset + 530]);
    expect(starts(rows, '乙')).toEqual([offset + 530]);
    expect(rows.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 1)?.courtNo).toBe(1);
    expect(rows.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 3)?.courtNo).toBe(2);
    expectPinsPreserved(rows, input.matches);
  });


  it('uses the already computed filled schedule when both are full and only filled is legal', () => {
    const input = deadlineFixture(fixtureSchedule({
      courtCount: 2, dayStartMinute: 480, dayEndMinute: 660,
    }), [
      { ...alpha, count: 4, courts: [1, 2], minutes: 20, pin: { round: 2, start: 520 } },
      { ...beta, courts: [2], pin: { round: 1, start: 480, court: 2 } },
    ]);
    const onSearch = vi.fn();
    const rows = scheduledRows(planLockedDivisionBatch({
      ...input, schedule: { ...input.schedule, courtSharing: courtSharingModes[2].policy },
    }, { nodeLimit: 0, onSearch }));
    expect(rows).toHaveLength(7);
    expect(rows.filter(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 1)
      .map(({ courtNo, scheduledAt }) => [courtNo, eventMinute(scheduledAt!, date)])).toEqual([[1, 480], [1, 500]]);
    expectPinsPreserved(rows, input.matches);
    expect(onSearch).not.toHaveBeenCalled();
  });

  function fiveMatches() {
    const input = deadlineFixture(fixtureSchedule({ courtCount: 1, dayStartMinute: 480, dayEndMinute: 600 }), [
      { ...alpha, minutes: 20, pin: { round: 2, start: 540 } },
      { ...beta, minutes: 20 },
      { id: '丙', count: 2, minutes: 20 },
    ]);
    withHours(input, '乙', 480, 500);
    withHours(input, '丙', 520, 540);
    return input;
  }

  it.each(courtSharingModes)('backtracks to move the on-time predecessor into the middle slot in $name', ({ policy }) => {
    const input = fiveMatches();
    const onSearch = vi.fn();
    const rows = scheduledRows(planLockedDivisionBatch({
      ...input, schedule: { ...input.schedule, courtSharing: policy },
    }, { onSearch }));
    expect(rows).toHaveLength(5);
    expect(starts(rows, '甲')).toEqual([500, 540, 560]);
    expect(starts(rows, '乙')).toEqual([480]);
    expect(starts(rows, '丙')).toEqual([520]);
    expectPinsPreserved(rows, input.matches);
    expect(onSearch).toHaveBeenCalledExactlyOnceWith({ earliest: 1, latest: 1, backtracking: 24 });
  });

  it.each(courtSharingModes)('stops at the deterministic two-node limit in $name', ({ policy }) => {
    const fixture = fiveMatches();
    const input = { ...fixture, schedule: { ...fixture.schedule, courtSharing: policy } };
    const onSearch = vi.fn();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(planLockedDivisionBatch(input, { nodeLimit: 2, onSearch })).toEqual({
        ok: false, error: 'budget_exhausted', blockedLockedMatches: [],
      });
    }
    expect(onSearch.mock.calls).toEqual(Array.from({ length: 5 }, () => [{ earliest: 1, latest: 1, backtracking: 0 }]));
    expect(planLockedDivisionBatch(input, { nodeLimit: 26 }).ok).toBe(true);
  });

  it.each(courtSharingModes)('keeps the original capacity error when another group simply cannot fit in $name', ({ policy }) => {
    const input = deadlineFixture(fixtureSchedule({ courtCount: 1, dayStartMinute: 480, dayEndMinute: 600 }), [
      { ...alpha, minutes: 5, pin: { round: 2, start: 540, matchNo: 2 } },
      { ...beta, count: 3, minutes: 20 },
    ]);
    const third = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 3)!;
    Object.assign(third, pin(third, 1, 560), { matchNo: 3 });
    withHours(input, '乙', 480, 525);
    input.schedule.courtSharing = policy;
    const onSearch = vi.fn();
    const original = planLockedDivisionBatch(input);
    expect(planLockedDivisionBatch(input, { nodeLimit: 1, onSearch })).toEqual(original);
    expect(onSearch).not.toHaveBeenCalled();
    expect(original).toMatchObject({
      ok: false, error: expect.stringContaining('「乙」有 1 場排不進比賽時間裡'),
      diagnostics: { unplaced: [{ divisionId: '乙', unplaced: 1, reasons: ['day_full'],
        rounds: [{ round: 3, unplaced: 1 }] }] },
      blockedLockedMatches: [],
    });
  });

  it.each(courtSharingModes)('keeps the originally legal positions in $name', ({ policy }) => {
    for (const [specs, expected] of [
      [[alpha, beta], [480, 520, policy.mode === 'alternate' ? 600 : 560, policy.mode === 'alternate' ? 560 : 600]],
      [[{ ...beta, courts: [2] }, alpha], [480, 520, 560, 480]],
      [[alpha, { ...beta, courts: [2] }], [480, 520, 560, 480]],
    ] satisfies Array<[DeadlineFixtureDivision[], number[]]>) {
      const input = deadlineFixture({ ...shared, courts: schedule.courts.slice(0, 2) }, specs);
      input.schedule.courtSharing = policy;
      const onSearch = vi.fn();
      const rows = scheduledRows(planLockedDivisionBatch(input, { nodeLimit: 0, onSearch }));
      expect([...starts(rows, '甲'), ...starts(rows, '乙')]).toEqual(expected);
      expectPinsPreserved(rows, input.matches);
      expect(onSearch).not.toHaveBeenCalled();
    }
  });

  it.each([560, 600])('keeps the original blockers when the only early slot is retained (close %i)', (close) => {
    const input = deadlineFixture({ ...shared, days: [{ ...shared.days[0], endMinute: close }] }, [beta, alpha]);
    Object.assign(input.matches.find(({ stageId }) => stageId === '乙-rr')!, { scheduleLocked: true });
    const onSearch = vi.fn();
    expect(planLockedDivisionBatch({ ...input, onlyDivisionId: '甲' }, { onSearch })).toMatchObject({
      ok: false, error: LOCKED_GENERATION_ERROR,
      diagnostics: { unplaced: [expect.objectContaining({ divisionId: '甲', unplaced: close === 560 ? 2 : 1 })] },
      blockedLockedMatches: [expect.objectContaining({
        matchId: close === 560 ? '甲-rr-rr:g1:r2:m1' : '乙-rr-rr:g1:r1:m1',
        reason: close === 560 ? '比賽先後' : '排不進',
      })],
    });
    expect(onSearch).toHaveBeenCalledExactlyOnceWith({ earliest: 0, latest: 0, backtracking: 0 });
  });

  it('keeps the original chronological blocker when another target pin occupies the only early slot', () => {
    const input = deadlineFixture(shared, [{ ...beta, pin: { round: 1, start: 480 } }, alpha]);
    const onSearch = vi.fn();
    const first = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 2)!;
    expect(planLockedDivisionBatch(input, { onSearch })).toEqual({
      ok: false, error: LOCKED_GENERATION_ERROR,
      blockedLockedMatches: [{ matchId: first.id, matchNo: first.matchNo, divisionId: '甲',
        divisionName: '甲', reason: '比賽先後', source: 'unlockable' }],
    });
    expect(onSearch).toHaveBeenCalledExactlyOnceWith({ earliest: 0, latest: 0, backtracking: 0 });
  });

  it('rejects invalid fixed court numbers and a known team fixed on two courts', () => {
    const input = deadlineFixture({ ...shared, courts: schedule.courts.slice(0, 2) }, [
      { ...beta, pin: { round: 1, start: 480 } }, { ...alpha, courts: [1, 2] },
    ]);
    const pinnedBeta = input.matches.find(({ scheduleLocked }) => scheduleLocked)!;
    const firstAlpha = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 1)!;
    expect(planLockedDivisionBatch({
      ...input, matches: input.matches.map((row) => row === pinnedBeta ? { ...row, courtNo: 3 } : row),
    }, noDeadlineSearch)).toEqual({
      ok: false, error: LOCKED_GENERATION_ERROR,
      blockedLockedMatches: [{ matchId: pinnedBeta.id, matchNo: pinnedBeta.matchNo, divisionId: '乙',
        divisionName: '乙', reason: '衝突', source: 'unlockable' }],
    });

    Object.assign(firstAlpha, pin(firstAlpha, 2, 480), { teamAId: pinnedBeta.teamAId });
    expect(planLockedDivisionBatch(input, noDeadlineSearch)).toEqual({
      ok: false, error: LOCKED_GENERATION_ERROR,
      blockedLockedMatches: [
        { matchId: pinnedBeta.id, matchNo: pinnedBeta.matchNo, divisionId: '乙', divisionName: '乙', reason: '衝突', source: 'unlockable' },
        { matchId: firstAlpha.id, matchNo: firstAlpha.matchNo, divisionId: '甲', divisionName: '甲', reason: '衝突', source: 'unlockable' },
      ],
    });
  });

  function swissFixture() {
    const resources = { ...shared, courts: schedule.courts.slice(0, 2) };
    const input = generationToPlan({
      tournamentId, resources, drawSnapshots: { '甲-rr': drawSwissOrder(teamsOf(4, 2), () => 0.5) },
      divisions: [
        { id: '乙', courts: [1], format: 'round_robin', minutes: 40, bufferMinutes: 0 },
        { id: '甲', courts: [1, 2], format: 'swiss', minutes: 20, bufferMinutes: 10 },
        { id: '丙', courts: [2], format: 'round_robin', minutes: 50, bufferMinutes: 10 },
      ].map(({ id, courts, format, minutes, bufferMinutes }, index) => ({
        division: fixtureDivisionWith(resources.days, {
          id, name: id, divisionOrder: index + 1, courtNos: courts,
        }),
        stages: [stageOf(`${id}-rr`, 1, id, format === 'swiss' ? 'swiss' : 'round_robin', {
          pointsToWin: 13,
          ...(format === 'swiss' ? { roundCount: 3 } : { groupCount: 1 }),
          time: { mode: 'timed', minutes, bufferMinutes },
        }, id)],
        roster: teamsOf(format === 'swiss' ? 4 : 2, index + 1),
      })),
    });
    const gamma = input.matches.find(({ stageId }) => stageId === '丙-rr')!;
    Object.assign(gamma, pin(gamma, 2, 480));
    return input;
  }

  it('holds the full court interval for Swiss reservations across rounds', () => {
    const input = swissFixture();
    const reserved = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 2)!;
    Object.assign(reserved, pin(reserved, 1, 550));
    const onSearch = vi.fn();
    const rows = scheduledRows(planLockedDivisionBatch(input, { onSearch }));
    const swiss = rows.filter(({ stageId }) => stageId === '甲-rr');
    expect(swiss.filter(({ roundNo }) => roundNo === 1).map(({ scheduledAt }) => eventMinute(scheduledAt!, date)))
      .toEqual([480, 510]);
    expect(swiss.filter(({ roundNo }) => roundNo === 3).map(({ scheduledAt }) => eventMinute(scheduledAt!, date)))
      .toEqual([580, 610]);
    expectPinsPreserved(rows, input.matches);
    expect(onSearch).toHaveBeenCalledOnce();
  });

  it('adopts the stored Swiss sides when regenerating a legacy schedule with a locked opening match', () => {
    const input = swissFixture();
    const opening = input.matches.filter(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 1);
    const locked = opening[0];
    [locked.teamAId, locked.teamBId] = [locked.teamBId, locked.teamAId];
    locked.scheduleLocked = true;
    const rng = vi.fn(() => () => 0.2);
    const legacy = { ...input, drawSnapshots: {}, onlyDivisionId: '甲', rng,
      matches: input.matches.filter(({ stageId }) => stageId === '甲-rr') };
    const result = planLockedDivisionBatch(legacy, noDeadlineSearch);
    if (!result.ok) throw new Error(result.error);
    expect(result.generated[0].drawSnapshot).toMatchObject({ kind: 'swiss' });
    expect(result.generated[0].rows.find(({ match_key }) => match_key === locked.matchKey)).toMatchObject({
      team_a_id: locked.teamAId, team_b_id: locked.teamBId, court_no: locked.courtNo,
      scheduled_at: locked.scheduledAt, match_no: locked.matchNo,
    });
    expect(rng).not.toHaveBeenCalled();
    expect(planLockedDivisionBatch({ ...legacy, matches: legacy.matches.filter(({ id }) => id !== opening[1].id) }, noDeadlineSearch))
      .toMatchObject({ ok: false, error: expect.stringContaining('請先清除') });
  });

  it('skips search for a fixed contradiction through an intervening reserved round', () => {
    const input = swissFixture();
    const first = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 1)!;
    const third = input.matches.find(({ stageId, roundNo }) => stageId === '甲-rr' && roundNo === 3)!;
    Object.assign(first, pin(first, 1, 530));
    Object.assign(third, pin(third, 2, 570));
    expect(planLockedDivisionBatch(input, noDeadlineSearch)).toMatchObject({
      ok: false,
      error: LOCKED_GENERATION_ERROR,
      blockedLockedMatches: expect.arrayContaining([expect.objectContaining({ matchId: third.id, reason: '排不進' })]),
    });
  });

  function peak(dataset: ReturnType<typeof f3bUnpinnedDatasets>[number], pinCount: 'one' | 'all', exhaust = false) {
    const input = generationToPlan(dataset.input);
    const stageOrder = new Map(input.stages.map(({ id, stageOrder }) => [id, stageOrder]));
    const eventDate = input.schedule.days[0].date;
    const compare = (a: ScheduleEditMatch, b: ScheduleEditMatch) => {
      const aRef = matchRef(a.stageId, a.matchKey);
      const bRef = matchRef(b.stageId, b.matchKey);
      return eventMinute(b.scheduledAt!, eventDate) - eventMinute(a.scheduledAt!, eventDate)
        || a.courtNo! - b.courtNo! || (aRef < bRef ? -1 : aRef > bRef ? 1 : 0);
    };
    const divisions = pinCount === 'all' ? input.schedule.divisions
      : [input.schedule.divisions[dataset.name === 'starfield-shared' ? 2 : 0]];
    for (const division of divisions) {
      const stages = new Set(input.stages.filter(({ divisionId }) => division.id === divisionId).map(({ id }) => id));
      const candidates = input.matches.filter(({ stageId, courtNo, scheduledAt, roundNo }) =>
        stages.has(stageId) && courtNo !== null && scheduledAt !== null && (roundNo >= 2 || stageOrder.get(stageId)! >= 2));
      for (const row of candidates.sort(compare).slice(0, pinCount === 'all' ? 3 : 1)) row.scheduleLocked = true;
    }
    if (exhaust) {
      const last = input.matches.find(({ stageId, matchKey }) =>
        stageId === '00000000-0000-4000-8000-000057adadc0' && matchKey === 'pl:p3-4')!;
      expect(last).toMatchObject({ scheduleLocked: true, courtNo: 3 });
      expect(eventMinute(last.scheduledAt!, eventDate)).toBe(2590);
      last.scheduledAt = eventTimestamp(eventDate, 2595);
    }
    return input;
  }

  const [seed, , sharedStarfield] = f3bUnpinnedDatasets();
  it.each(courtSharingModes.slice(1))('preserves all pinned rows on the large draws in $name', ({ policy }) => {
    for (const [dataset, pinCount, count, matches] of [
      [seed, 'one', 1, 338], [seed, 'all', 21, 338], [sharedStarfield, 'all', 9, 132],
    ] as const) {
      const input = peak(dataset, pinCount);
      input.schedule.courtSharing = policy;
      expect(input.matches.filter(({ scheduleLocked }) => scheduleLocked)).toHaveLength(count);
      const rows = scheduledRows(planLockedDivisionBatch(input));
      expect(rows).toHaveLength(matches);
      expectPinsPreserved(rows, input.matches);
    }
  });

  it.each([false, true])('F3b peak planner measurement (exhaustion: %s)', (exhaust) => {
    const input = peak(seed, 'all', exhaust);
    input.schedule.courtSharing = courtSharingModes[2].policy;
    const onSearch = vi.fn();
    const reference = planLockedDivisionBatch(input, { onSearch });
    if (exhaust) {
      expect(reference).toEqual({ ok: false, error: 'budget_exhausted', blockedLockedMatches: [] });
    } else {
      expectPinsPreserved(scheduledRows(reference), input.matches);
    }
    const run = () => {
      const start = performance.now();
      const outcome = planLockedDivisionBatch(input, { onSearch });
      const elapsed = performance.now() - start;
      expect(outcome).toEqual(reference);
      return elapsed;
    };
    for (let i = 1; i < 5; i += 1) run();
    const times = Array.from({ length: 25 }, run).sort((a, b) => a - b);
    const stats = onSearch.mock.calls[0]?.[0];
    expect(onSearch.mock.calls).toEqual(Array.from({ length: 30 }, () => [stats]));
    const count = stats.earliest + stats.latest + stats.backtracking;
    if (exhaust) expect(count).toBe(4096);
    else expect(count).toBeGreaterThan(0);
    console.info(`F3b peak ${exhaust ? 'exhausted' : 'success'}: ${JSON.stringify(stats)} (${count} nodes), median ${times[12].toFixed(2)} ms, max ${times[24].toFixed(2)} ms`);
    expect(times[24]).toBeLessThan(1000);
  }, 60_000);
});
