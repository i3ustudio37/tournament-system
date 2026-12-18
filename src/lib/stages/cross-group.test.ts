/** #19 B5: cross-group comparison, contested places and equal-place seeding. */
import { describe, expect, it } from 'vitest';

import { compareAcrossGroups, fillBestNext, type AdvancementQualifier } from '@/lib/engine';

import { planAdvancement, planEliminationAdvancement } from './advance';
import { crossGroupComparator, reorderEqualRankRuns, stageTeamLines } from './cross-group';
import { buildStageStandings } from './results';
import { readTieResolutionRow } from './tie-resolution-records';
import type { MatchRecord, StageRecord } from './types';

let k = 0;
function m(group: number, a: string, sa: number, sb: number, b: string): MatchRecord {
  k += 1;
  return {
    id: `m${k}`, stageId: 'rr', matchKey: `rr:g${group}:r${k}:m1`, roundNo: k, groupNo: group,
    teamAId: a, teamBId: b, scoreA: sa, scoreB: sb, matchNo: k, courtNo: 1,
    scheduledAt: '2026-10-10T09:00:00+08:00', exactTime: true, conditional: false, status: 'done',
  };
}

const TEAMS = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4', 'b5'].map((id) => ({ id, name: id.toUpperCase(), seed: null }));
const ENTRIES = TEAMS.map((team) => ({ teamId: team.id, groupNo: team.id.startsWith('a') ? 1 : 2 }));

// Plan §2.2: A (4 teams) third 1 of 3, B (5 teams) third 2 of 4.
const MATCHES = [
  m(1, 'a1', 13, 5, 'a2'), m(1, 'a1', 13, 5, 'a3'), m(1, 'a1', 13, 5, 'a4'),
  m(1, 'a2', 13, 5, 'a3'), m(1, 'a2', 13, 5, 'a4'), m(1, 'a3', 13, 7, 'a4'),
  m(2, 'b1', 13, 1, 'b2'), m(2, 'b1', 13, 1, 'b3'), m(2, 'b1', 13, 1, 'b4'), m(2, 'b1', 13, 1, 'b5'),
  m(2, 'b2', 13, 1, 'b3'), m(2, 'b2', 13, 1, 'b4'), m(2, 'b2', 13, 1, 'b5'),
  m(2, 'b3', 13, 11, 'b4'), m(2, 'b3', 13, 11, 'b5'), m(2, 'b4', 13, 11, 'b5'),
];

function stage(config: Partial<StageRecord['config']> = {}): StageRecord {
  return {
    id: 'rr', stageOrder: 1, name: '預賽', format: 'round_robin', divisionId: 'd', status: 'active',
    config: {
      format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      groupCount: 2, advanceCount: 5, ...config,
    },
  };
}
const plan = (config: Partial<StageRecord['config']> = {}, matches = MATCHES, records = []) =>
  planAdvancement(buildStageStandings({ manualRankings: [], stage: stage(config), matches, teams: TEAMS, entries: ENTRIES, tieResolutions: records }));

describe('compareAcrossGroups', () => {
  it('win rate first, independent of group size', () => {
    expect(compareAcrossGroups('h2h-ratio-v1',
      { played: 4, won: 2, pointsFor: 45, pointsAgainst: 42 },
      { played: 3, won: 1, pointsFor: 30, pointsAgainst: 35 })).toBeLessThan(0);
  });

  it('then ratio under the ratio rule, per-match difference otherwise', () => {
    const a = { played: 4, won: 2, pointsFor: 30, pointsAgainst: 35 };
    const b = { played: 4, won: 2, pointsFor: 45, pointsAgainst: 42 };
    expect(compareAcrossGroups('h2h-ratio-v1', a, b)).toBeGreaterThan(0);
    // per match: a -1.25, b +0.75
    expect(compareAcrossGroups('diff-v1', a, b)).toBeGreaterThan(0);
    // Same ratio 1/1, then per-match difference is 0 for both, then per-match points.
    expect(compareAcrossGroups('h2h-diff-v1',
      { played: 2, won: 1, pointsFor: 20, pointsAgainst: 20 },
      { played: 4, won: 2, pointsFor: 40, pointsAgainst: 40 })).toBe(0);
  });

  it('a team that has not played sits behind', () => {
    expect(compareAcrossGroups('diff-v1',
      { played: 0, won: 0, pointsFor: 0, pointsAgainst: 0 },
      { played: 1, won: 0, pointsFor: 0, pointsAgainst: 13 })).toBeGreaterThan(0);
  });
});

