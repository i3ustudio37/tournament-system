/** #19 B6: overall placements (plan §2.4 example). */
import { describe, expect, it } from 'vitest';

import { fixtureSchedule } from '@/lib/divisions/fixtures';
import type { Team } from '@/lib/engine';

import { generateTournamentSchedule } from './generate';
import { deriveOverallPlacements, overallPlaceLabel } from './overall';
import { planStagePropagation } from './propagate';
import { classifyMatch } from './results';
import { matchRef } from './schedule';
import type { MatchRecord, StageRecord } from './types';

const TIME = { mode: 'timed' as const, minutes: 30, bufferMinutes: 5 };

function fixture(finalRankingRule?: 'bands-v1' | 'scope-only') {
  const teams: (Team & { teamNo: number })[] = Array.from({ length: 16 }, (_unused, index) => ({
    id: `${String(index + 1).padStart(2, '0')}000000-0000-4000-8000-000000000000`,
    name: `T${String(index + 1).padStart(2, '0')}`,
    seed: index + 1,
    teamNo: index + 1,
  }));
  const groups: StageRecord = {
    id: 'stage-rr', stageOrder: 1, name: '預賽', format: 'round_robin', divisionId: 'div-1', status: 'active',
    config: { format: 'round_robin', pointsToWin: 13, groupCount: 4, advanceCount: 8, time: TIME },
  };
  const final: StageRecord = {
    id: 'stage-se', stageOrder: 2, name: '決賽', format: 'single_elim', divisionId: 'div-1', status: 'active',
    config: {
      format: 'single_elim', pointsToWin: 13, placementScope: 4, advanceCount: null, time: TIME,
      ...(finalRankingRule === undefined ? {} : { finalRankingRule }),
    },
  };
  const schedule = fixtureSchedule({ courtCount: 8 });
  const generated = generateTournamentSchedule({
    tournamentId: 't', resources: schedule,
    divisions: [{ division: schedule.divisions[0], stages: [groups, final], roster: teams }],
  });
  if (!generated.ok) throw new Error(generated.error);
  const rows = (stage: StageRecord, index: number): MatchRecord[] => generated.stages[index].rows.map((row) => ({
    id: `${stage.id}-${row.match_key}`, stageId: stage.id, matchKey: row.match_key, roundNo: row.round_no,
    groupNo: row.group_no ?? null, teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
    scoreA: null, scoreB: null, matchNo: row.match_no ?? null, courtNo: row.court_no ?? null,
    scheduledAt: row.scheduled_at ?? null, exactTime: row.exact_time ?? false,
    conditional: row.conditional ?? false, status: 'pending',
  }));
  return { teams, groups, final, rr: rows(groups, 0), se: rows(final, 1) };
}

/** Lower team number wins every match, 13:5. */
const winner = (a: string, b: string) => (a < b ? 'a' : 'b');
function score(match: MatchRecord): MatchRecord {
  const aWins = winner(match.teamAId!, match.teamBId!) === 'a';
  return { ...match, scoreA: aWins ? 13 : 5, scoreB: aWins ? 5 : 13, status: 'done' };
}

function playElimination(stage: StageRecord, start: MatchRecord[]): MatchRecord[] {
  let matches = start;
  for (let pass = 0; pass < 40; pass += 1) {
    const plan = planStagePropagation(stage, matches);
    const voided = new Set(plan.voided);
    const updates = new Map(plan.updates.map((update) => [update.matchId, update]));
    matches = matches.map((entry) => {
      const update = updates.get(entry.id);
      return update === undefined ? entry : { ...entry, teamAId: update.teamAId, teamBId: update.teamBId };
    });
    const next = matches.find((entry) => !voided.has(matchRef(entry.stageId, entry.matchKey))
      && classifyMatch(entry).kind === 'playable' && entry.status !== 'done');
    if (next === undefined) return matches;
    matches = matches.map((entry) => (entry.id === next.id ? score(entry) : entry));
  }
  throw new Error('elimination did not finish');
}

describe('deriveOverallPlacements', () => {
  it('only for bands-v1 on the last stage', () => {
    const { teams, groups, final, rr, se } = fixture('scope-only');
    expect(deriveOverallPlacements({ stages: [groups, final], matches: [...rr, ...se], entries: [], teams })).toBeNull();
    const legacy = fixture();
    expect(deriveOverallPlacements({ stages: [legacy.groups, legacy.final], matches: [], entries: [], teams })).toBeNull();
  });

  it('plan §2.4: 1–4 by matches, quarter-final losers tie 5–8, group thirds 9–12, fourths 13–16', () => {
    const { teams, groups, final, rr, se } = fixture('bands-v1');
    const playedRr = rr.map(score);
    // Group entries from the generated draw.
    const rrEntries = [...new Set(playedRr.flatMap((m) => [m.teamAId!, m.teamBId!]))].map((teamId) => ({
      stageId: groups.id, teamId,
      groupNo: playedRr.find((m) => m.teamAId === teamId || m.teamBId === teamId)!.groupNo,
      seedInStage: null,
    }));
    // The top two of every group advance (lowest team numbers in each group).
    const byGroup = new Map<number, string[]>();
    for (const entry of rrEntries) {
      const list = byGroup.get(entry.groupNo!) ?? [];
      list.push(entry.teamId);
      byGroup.set(entry.groupNo!, list);
    }
    const qualifiers = [...byGroup.values()].flatMap((ids) => [...ids].sort().slice(0, 2)).sort();
    const seEntries = qualifiers.map((teamId, index) => ({ stageId: final.id, teamId, groupNo: null, seedInStage: index + 1 }));

    // Before advancement: the final's eight places are pending, nothing is complete.
    const pending = deriveOverallPlacements({
      stages: [groups, final], matches: [...playedRr, ...se], entries: rrEntries, teams,
    })!;
    expect(pending.complete).toBe(false);

    // Fill the quarter-finals 1v8, 4v5, 2v7, 3v6 by seed and play everything.
    const firstRound = se.filter((m) => m.matchKey.startsWith('se:r1:')).sort((x, y) => x.matchKey.localeCompare(y.matchKey));
    const pairs = [[0, 7], [3, 4], [1, 6], [2, 5]];
    const seeded = se.map((m) => {
      const index = firstRound.indexOf(m);
      return index === -1 ? m : { ...m, teamAId: qualifiers[pairs[index][0]], teamBId: qualifiers[pairs[index][1]] };
    });
    const playedSe = playElimination(final, seeded);

    const overall = deriveOverallPlacements({
      stages: [groups, final], matches: [...playedRr, ...playedSe], entries: [...rrEntries, ...seEntries], teams,
    })!;
    expect(overall.complete).toBe(true);
    expect(overall.places).toHaveLength(16);
    const bands = [...new Set(overall.places.map((p) => `${p.place}-${p.bandEnd ?? p.place}`))];
    expect(bands).toEqual(['1-1', '2-2', '3-3', '4-4', '5-8', '9-12', '13-16']);
    // Group thirds are exactly the third-lowest number of each group.
    const thirds = [...byGroup.values()].map((ids) => [...ids].sort()[2]).sort();
    expect(overall.places.filter((p) => p.place === 9).map((p) => p.teamId).sort()).toEqual(thirds);
    expect(overallPlaceLabel(overall.places.find((p) => p.place === 9)!)).toBe('第 9–12 名（並列）');
    expect(overallPlaceLabel(overall.places[0])).toBe('第 1 名');
  });

  it('a single round robin stage: places are its ranks, ties share a band', () => {
    const teams = ['a', 'b', 'c'].map((id, index) => ({ id, name: id, teamNo: index + 1, seed: null }));
    const stage: StageRecord = {
      id: 's', stageOrder: 1, name: '循環', format: 'round_robin', divisionId: 'd', status: 'active',
      config: { format: 'round_robin', pointsToWin: 13, groupCount: 1, advanceCount: null, time: TIME, finalRankingRule: 'bands-v1', tiebreakRule: 'h2h-ratio-v1' },
    };
    const m = (key: string, a: string, sa: number, sb: number, b: string): MatchRecord => ({
      id: key, stageId: 's', matchKey: key, roundNo: 1, groupNo: 1, teamAId: a, teamBId: b, scoreA: sa, scoreB: sb,
      matchNo: 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false, status: 'done',
    });
    const cycle = [m('rr:g1:r1:m1', 'a', 13, 7, 'b'), m('rr:g1:r2:m1', 'b', 13, 7, 'c'), m('rr:g1:r3:m1', 'c', 13, 7, 'a')];
    const tied = deriveOverallPlacements({ stages: [stage], matches: cycle, entries: [], teams })!;
    expect(tied.places.map((p) => [p.teamId, p.place, p.bandEnd])).toEqual([['a', 1, 3], ['b', 1, 3], ['c', 1, 3]]);
    const unfinished = deriveOverallPlacements({
      stages: [stage], matches: [cycle[0], { ...cycle[1], status: 'pending', scoreA: null, scoreB: null }, cycle[2]], entries: [], teams,
    })!;
    expect(unfinished.complete).toBe(false);
    expect(unfinished.places).toEqual([]);
  });
});