describe('planAdvancement with stats-v1', () => {
  it('manual (and no key) leaves the contested place to the organizer, as before', () => {
    for (const config of [{}, { crossGroupRule: 'manual' as const }]) {
      const result = plan(config);
      expect(result.openPlaces).toBe(1);
      expect(result.contenders.map((c) => c.teamId).sort()).toEqual(['a3', 'b3']);
      expect(result.autoAwarded).toBeUndefined();
    }
  });

  it('stats-v1 awards the best third by win rate (B, 2/4 over A, 1/3)', () => {
    const result = plan({ crossGroupRule: 'stats-v1', tiebreakRule: 'h2h-ratio-v1' });
    expect(result.blockedReason).toBeNull();
    expect(result.openPlaces).toBe(0);
    expect(result.contenders).toEqual([]);
    expect(result.autoAwarded?.map((c) => c.teamId)).toEqual(['b3']);
    expect(result.qualified.map((c) => c.teamId)).toContain('b3');
  });

  it('seeds equal places by the comparison: B1 (4/4) before A1 (3/3)? both 100%, then ratio', () => {
    const result = plan({ crossGroupRule: 'stats-v1', tiebreakRule: 'h2h-ratio-v1' });
    // a1 39/15 = 2.6, b1 52/4 = 13 → B1 is seed 1.
    expect(result.qualified.map((c) => c.teamId).slice(0, 2)).toEqual(['b1', 'a1']);
    // Legacy seeding keeps group order for equal places.
    expect(plan().qualified.map((c) => c.teamId).slice(0, 2)).toEqual(['a1', 'b1']);
  });

  it('a level tie across the cut stays with the organizer unless a cross-group record orders it', () => {
    // Make A's third mirror B's third exactly per match: 2 of 4 is impossible
    // for A (3 matches), so compare two equal 4-team groups instead.
    const teams = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4'];
    const sym = (g: number, p: string) => [
      m(g, `${p}1`, 13, 5, `${p}2`), m(g, `${p}1`, 13, 5, `${p}3`), m(g, `${p}1`, 13, 5, `${p}4`),
      m(g, `${p}2`, 13, 5, `${p}3`), m(g, `${p}2`, 13, 5, `${p}4`), m(g, `${p}3`, 13, 7, `${p}4`),
    ];
    const matches = [...sym(1, 'a'), ...sym(2, 'b')];
    const build = (records: ReturnType<typeof readTieResolutionRow>[] = []) => planAdvancement(buildStageStandings({ manualRankings: [],
      stage: stage({ crossGroupRule: 'stats-v1', tiebreakRule: 'h2h-ratio-v1' }),
      matches,
      teams: teams.map((id) => ({ id, name: id, seed: null })),
      entries: teams.map((id) => ({ teamId: id, groupNo: id.startsWith('a') ? 1 : 2 })),
      tieResolutions: records.filter((r) => r !== null),
    }));
    const level = build();
    expect(level.openPlaces).toBe(1);
    expect(level.contenders.map((c) => c.teamId).sort()).toEqual(['a3', 'b3']);

    const resolved = build([readTieResolutionRow({
      id: 'x', stage_id: 'rr', group_no: null, scope: 'cross_group', team_ids: ['b3', 'a3'],
      method: 'lot', created_at: '2026-10-08T00:00:00Z',
    })]);
    expect(resolved.openPlaces).toBe(0);
    expect(resolved.autoAwarded?.map((c) => c.teamId)).toEqual(['b3']);
  });

  it('does not award while the stage is unfinished', () => {
    const unfinished = MATCHES.map((match, index) => index === 15
      ? { ...match, status: 'pending' as const, scoreA: null, scoreB: null }
      : match);
    const result = plan({ crossGroupRule: 'stats-v1' }, unfinished);
    expect(result.blockedReason).not.toBeNull();
    expect(result.autoAwarded).toBeUndefined();
  });
});

describe('group double elimination sources', () => {
  it('reorders equal places across groups by ratio and keeps the band order', () => {
    const lines = new Map([
      ['g1-1', { won: 2, pointsDiff: 10, pointsFor: 26, played: 2, pointsAgainst: 16 }],
      ['g2-1', { won: 2, pointsDiff: 20, pointsFor: 26, played: 2, pointsAgainst: 6 }],
      ['g1-2', { won: 1, pointsDiff: 0, pointsFor: 20, played: 2, pointsAgainst: 20 }],
      ['g2-2', { won: 1, pointsDiff: -2, pointsFor: 18, played: 2, pointsAgainst: 20 }],
    ]);
    const compare = crossGroupComparator({ format: 'group_double_elim', config: { ...stage().config, format: 'group_double_elim', crossGroupRule: 'stats-v1' } })!;
    const result = planEliminationAdvancement({
      stageName: '分組雙敗', advanceCount: 4, outstanding: 0, grouped: true, groupCount: 2,
      placements: {
        scope: 2,
        placements: [
          { rank: 1, teamId: 'g1-1', group: 1, decidedBy: 'final' },
          { rank: 2, teamId: 'g1-2', group: 1, decidedBy: 'final' },
          { rank: 1, teamId: 'g2-1', group: 2, decidedBy: 'final' },
          { rank: 2, teamId: 'g2-2', group: 2, decidedBy: 'final' },
        ],
      } as never,
      sameRankCompare: compare,
      teamLines: lines,
    });
    expect(result.qualified.map((c) => c.teamId)).toEqual(['g2-1', 'g1-1', 'g1-2', 'g2-2']);
    const legacy = planEliminationAdvancement({
      stageName: '分組雙敗', advanceCount: 4, outstanding: 0, grouped: true, groupCount: 2,
      placements: result.qualified.length ? ({
        scope: 2,
        placements: [
          { rank: 1, teamId: 'g1-1', group: 1, decidedBy: 'final' },
          { rank: 2, teamId: 'g1-2', group: 1, decidedBy: 'final' },
          { rank: 1, teamId: 'g2-1', group: 2, decidedBy: 'final' },
          { rank: 2, teamId: 'g2-2', group: 2, decidedBy: 'final' },
        ],
      } as never) : null,
    });
    expect(legacy.qualified.map((c) => c.teamId)).toEqual(['g1-1', 'g2-1', 'g1-2', 'g2-2']);
  });

  it('manual has no comparator; stats-v1 on other formats has none either', () => {
    expect(crossGroupComparator(stage())).toBeNull();
    expect(crossGroupComparator({ format: 'single_elim', config: { ...stage().config, format: 'single_elim', crossGroupRule: 'stats-v1' } })).toBeNull();
  });

  it('reorderEqualRankRuns renumbers order and never moves runs', () => {
    const out = reorderEqualRankRuns([
      { teamId: 'x', group: 1, rank: 1, order: 1, ranking: { won: 0, pointsDiff: 0, pointsFor: 1, played: 1, pointsAgainst: 9 } },
      { teamId: 'y', group: 2, rank: 1, order: 2, ranking: { won: 0, pointsDiff: 0, pointsFor: 9, played: 1, pointsAgainst: 1 } },
      { teamId: 'z', group: 1, rank: 2, order: 3 },
    ], (l, r) => (r.ranking?.pointsFor ?? 0) - (l.ranking?.pointsFor ?? 0));
    expect(out.map((c) => [c.teamId, c.order])).toEqual([['y', 1], ['x', 2], ['z', 3]]);
  });

  it('stageTeamLines counts finished matches only', () => {
    const lines = stageTeamLines([MATCHES[0], { ...MATCHES[1], status: 'pending', scoreA: null, scoreB: null }]);
    expect(lines.get('a1')).toEqual({ played: 1, won: 1, pointsFor: 13, pointsAgainst: 5, pointsDiff: 8 });
    expect(lines.has('a3')).toBe(false);
  });
});

describe('fillBestNext with a comparator', () => {
  const rng = () => 0;
  const q = (teamId: string, group: number, rank: number, won: number, played: number): AdvancementQualifier =>
    ({ teamId, group, rank, ranking: { won, pointsDiff: 0, pointsFor: 0, played, pointsAgainst: 0 } });
  it('orders the next ranks across groups by the comparator', () => {
    const standings = [q('a3', 1, 3, 1, 3), q('b3', 2, 3, 2, 4), q('c3', 3, 3, 0, 3)];
    const compare = (l: AdvancementQualifier, r: AdvancementQualifier) =>
      compareAcrossGroups('diff-v1',
        { played: l.ranking!.played!, won: l.ranking!.won, pointsFor: 0, pointsAgainst: 0 },
        { played: r.ranking!.played!, won: r.ranking!.won, pointsFor: 0, pointsAgainst: 0 });
    expect(fillBestNext(standings, 2, 2, rng, compare).map((c) => c.teamId)).toEqual(['b3', 'a3']);
    // Legacy: won first, so b3 (2) then a3 (1) too, but by raw wins.
    expect(fillBestNext(standings, 2, 2, rng).map((c) => c.teamId)).toEqual(['b3', 'a3']);
  });
});