describe('deriveOverallPlacements — pending later stages', () => {
  it('four stages, only the first finished: its eliminated teams sit behind every later entrant', () => {
    const teams = Array.from({ length: 8 }, (_unused, index) => ({
      id: `t${index + 1}`, name: `T${index + 1}`, teamNo: index + 1, seed: null,
    }));
    const rr = (id: string, order: number, groupCount: number, advanceCount: number | null, extra = {}): StageRecord => ({
      id, stageOrder: order, name: id, format: 'round_robin', divisionId: 'd', status: 'active',
      config: { format: 'round_robin', pointsToWin: 13, groupCount, advanceCount, time: TIME, ...extra },
    });
    const s1 = rr('s1', 1, 2, 6);
    const s2 = rr('s2', 2, 1, 4);
    const s3 = rr('s3', 3, 1, 2);
    const s4: StageRecord = {
      id: 's4', stageOrder: 4, name: 's4', format: 'single_elim', divisionId: 'd', status: 'active',
      config: { format: 'single_elim', pointsToWin: 13, placementScope: 2, advanceCount: null, time: TIME, finalRankingRule: 'bands-v1' },
    };
    // s1: groups {t1..t4}, {t5..t8}; lower number wins every match.
    let k = 0;
    const matches: MatchRecord[] = [];
    for (const group of [[1, 2, 3, 4], [5, 6, 7, 8]]) {
      for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) {
        k += 1;
        matches.push({
          id: `m${k}`, stageId: 's1', matchKey: `rr:g${group[0] < 5 ? 1 : 2}:r${k}:m1`, roundNo: k,
          groupNo: group[0] < 5 ? 1 : 2, teamAId: `t${group[i]}`, teamBId: `t${group[j]}`, scoreA: 13, scoreB: 5,
          matchNo: k, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false, status: 'done',
        });
      }
    }
    // s2 has its six entrants and an unplayed match.
    const advanced = ['t1', 't2', 't3', 't5', 't6', 't7'];
    matches.push({
      id: 'p1', stageId: 's2', matchKey: 'rr:g1:r1:m1', roundNo: 1, groupNo: 1, teamAId: 't1', teamBId: 't2',
      scoreA: null, scoreB: null, matchNo: 99, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false, status: 'pending',
    });
    const entries = [
      ...teams.map((team) => ({ stageId: 's1', teamId: team.id, groupNo: Number(team.id.slice(1)) < 5 ? 1 : 2, seedInStage: null })),
      ...advanced.map((teamId, index) => ({ stageId: 's2', teamId, groupNo: null, seedInStage: index + 1 })),
    ];
    const overall = deriveOverallPlacements({ stages: [s1, s2, s3, s4], matches, entries, teams })!;
    expect(overall.complete).toBe(false);
    expect(overall.places.map((p) => [p.teamId, p.place, p.bandEnd])).toEqual([
      ['t4', 7, 8],
      ['t8', 7, 8],
    ]);
  });
});