describe('B5 verification follow-ups', () => {
  it('a stop at a level cross-group tie leaves only the level teams to pick (P2)', async () => {
    const { resolveAdvancement } = await import('./advance');
    // Three groups of four; A3 and B3 identical, C3 clearly worse; one contested place.
    const sym = (g: number, p: string, thirdBeatsFourth: boolean) => [
      m(g, `${p}1`, 13, 5, `${p}2`), m(g, `${p}1`, 13, 5, `${p}3`), m(g, `${p}1`, 13, 5, `${p}4`),
      m(g, `${p}2`, 13, 5, `${p}3`), m(g, `${p}2`, 13, 5, `${p}4`),
      thirdBeatsFourth ? m(g, `${p}3`, 13, 7, `${p}4`) : m(g, `${p}4`, 13, 12, `${p}3`),
    ];
    const ids = ['a', 'b', 'c'].flatMap((p) => [1, 2, 3, 4].map((n) => `${p}${n}`));
    const result = planAdvancement(buildStageStandings({ manualRankings: [],
      stage: stage({ groupCount: 3, advanceCount: 7, crossGroupRule: 'stats-v1', tiebreakRule: 'h2h-ratio-v1' }),
      matches: [...sym(1, 'a', true), ...sym(2, 'b', true), ...sym(3, 'c', false)],
      teams: ids.map((id) => ({ id, name: id, seed: null })),
      entries: ids.map((id) => ({ teamId: id, groupNo: id[0] === 'a' ? 1 : id[0] === 'b' ? 2 : 3 })),
    }));
    expect(result.openPlaces).toBe(1);
    expect(result.contenders.map((c) => c.teamId).sort()).toEqual(['a3', 'b3']);
    expect(resolveAdvancement(result, ['c4']).ok).toBe(false);
    expect(resolveAdvancement(result, ['b3']).ok).toBe(true);
  });

  it('full advancement merges a knockout round across groups by ratio (A2)', () => {
    const lines = new Map([
      ['a3', { won: 0, pointsDiff: -4, pointsFor: 9, played: 1, pointsAgainst: 13 }],
      ['a4', { won: 0, pointsDiff: -1, pointsFor: 12, played: 1, pointsAgainst: 13 }],
      ['b3', { won: 0, pointsDiff: -3, pointsFor: 10, played: 1, pointsAgainst: 13 }],
      ['b4', { won: 0, pointsDiff: -8, pointsFor: 5, played: 1, pointsAgainst: 13 }],
    ]);
    const compare = crossGroupComparator({ format: 'group_double_elim', config: { ...stage().config, format: 'group_double_elim', crossGroupRule: 'stats-v1' } })!;
    const ranking = [
      { teamId: 'a1', order: 1, eliminatedRound: null, placementRank: 1, group: 1, groupOrder: 1 },
      { teamId: 'b1', order: 2, eliminatedRound: null, placementRank: 1, group: 2, groupOrder: 1 },
      { teamId: 'a2', order: 3, eliminatedRound: null, placementRank: 2, group: 1, groupOrder: 2 },
      { teamId: 'b2', order: 4, eliminatedRound: null, placementRank: 2, group: 2, groupOrder: 2 },
      { teamId: 'a3', order: 5, eliminatedRound: 1, placementRank: null, group: 1, groupOrder: 3 },
      { teamId: 'b3', order: 6, eliminatedRound: 1, placementRank: null, group: 2, groupOrder: 3 },
      { teamId: 'a4', order: 7, eliminatedRound: 1, placementRank: null, group: 1, groupOrder: 4 },
      { teamId: 'b4', order: 8, eliminatedRound: 1, placementRank: null, group: 2, groupOrder: 4 },
    ];
    const result = planEliminationAdvancement({
      stageName: '分組雙敗', advanceCount: 8, outstanding: 0, grouped: true, groupCount: 2,
      entrantCount: 8, placements: { scope: 2, placements: [] } as never, ranking,
      sameRankCompare: compare, teamLines: lines,
    });
    expect(result.blockedReason).toBeNull();
    expect(result.qualified.map((c) => c.teamId).slice(4)).toEqual(['a4', 'b3', 'a3', 'b4']);
  });
});