/** 取消資格 (ADR 0019, amended 2026-10-22): no place, no position, listed separately. */
describe('deriveOverallPlacements — 取消資格', () => {
  const done = (id: string, stageId: string, a: string, b: string, groupNo: number, roundNo: number): MatchRecord => ({
    id, stageId, matchKey: `rr:g${groupNo}:r${roundNo}:${id}`, roundNo, groupNo, teamAId: a, teamBId: b,
    scoreA: 13, scoreB: 5, matchNo: roundNo, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false, status: 'done',
  });
  const roundRobin = (id: string, order: number, groupCount: number, advanceCount: number | null, extra = {}): StageRecord => ({
    id, stageOrder: order, name: id, format: 'round_robin', divisionId: 'd', status: 'active',
    config: { format: 'round_robin', pointsToWin: 13, groupCount, advanceCount, time: TIME, ...extra },
  });
  /** Lower team number wins every match of a group. */
  const groupMatches = (stageId: string, groupNo: number, ids: string[]): MatchRecord[] => {
    const out: MatchRecord[] = [];
    let n = 0;
    for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) {
      n += 1;
      out.push(done(`${stageId}-g${groupNo}-${n}`, stageId, ids[i]!, ids[j]!, groupNo, n));
    }
    return out;
  };
  const named = (ids: string[]) => ids.map((id, index) => ({ id, name: id.toUpperCase(), teamNo: index + 1, seed: null }));
  const summary = (overall: NonNullable<ReturnType<typeof deriveOverallPlacements>>) =>
    overall.places.map((place) => [place.teamId, place.place, place.bandEnd]);

  /**
   * Stage 1: one group t1..t6, lower number wins, the top four advance — except
   * t3, who is disqualified and replaced by t5 (who takes the seat). The
   * final stage is a round robin of t1, t2, t4, t5 (lower number wins).
   */
  function twoStages() {
    const teams = named(['t1', 't2', 't3', 't4', 't5', 't6']);
    const s1 = roundRobin('s1', 1, 1, 4);
    const s2 = roundRobin('s2', 2, 1, null, { finalRankingRule: 'bands-v1' });
    const matches = [
      ...groupMatches('s1', 1, ['t1', 't2', 't3', 't4', 't5', 't6']),
      ...groupMatches('s2', 1, ['t1', 't2', 't4', 't5']),
    ];
    const entries = [
      ...teams.map((team) => ({ stageId: 's1', teamId: team.id, groupNo: 1, seedInStage: null })),
      ...['t1', 't2', 't4', 't5'].map((teamId, index) => ({ stageId: 's2', teamId, groupNo: 1, seedInStage: index + 1 })),
    ];
    return { teams, stages: [s1, s2], matches, entries };
  }

  it('without a disqualified team the removed team is just an eliminated one', () => {
    const overall = deriveOverallPlacements(twoStages())!;
    expect(overall.complete).toBe(true);
    expect(summary(overall)).toEqual([['t1', 1, null], ['t2', 2, null], ['t4', 3, null], ['t5', 4, null], ['t3', 5, null], ['t6', 6, null]]);
    expect(overall.disqualified).toEqual([]);
  });

  it('a disqualified team has no place, takes no position, and is listed apart', () => {
    const overall = deriveOverallPlacements({ ...twoStages(), disqualifiedTeamIds: new Set(['t3']) })!;
    expect(overall.complete).toBe(true);
    expect(summary(overall)).toEqual([['t1', 1, null], ['t2', 2, null], ['t4', 3, null], ['t5', 4, null], ['t6', 5, null]]);
    expect(overall.disqualified).toEqual(['t3']);
  });

  it('removing the record (an empty set) puts the team back on its place', () => {
    const input = twoStages();
    const withRecord = deriveOverallPlacements({ ...input, disqualifiedTeamIds: new Set(['t3']) })!;
    const reverted = deriveOverallPlacements({ ...input, disqualifiedTeamIds: new Set() })!;
    expect(summary(withRecord)).not.toEqual(summary(reverted));
    expect(summary(reverted)).toEqual(summary(deriveOverallPlacements(input)!));
  });

  it('a disqualified team inside the final stage moves the teams behind it up', () => {
    const overall = deriveOverallPlacements({ ...twoStages(), disqualifiedTeamIds: new Set(['t2']) })!;
    expect(summary(overall)).toEqual([['t1', 1, null], ['t4', 2, null], ['t5', 3, null], ['t3', 4, null], ['t6', 5, null]]);
    expect(overall.disqualified).toEqual(['t2']);
  });

  it('a tied band shrinks without leaving a hole, and a band left empty disappears', () => {
    const teams = named(['a', 'b', 'c']);
    const stage = roundRobin('s', 1, 1, null, { finalRankingRule: 'bands-v1', tiebreakRule: 'h2h-ratio-v1' });
    const m = (key: string, a: string, sa: number, sb: number, b: string): MatchRecord => ({
      ...done(key, 's', a, b, 1, 1), scoreA: sa, scoreB: sb,
    });
    // a beats b, b beats c, c beats a: all three tie for first.
    const matches = [m('x1', 'a', 13, 7, 'b'), m('x2', 'b', 13, 7, 'c'), m('x3', 'c', 13, 7, 'a')];
    const one = deriveOverallPlacements({ stages: [stage], matches, entries: [], teams, disqualifiedTeamIds: new Set(['b']) })!;
    expect(summary(one)).toEqual([['a', 1, 2], ['c', 1, 2]]);
    expect(one.disqualified).toEqual(['b']);
    const all = deriveOverallPlacements({ stages: [stage], matches, entries: [], teams, disqualifiedTeamIds: new Set(['a', 'b', 'c']) })!;
    expect(all.places).toEqual([]);
    expect(all.disqualified).toEqual(['a', 'b', 'c']);
  });

  it('lists only this division\'s teams, whatever the set holds', () => {
    const input = twoStages();
    const other = deriveOverallPlacements({ ...input, disqualifiedTeamIds: new Set(['team-of-another-division']) })!;
    expect(other.disqualified).toEqual([]);
    expect(summary(other)).toEqual(summary(deriveOverallPlacements(input)!));
    // Two divisions side by side: each answers for its own teams.
    const mixed = deriveOverallPlacements({ ...input, disqualifiedTeamIds: new Set(['t3', 'team-of-another-division']) })!;
    expect(mixed.disqualified).toEqual(['t3']);
  });

  it('sorts the disqualified teams by name', () => {
    const input = twoStages();
    const overall = deriveOverallPlacements({ ...input, disqualifiedTeamIds: new Set(['t6', 't3']) })!;
    expect(overall.disqualified).toEqual(['t3', 't6']);
  });

  it('while the final stage is unfinished: complete stays false, the list is still shown', () => {
    const input = twoStages();
    const unplayed = input.matches.map((match) => match.stageId === 's2'
      ? { ...match, scoreA: null, scoreB: null, status: 'pending' as const }
      : match);
    const overall = deriveOverallPlacements({ ...input, matches: unplayed, disqualifiedTeamIds: new Set(['t3']) })!;
    expect(overall.complete).toBe(false);
    // The final's four places are pending (position 4), t3 takes none: t6 is 5th.
    expect(summary(overall)).toEqual([['t6', 5, null]]);
    expect(overall.disqualified).toEqual(['t3']);
    // Not disqualified, the same eliminated pair would sit on 5 and 6.
    expect(summary(deriveOverallPlacements({ ...input, matches: unplayed })!)).toEqual([['t3', 5, null], ['t6', 6, null]]);
  });

  /**
   * Three stages, the later two not played yet. t3 was disqualified out of
   * stage 1 and t4 took the seat. The pending sizes are what the later stages
   * hold (6 and 4): the disqualified team is in neither, so nothing is taken off
   * them, and t4 — the replacement — keeps the position of the seat it took.
   */
  it('three stages, the later two pending: exact places, no double shift', () => {
    const teams = named(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8']);
    const s1 = roundRobin('s1', 1, 2, 6);
    const s2 = roundRobin('s2', 2, 1, 4);
    const s3: StageRecord = {
      id: 's3', stageOrder: 3, name: 's3', format: 'single_elim', divisionId: 'd', status: 'active',
      config: { format: 'single_elim', pointsToWin: 13, placementScope: 2, advanceCount: null, time: TIME, finalRankingRule: 'bands-v1' },
    };
    const matches = [
      ...groupMatches('s1', 1, ['t1', 't2', 't3', 't4']),
      ...groupMatches('s1', 2, ['t5', 't6', 't7', 't8']),
      // Stage 2 has its six entrants and nothing played.
      { ...done('p1', 's2', 't1', 't2', 1, 1), scoreA: null, scoreB: null, status: 'pending' as const },
    ];
    const entries = [
      ...teams.map((team) => ({ stageId: 's1', teamId: team.id, groupNo: Number(team.id.slice(1)) < 5 ? 1 : 2, seedInStage: null })),
      ...['t1', 't2', 't4', 't5', 't6', 't7'].map((teamId, index) => ({ stageId: 's2', teamId, groupNo: 1, seedInStage: index + 1 })),
    ];
    const input = { stages: [s1, s2, s3], matches, entries, teams };

    const overall = deriveOverallPlacements({ ...input, disqualifiedTeamIds: new Set(['t3']) })!;
    expect(overall.complete).toBe(false);
    // Positions 1–4 are stage 3's (pending), 5–6 are stage 2's (pending): t8, the only
    // team stage 1 eliminated, is 7th. t3 is not placed; t4 sits in stage 2, not here.
    expect(summary(overall)).toEqual([['t8', 7, null]]);
    expect(overall.disqualified).toEqual(['t3']);

    // The same data without the record: t3 would hold 7th and t8 would be 8th.
    expect(summary(deriveOverallPlacements(input)!)).toEqual([['t3', 7, null], ['t8', 8, null]]);
  });
});


describe('scope 1 single-elimination overall placements', () => {
  it('places the runner-up before the two semifinal losers', () => {
    const teams = ['t1', 't2', 't3', 't4'].map((id, i) => ({ id, name: id, teamNo: i + 1, seed: i + 1 }));
    const stage: StageRecord = {
      id: 'final', divisionId: 'division', stageOrder: 1, name: '決賽', format: 'single_elim', status: 'active',
      config: { format: 'single_elim', pointsToWin: 13, time: TIME, placementScope: 1, finalRankingRule: 'bands-v1' },
    };
    const matches: MatchRecord[] = [
      ['se:r1:m1', 't1', 't4'], ['se:r1:m2', 't2', 't3'], ['se:r2:m1', 't1', 't2'],
    ].map(([key, a, b], i) => ({
      id: key, stageId: stage.id, matchKey: key, roundNo: i === 2 ? 2 : 1, groupNo: null,
      teamAId: a, teamBId: b, scoreA: 13, scoreB: 7, status: 'done',
      matchNo: i + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
    }));
    const overall = deriveOverallPlacements({ stages: [stage], matches, teams,
      entries: teams.map((team) => ({ stageId: stage.id, teamId: team.id, groupNo: null, seedInStage: team.seed })),
    });
    expect(overall).toMatchObject({ complete: true, places: [
      { teamId: 't1', place: 1, bandEnd: null }, { teamId: 't2', place: 2, bandEnd: null },
      { teamId: 't3', place: 3, bandEnd: 4 }, { teamId: 't4', place: 3, bandEnd: 4 },
    ] });
  });
});
