import { describe, expect, it } from 'vitest';

import type { EliminationPlacements, StageConfig, Team } from '@/lib/engine';
import {
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  generateSwissRound1,
} from '@/lib/engine';

import {
  describeCandidate,
  eliminationGrouping,
  planAdvancement,
  planEliminationAdvancement,
  planNextStageDraw,
  resolveAdvancement,
  type AdvancementCandidate,
} from './advance';
import { defaultStageConfig } from './config';
import { groupLetter } from './labels';
import { buildStageStandings } from './results';
import { PLACEHOLDER_TEAM_PREFIX, placeholderEntrants } from './types';
import type { MatchRecord, StageRecord } from './types';

const QUALIFYING_ID = 'stage-1';
const FINALS_ID = 'stage-2';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function seededDraw(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const NAMES = new Map(teams(16).map((team) => [team.id, team.name]));

function qualifying(groupCount: number, advanceCount: number): StageRecord {
  const config: StageConfig = {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    groupCount,
    advanceCount,
  };

  return {
    id: QUALIFYING_ID,
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config,
    divisionId: 'div-1',
    status: 'active',
  };
}

function finals(format: StageConfig['format'] = 'single_elim'): StageRecord {
  const config: StageConfig = {
    format,
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    advanceCount: null,
  };

  return {
    id: FINALS_ID,
    stageOrder: 2,
    name: '決賽',
    format,
    config,
    divisionId: 'div-1',
    status: 'draft',
  };
}

function groupedQualifiers(groupCount: number, ranks = 2): AdvancementCandidate[] {
  return Array.from({ length: ranks }, (_unused, rankIndex) =>
    Array.from({ length: groupCount }, (_unusedGroup, groupIndex) => ({
      teamId: `g${groupIndex + 1}-r${rankIndex + 1}`,
      group: groupIndex + 1,
      rank: rankIndex + 1,
      ranking: {
        won: rankIndex === 0 ? 3 : 1,
        pointsDiff: rankIndex === 0 ? 8 : -8,
        pointsFor: rankIndex === 0 ? 39 : 31,
      },
    })),
  ).flat();
}

function highVolumeQualifiers(advancementsPerSource: readonly number[]): AdvancementCandidate[] {
  return advancementsPerSource.flatMap((advanceCount, sourceIndex) =>
    Array.from({ length: advanceCount }, (_unused, rankIndex) => ({
      teamId: `g${sourceIndex + 1}-r${rankIndex + 1}`,
      group: sourceIndex + 1,
      rank: rankIndex + 1,
      ranking: {
        won: advanceCount - rankIndex,
        pointsDiff: 100 - rankIndex,
        pointsFor: 200 - rankIndex,
      },
    })),
  );
}

function legacyGreedyConflictCount(
  qualifiers: readonly AdvancementCandidate[],
  targetGroupCount: number,
): number {
  const ordered = [...qualifiers].sort((left, right) =>
    left.rank - right.rank ||
    (right.ranking?.won ?? 0) - (left.ranking?.won ?? 0) ||
    (right.ranking?.pointsDiff ?? 0) - (left.ranking?.pointsDiff ?? 0) ||
    (right.ranking?.pointsFor ?? 0) - (left.ranking?.pointsFor ?? 0) ||
    (left.group ?? 0) - (right.group ?? 0) ||
    (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0),
  );
  const remaining = new Map<number, number>();
  const members = new Map<number, AdvancementCandidate[]>();
  const snake = Array.from({ length: ordered.length }, (_unused, index) => {
    const row = Math.floor(index / targetGroupCount);
    const position = index % targetGroupCount;
    return (row % 2 === 0 ? position : targetGroupCount - 1 - position) + 1;
  });
  for (const target of snake) {
    remaining.set(target, (remaining.get(target) ?? 0) + 1);
    if (!members.has(target)) members.set(target, []);
  }

  let conflicts = 0;
  ordered.forEach((candidate, index) => {
    const preferred = snake[index] ?? 1;
    const destinations = [...remaining]
      .filter(([, capacity]) => capacity > 0)
      .map(([target]) => target)
      .sort((left, right) => {
        const leftMembers = members.get(left) ?? [];
        const rightMembers = members.get(right) ?? [];
        const leftRepeats = candidate.group === null
          ? 0
          : leftMembers.filter((member) => member.group === candidate.group).length;
        const rightRepeats = candidate.group === null
          ? 0
          : rightMembers.filter((member) => member.group === candidate.group).length;
        return leftRepeats - rightRepeats ||
          Math.abs(left - preferred) - Math.abs(right - preferred) ||
          leftMembers.length - rightMembers.length ||
          left - right;
      });
    const target = destinations[0];
    if (target === undefined) return;
    const targetMembers = members.get(target) ?? [];
    conflicts += targetMembers.filter((member) => member.group === candidate.group).length;
    targetMembers.push(candidate);
    members.set(target, targetMembers);
    remaining.set(target, (remaining.get(target) ?? 0) - 1);
  });
  return conflicts;
}

/** Captures the per-rank capacities emitted by the pre-optimizer snake allocator. */
function currentRankGroupCounts(
  qualifiers: readonly AdvancementCandidate[],
  targetGroupCount: number,
): Map<number, number[]> {
  const ordered = [...qualifiers].sort((left, right) =>
    left.rank - right.rank ||
    (right.ranking?.won ?? 0) - (left.ranking?.won ?? 0) ||
    (right.ranking?.pointsDiff ?? 0) - (left.ranking?.pointsDiff ?? 0) ||
    (right.ranking?.pointsFor ?? 0) - (left.ranking?.pointsFor ?? 0) ||
    (left.group ?? 0) - (right.group ?? 0) ||
    (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0),
  );
  const snake = Array.from({ length: ordered.length }, (_unused, index) => {
    const row = Math.floor(index / targetGroupCount);
    const position = index % targetGroupCount;
    return (row % 2 === 0 ? position : targetGroupCount - 1 - position) + 1;
  });
  const remaining = new Map<number, number>();
  const members = new Map<number, AdvancementCandidate[]>();
  const countsByRank = new Map<number, number[]>();
  for (const target of snake) {
    remaining.set(target, (remaining.get(target) ?? 0) + 1);
    if (!members.has(target)) members.set(target, []);
  }

  ordered.forEach((candidate, index) => {
    const preferred = snake[index] ?? 1;
    const destinations = [...remaining]
      .filter(([, capacity]) => capacity > 0)
      .map(([target]) => target)
      .sort((left, right) => {
        const leftMembers = members.get(left) ?? [];
        const rightMembers = members.get(right) ?? [];
        const leftRepeats = candidate.group === null
          ? 0
          : leftMembers.filter((member) => member.group === candidate.group).length;
        const rightRepeats = candidate.group === null
          ? 0
          : rightMembers.filter((member) => member.group === candidate.group).length;
        return (
          leftRepeats - rightRepeats ||
          Math.abs(left - preferred) - Math.abs(right - preferred) ||
          leftMembers.length - rightMembers.length ||
          left - right
        );
      });
    const target = destinations[0];
    if (target === undefined) return;
    members.get(target)?.push(candidate);
    remaining.set(target, (remaining.get(target) ?? 0) - 1);
    const rankCounts = countsByRank.get(candidate.rank) ?? Array(targetGroupCount).fill(0);
    rankCounts[target - 1] = (rankCounts[target - 1] ?? 0) + 1;
    countsByRank.set(candidate.rank, rankCounts);
  });

  return countsByRank;
}

function drawnStage(stage: StageRecord, entrantCount: number): MatchRecord[] {
  const entrants = placeholderEntrants(entrantCount);
  const bracket = stage.format === 'round_robin'
    ? generateRoundRobin(entrants, stage.config)
    : stage.format === 'swiss'
      ? generateSwissRound1(entrants, stage.config)
      : stage.format === 'group_double_elim'
        ? generateGroupDoubleElimination(entrants, stage.config)
        : generateSingleElimination(entrants, stage.config);
  return bracket.matches.map((match, index) => ({
    id: `next-${index + 1}`,
    stageId: stage.id,
    matchKey: match.key,
    roundNo: match.round,
    groupNo: match.group ?? null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: 1,
    courtNo: 1,
    scheduledAt: '2026-08-01T14:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
  }));
}

/**
 * A whole round-robin stage, played out.
 *
 * `winner` decides every match, so a test can produce an exact finishing order
 * rather than hoping the tiebreakers land where it wants them.
 */
function playedQualifying(
  stage: StageRecord,
  field: Team[],
  winner: (a: string, b: string) => string,
): MatchRecord[] {
  const bracket = generateRoundRobin([...field], stage.config);

  return bracket.matches.map((match, index) => {
    const a = match.a.kind === 'team' ? match.a.teamId : null;
    const b = match.b.kind === 'team' ? match.b.teamId : null;
    const aWins = a !== null && b !== null && winner(a, b) === a;

    return {
      id: `q${index + 1}`,
      stageId: stage.id,
      matchKey: match.key,
      roundNo: match.round,
      groupNo: match.group ?? null,
      teamAId: a,
      teamBId: b,
      scoreA: aWins ? 13 : 7,
      scoreB: aWins ? 7 : 13,
      matchNo: index + 1,
      courtNo: 1,
      scheduledAt: '2026-08-01T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'done',
    } satisfies MatchRecord;
  });
}

/** The finals bracket as generation persists it: drawn against placeholders. */
function drawnFinals(stage: StageRecord, advanceCount: number): MatchRecord[] {
  const bracket = generateSingleElimination(placeholderEntrants(advanceCount), stage.config);

  return bracket.matches.map((match, index) => ({
    id: `f${index + 1}`,
    stageId: stage.id,
    matchKey: match.key,
    roundNo: match.round,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: match.a.kind === 'bye' || match.b.kind === 'bye' ? null : index + 1,
    courtNo: match.a.kind === 'bye' || match.b.kind === 'bye' ? null : 2,
    scheduledAt:
      match.a.kind === 'bye' || match.b.kind === 'bye' ? null : '2026-08-01T14:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
  }));
}

function standingsOf(stage: StageRecord, field: Team[], matches: MatchRecord[]) {
  return buildStageStandings({ manualRankings: [],
    stage,
    matches,
    teams: field,
    entries: matches.flatMap((match) =>
      [match.teamAId, match.teamBId].flatMap((teamId) =>
        teamId === null ? [] : [{ teamId, groupNo: match.groupNo }],
      ),
    ),
  });
}

/** Lower team number always wins, so the finishing order is t1, t2, t3, … */
const bySeed = (a: string, b: string) => (a < b ? a : b);

describe('planAdvancement', () => {
  it('labels candidates with the continued group letter used by the later stage', () => {
    const first = qualifying(4, 4);
    const later = {
      ...finals('group_double_elim'),
      stageOrder: 2,
      config: { ...defaultStageConfig('group_double_elim'), groupCount: 2 },
    };
    const stages = [first, later];

    expect(describeCandidate(
      { teamId: 't5', group: 2, rank: 1 },
      new Map([['t5', '第五隊']]),
      (groupNo) => groupLetter(stages, later.id, groupNo),
    )).toBe('第五隊（F 組 第 1 名）');
  });

  it('takes the top n of a single table, in finishing order', () => {
    const stage = qualifying(1, 4);
    const field = teams(6);
    const matches = playedQualifying(stage, field, bySeed);
    const plan = planAdvancement(standingsOf(stage, field, matches));

    expect(plan.blockedReason).toBeNull();
    expect(plan.openPlaces).toBe(0);
    expect(plan.qualified.map((entry) => entry.teamId)).toEqual(['t1', 't2', 't3', 't4']);
  });

  it('interleaves the groups so every group winner comes first', () => {
    const stage = qualifying(2, 4);
    const field = teams(8);
    const matches = playedQualifying(stage, field, bySeed);
    const plan = planAdvancement(standingsOf(stage, field, matches));

    expect(plan.blockedReason).toBeNull();
    expect(plan.openPlaces).toBe(0);
    expect(plan.qualified.map((entry) => entry.rank)).toEqual([1, 1, 2, 2]);
    expect(new Set(plan.qualified.slice(0, 2).map((entry) => entry.group))).toEqual(
      new Set([1, 2]),
    );
  });

  it('leaves the remainder of a grouped stage contested', () => {
    // Five places out of two groups: two guaranteed per group, one to argue about.
    const stage = qualifying(2, 5);
    const field = teams(8);
    const matches = playedQualifying(stage, field, bySeed);
    const plan = planAdvancement(standingsOf(stage, field, matches));

    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified).toHaveLength(4);
    expect(plan.openPlaces).toBe(1);
    // The third-placed team of each group, and nobody else.
    expect(plan.contenders.map((entry) => entry.rank)).toEqual([3, 3]);
  });

  it.each(['manual', undefined] as const)('keeps the manual B pick eligible after eliminated G/H swap (%s)', (crossGroupRule) => {
    const stage = qualifying(2, 3);
    stage.config = { ...stage.config, tiebreakRule: 'h2h-diff-v1', crossGroupRule };
    const field = [...'ABCDEFGH'].map((id, index) => ({ id, name: id, org: null, seed: index + 1 }));
    const pairs = [
      ['A', 'B'], ['A', 'C'], ['A', 'D'], ['B', 'C'], ['B', 'D'], ['C', 'D'],
      ['E', 'F'], ['E', 'G'], ['E', 'H'], ['F', 'G'], ['F', 'H'], ['G', 'H'],
    ] as const;
    const matches: MatchRecord[] = pairs.map(([a, b], index) => ({
      id: `${a}-${b}`, stageId: stage.id,
      matchKey: `rr:g${index < 6 ? 1 : 2}:r${index % 6 + 1}:m1`,
      roundNo: index % 6 + 1, groupNo: index < 6 ? 1 : 2,
      teamAId: a, teamBId: b, scoreA: 13, scoreB: 7, status: 'done',
      matchNo: index + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
    }));
    const plan = planAdvancement(standingsOf(stage, field, matches));
    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified.map((candidate) => candidate.teamId)).toEqual(['A', 'E']);
    expect(plan.contenders.map((candidate) => candidate.teamId)).toEqual(['B', 'F']);
    expect(plan.openPlaces).toBe(1);
    expect(resolveAdvancement(plan, ['B'])).toMatchObject({ ok: true, order: ['A', 'E', 'B'] });

    const reverse = (id: string) => matches.map((match) =>
      match.id === id ? { ...match, scoreA: 7, scoreB: 13 } : match,
    );
    const correctedStandings = standingsOf(stage, field, reverse('G-H'));
    expect(correctedStandings.tables[1].standings.map((row) => row.teamId)).toEqual(['E', 'F', 'H', 'G']);
    const corrected = planAdvancement(correctedStandings);
    expect(corrected.qualified.map((candidate) => candidate.teamId)).toEqual(['A', 'E']);
    expect(corrected.contenders.map((candidate) => candidate.teamId)).toEqual(['B', 'F']);
    expect(resolveAdvancement(corrected, ['B'])).toMatchObject({ ok: true, order: ['A', 'E', 'B'] });

    const invalidPick = planAdvancement(standingsOf(stage, field, reverse('B-C')));
    expect(invalidPick.contenders.map((candidate) => candidate.teamId)).toEqual(['C', 'F']);
    expect(resolveAdvancement(invalidPick, ['B']).ok).toBe(false);
    const newCutTie = planAdvancement(standingsOf(stage, field, reverse('A-C')));
    expect(resolveAdvancement(newCutTie, ['B']).ok).toBe(false);
  });

  it.each([7, 6])('advances the whole ABC first-place tie before G despite G–H ending 13:%i', (losingScore) => {
    const stage = qualifying(2, 5);
    stage.config = { ...stage.config, tiebreakRule: 'h2h-diff-v1', crossGroupRule: 'stats-v1' };
    const field = [...'ABCDEFGH'].map((id, index) => ({ id, name: id, org: null, seed: index + 1 }));
    const pairs = [
      ['A', 'B', 13, 10], ['B', 'C', 13, 10], ['C', 'A', 13, 10],
      ['A', 'D', 13, 7], ['B', 'D', 13, 7], ['C', 'D', 13, 7],
      ['E', 'F', 13, 7], ['E', 'G', 13, 7], ['E', 'H', 13, 7],
      ['F', 'G', 13, 7], ['F', 'H', 13, 7], ['G', 'H', 13, losingScore],
    ] as const;
    const matches: MatchRecord[] = pairs.map(([a, b, scoreA, scoreB], index) => ({
      id: `${a}-${b}`, stageId: stage.id,
      matchKey: `rr:g${index < 6 ? 1 : 2}:r${index % 6 + 1}:m1`,
      roundNo: index % 6 + 1, groupNo: index < 6 ? 1 : 2,
      teamAId: a, teamBId: b, scoreA, scoreB, status: 'done',
      matchNo: index + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false,
    }));
    // buildStageStandings runs computeStandings and markAdvancement; the ABC
    // cluster straddles the two guaranteed seats and must be awarded whole.
    const standings = standingsOf(stage, field, matches);
    expect(standings.tables[0].standings.filter((row) => row.rank === 1).map((row) => row.teamId).sort())
      .toEqual(['A', 'B', 'C']);
    expect([...standings.tables[0].advancement].filter(([, state]) => state === 'contending')
      .map(([teamId]) => teamId).sort()).toEqual(['A', 'B', 'C']);
    const plan = planAdvancement(standings);

    expect(plan.blockedReason).toBeNull();
    expect(plan.outstanding).toBe(0);
    expect(plan.openPlaces).toBe(0);
    expect(plan.contenders).toEqual([]);
    expect(plan.qualified.map((entry) => entry.teamId).sort()).toEqual(['A', 'B', 'C', 'E', 'F']);
    expect(plan.autoAwarded?.map((entry) => entry.teamId).sort()).toEqual(['A', 'B', 'C']);
  });

  it('keeps a same-group third-place tie whole at a four-group nine-team cross-group cut', () => {
    const stage = qualifying(4, 9);
    stage.config = { ...stage.config, tiebreakRule: 'h2h-diff-v1', crossGroupRule: 'stats-v1' };
    const letters = ['A', 'B', 'C', 'D', 'E'];
    const field = Array.from({ length: 4 }, (_, index) => letters.map((letter, seed) => ({
      id: `g${index + 1}-${letter}`, name: `${index + 1}${letter}`, org: null, seed: index * 5 + seed + 1,
    }))).flat();
    // Same scores as the cross-group tie-block pgTAP fixture. C/D/E in group 1
    // form a 13:10 cycle after correcting C vs D from 13:9 to 13:10.
    const pairs = [[1, 2], [1, 3], [1, 4], [1, 5], [2, 3], [2, 4], [2, 5], [3, 4], [3, 5], [4, 5]];
    const matches: MatchRecord[] = Array.from({ length: 4 }, (_, index) => pairs.map(([a, b], pair) => ({
      id: `g${index + 1}-m${pair + 1}`, stageId: stage.id,
      matchKey: `rr:g${index + 1}:r${pair + 1}:m1`, roundNo: pair + 1, groupNo: index + 1,
      teamAId: `g${index + 1}-${letters[a - 1]}`, teamBId: `g${index + 1}-${letters[b - 1]}`,
      scoreA: index === 0 && a === 3 && b === 5 ? 10 : 13,
      scoreB: index === 0 && a === 3 && b === 4 ? 9
        : index === 0 && a === 3 && b === 5 ? 13
        : index === 0 && a === 4 && b === 5 ? 10
        : index === 1 && a === 3 ? 0 : 7,
      status: 'done' as const, matchNo: index * 10 + pair + 1, courtNo: 1,
      scheduledAt: null, exactTime: false, conditional: false,
    }))).flat();
    const before = planAdvancement(standingsOf(stage, field, matches));
    expect(before.qualified).toHaveLength(9);
    expect(before.autoAwarded?.map((entry) => entry.teamId)).toEqual(['g2-C']);

    const corrected = matches.map((match) => match.id === 'g1-m8' ? { ...match, scoreB: 10 } : match);
    const standings = standingsOf(stage, field, corrected);
    expect(standings.tables[0].standings.filter((row) => row.rank === 3).map((row) => row.teamId).sort())
      .toEqual(['g1-C', 'g1-D', 'g1-E']);
    const plan = planAdvancement(standings);
    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified).toHaveLength(8);
    expect(plan.autoAwarded).toEqual([]);
    expect(plan.openPlaces).toBe(1);
    expect(plan.contenders.map((entry) => entry.teamId).sort())
      .toEqual(['g1-C', 'g1-D', 'g1-E', 'g2-C', 'g3-C', 'g4-C']);
  });

  it('refuses while the stage is unfinished', () => {
    const stage = qualifying(1, 2);
    const field = teams(4);
    const matches = playedQualifying(stage, field, bySeed).map((match, index) =>
      index === 0 ? { ...match, scoreA: null, scoreB: null, status: 'pending' as const } : match,
    );

    const plan = planAdvancement(standingsOf(stage, field, matches));

    expect(plan.blockedReason).toContain('1 場沒有結束');
  });

  it('refuses when the stage has no advance count', () => {
    const stage = qualifying(1, 2);
    const withoutCount: StageRecord = {
      ...stage,
      config: { ...stage.config, advanceCount: null },
    };
    const field = teams(4);
    const matches = playedQualifying(withoutCount, field, bySeed);
    const plan = planAdvancement(standingsOf(withoutCount, field, matches));

    expect(plan.blockedReason).toContain('晉級隊伍數');
  });
});

describe('planEliminationAdvancement', () => {
  const placements: EliminationPlacements = {
    scope: 4,
    placements: [
      { rank: 1, teamId: 't1', decidedBy: 'final' },
      { rank: 2, teamId: 't2', decidedBy: 'final' },
      { rank: 3, teamId: 't3', decidedBy: 'pl:p3-4' },
      { rank: 4, teamId: 't4', decidedBy: 'pl:p3-4' },
    ],
    complete: true,
  };

  it('takes the explicit first N places without consulting standings', () => {
    const plan = planEliminationAdvancement({
      stageName: '淘汰賽',
      advanceCount: 3,
      placements,
      outstanding: 0,
    });

    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified).toEqual([
      { teamId: 't1', group: null, rank: 1 },
      { teamId: 't2', group: null, rank: 2 },
      { teamId: 't3', group: null, rank: 3 },
    ]);
    expect(plan.contenders).toEqual([]);
    expect(plan.openPlaces).toBe(0);
  });

  it('preserves the placement array order for tied qualifiers and their next-stage seeds', () => {
    const orderedPlacements: EliminationPlacements = {
      scope: 8,
      placements: [
        { rank: 1, teamId: 't1', decidedBy: 'final' },
        { rank: 2, teamId: 't2', decidedBy: 'final' },
        { rank: 3, teamId: 't3', decidedBy: 'semi-a' },
        { rank: 3, teamId: 't4', decidedBy: 'semi-b' },
        { rank: 5, teamId: 't6', decidedBy: 'quarter-d' },
        { rank: 5, teamId: 't5', decidedBy: 'quarter-a' },
        { rank: 5, teamId: 't7', decidedBy: 'quarter-b' },
        { rank: 5, teamId: 't8', decidedBy: 'quarter-c' },
      ],
      complete: true,
    };
    const plan = planEliminationAdvancement({
      stageName: '預賽',
      advanceCount: 8,
      placements: orderedPlacements,
      outstanding: 0,
    });
    const resolved = resolveAdvancement(plan, []);

    expect(resolved).toEqual({
      ok: true,
      order: ['t1', 't2', 't3', 't4', 't6', 't5', 't7', 't8'],
      qualifiers: [
        { teamId: 't1', group: null, rank: 1 },
        { teamId: 't2', group: null, rank: 2 },
        { teamId: 't3', group: null, rank: 3 },
        { teamId: 't4', group: null, rank: 3 },
        { teamId: 't6', group: null, rank: 5 },
        { teamId: 't5', group: null, rank: 5 },
        { teamId: 't7', group: null, rank: 5 },
        { teamId: 't8', group: null, rank: 5 },
      ],
    });
    if (!resolved.ok) return;

    const draw = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: finals(),
      matches: drawnFinals(finals(), 8),
      order: resolved.order,
      teamNames: NAMES,
    });

    expect(draw.ok).toBe(true);
    if (!draw.ok) return;
    expect(draw.value.entryRows.map((entry) => entry.team_id)).toEqual(resolved.order);
    expect(draw.value.entryRows.map((entry) => entry.seed_in_stage)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('takes the configured number from every group and keeps source groups for avoid-v1', () => {
    const groupedPlacements: EliminationPlacements = {
      scope: 3,
      placements: Array.from({ length: 4 }, (_unusedGroup, groupIndex) =>
        Array.from({ length: 3 }, (_unusedPlace, placeIndex) => ({
          rank: (placeIndex + 1) as 1 | 2 | 3,
          teamId: `g${groupIndex + 1}-r${placeIndex + 1}`,
          decidedBy: `gde:g${groupIndex + 1}:place-${placeIndex + 1}`,
          group: groupIndex + 1,
        })),
      ).flat(),
      complete: true,
    };
    const plan = planEliminationAdvancement({
      stageName: '分組雙敗',
      advanceCount: 8,
      placements: groupedPlacements,
      outstanding: 0,
      grouped: true,
      groupCount: 4,
    });

    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified.map(({ teamId, group, rank }) => [teamId, group, rank])).toEqual([
      ['g1-r1', 1, 1], ['g2-r1', 2, 1], ['g3-r1', 3, 1], ['g4-r1', 4, 1],
      ['g1-r2', 1, 2], ['g2-r2', 2, 2], ['g3-r2', 3, 2], ['g4-r2', 4, 2],
    ]);

    const resolved = resolveAdvancement(plan, []);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const base = finals();
    const target: StageRecord = {
      ...base,
      config: { ...base.config, pairingRule: 'avoid-v1' },
    };
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnFinals(target, resolved.order.length),
      order: resolved.order,
      qualifiers: resolved.qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(resolved.qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(resolved.qualifiers.map((candidate) => [candidate.teamId, candidate]));
    const firstRound = result.value.fills.filter((fill) => fill.matchKey.startsWith('se:r1:'));
    expect(firstRound).toHaveLength(4);
    for (const match of firstRound) {
      const a = byId.get(match.teamAId ?? '');
      const b = byId.get(match.teamBId ?? '');
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a?.rank).not.toBe(b?.rank);
      expect(a?.group).not.toBe(b?.group);
    }
  });

  it('blocks a grouped elimination total that cannot divide evenly across groups', () => {
    const groupedPlacements: EliminationPlacements = {
      scope: 2,
      placements: [
        { rank: 1, teamId: 'g1-r1', decidedBy: 'g1-final', group: 1 },
        { rank: 2, teamId: 'g1-r2', decidedBy: 'g1-final', group: 1 },
        { rank: 1, teamId: 'g2-r1', decidedBy: 'g2-final', group: 2 },
        { rank: 2, teamId: 'g2-r2', decidedBy: 'g2-final', group: 2 },
      ],
      complete: true,
    };
    const plan = planEliminationAdvancement({
      stageName: '分組雙敗',
      advanceCount: 3,
      placements: groupedPlacements,
      outstanding: 0,
      grouped: true,
      groupCount: 2,
    });

    expect(plan.blockedReason).toContain('不能平均分給 2 組');
    expect(plan.qualified).toEqual([]);
  });

  it('fails closed when the configured scope cannot decide every qualifier', () => {
    const plan = planEliminationAdvancement({
      stageName: '淘汰賽',
      advanceCount: 6,
      placements,
      outstanding: 0,
    });

    expect(plan.blockedReason).toContain('前 6 名');
    expect(plan.qualified).toEqual([]);
  });

  it('waits for every required stage match and every requested place', () => {
    const unfinished = planEliminationAdvancement({
      stageName: '淘汰賽',
      advanceCount: 2,
      placements,
      outstanding: 1,
    });
    const pending = planEliminationAdvancement({
      stageName: '淘汰賽',
      advanceCount: 3,
      placements: {
        ...placements,
        placements: placements.placements.map((placement) =>
          placement.rank === 3 ? { ...placement, teamId: null, decidedBy: null } : placement,
        ),
        complete: false,
      },
      outstanding: 0,
    });

    expect(unfinished.blockedReason).toContain('1 場沒有結束');
    expect(pending.blockedReason).toContain('前 3 名尚未全部決定');
  });
});

describe('resolveAdvancement', () => {
  const stage = qualifying(2, 5);
  const field = teams(8);
  const plan = planAdvancement(
    standingsOf(stage, field, playedQualifying(stage, field, bySeed)),
  );

  it('appends the chosen contender after the automatic qualifiers', () => {
    const chosen = plan.contenders[1].teamId;
    const resolved = resolveAdvancement(plan, [chosen]);

    expect(resolved).toEqual({
      ok: true,
      order: [...plan.qualified.map((entry) => entry.teamId), chosen],
      qualifiers: [...plan.qualified, plan.contenders[1]],
    });
  });

  it('refuses the wrong number of picks', () => {
    expect(resolveAdvancement(plan, [])).toMatchObject({ ok: false });
    expect(
      resolveAdvancement(plan, plan.contenders.map((entry) => entry.teamId)),
    ).toMatchObject({ ok: false });
  });

  it('refuses a team that is not contending', () => {
    const result = resolveAdvancement(plan, ['t8']);

    expect(result.ok).toBe(false);
  });

  it('refuses the same team twice', () => {
    const twice = plan.contenders[0].teamId;
    const result = resolveAdvancement({ ...plan, openPlaces: 2 }, [twice, twice]);

    expect(result.ok).toBe(false);
  });
});

describe('planNextStageDraw', () => {
  const stage = finals();

  it('uses fixed crossover slots for grouped single-elimination advancement', () => {
    const target: StageRecord = {
      ...stage,
      config: { ...defaultStageConfig('single_elim'), pairingRule: 'crossover-v1' },
    };
    const qualifiers = groupedQualifiers(4);
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnFinals(target, 8),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const matches = new Map(result.value.fills
      .filter((fill) => fill.matchKey.startsWith('se:r1:'))
      .map((fill) => [fill.matchKey, [fill.teamAId, fill.teamBId]]));
    expect(matches).toEqual(new Map([
      ['se:r1:m1', ['g1-r1', 'g3-r2']],
      ['se:r1:m2', ['g4-r1', 'g2-r2']],
      ['se:r1:m3', ['g2-r1', 'g4-r2']],
      ['se:r1:m4', ['g3-r1', 'g1-r2']],
    ]));
  });

  it('snapshots draw pairings and reuses the exact snapshot for unchanged qualifiers', () => {
    const target: StageRecord = {
      ...stage,
      config: {
        ...defaultStageConfig('single_elim'),
        pairingRule: 'draw-v1',
        byeRule: 'draw',
      },
    };
    const qualifiers = groupedQualifiers(3);
    const input = {
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnFinals(target, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 3,
      rng: seededDraw(31),
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const first = planNextStageDraw(input);

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const snapshot = first.value.advancementSnapshot;
    expect(snapshot).toMatchObject({
      version: 1,
      kind: 'advancement',
      method: 'draw-v1',
      pairingRule: 'draw-v1',
      byeRule: 'draw',
      sourceGroupCount: 3,
      qualified: expect.arrayContaining(qualifiers.map(({ teamId, group, rank }) => ({ teamId, group, rank }))),
    });
    expect(snapshot?.byeTeamIds).toHaveLength(2);
    expect(snapshot?.byeTeamIds.every((teamId) => qualifiers.find((candidate) => candidate.teamId === teamId)?.rank === 1))
      .toBe(true);
    expect(snapshot?.inputTeamIds).toEqual(qualifiers.map((candidate) => candidate.teamId).sort());

    const repeated = planNextStageDraw({
      ...input,
      rng: seededDraw(999),
      savedAdvancementSnapshot: snapshot,
    });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) return;
    expect(repeated.value.advancementSnapshot).toBe(snapshot);
    expect(repeated.value.fills).toEqual(first.value.fills);
  });

  it.each([[2, false], [2, true], [3, false], [3, true]] as const)(
    'preserves drawn seats when source ranks swap (%i groups, started=%s)', (groupCount, started) => {
      const target: StageRecord = { ...stage, config: {
        ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1',
        ...(groupCount === 3 ? { byeRule: 'draw' as const } : {}),
      } };
      const qualifiers = groupedQualifiers(groupCount);
      const input = { tournamentId: 'tour-1', stage: target,
        matches: drawnFinals(target, qualifiers.length), order: qualifiers.map((row) => row.teamId),
        qualifiers, sourceGroupCount: groupCount, rng: seededDraw(31),
        teamNames: new Map(qualifiers.map((row) => [row.teamId, row.teamId])),
      };
      const first = planNextStageDraw(input);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const changed = qualifiers.map((row) => row.group === 1 ? { ...row, rank: 3 - row.rank } : row);
      const fills = new Map(first.value.fills.map((fill) => [fill.matchId, fill]));
      const matches = input.matches.map((match, index) => ({ ...match, ...fills.get(match.id),
        ...(started && index === 0 ? { status: 'playing' as const, scoreA: 0, scoreB: 0 } : {}),
      }));
      const again = planNextStageDraw({ ...input, matches, qualifiers: changed,
        rng: () => { throw new Error('rank corrections must not redraw'); },
        savedAdvancementSnapshot: first.value.advancementSnapshot,
      });
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.value.advancementSnapshot).toBe(first.value.advancementSnapshot);
      expect(again.value.entryRows).toEqual(first.value.entryRows);
      expect(again.value.fills).toEqual([]);
    },
  );

  it('fills the bottom seed positions with best-next teams against the highest seeds', () => {
    const target: StageRecord = {
      ...stage,
      config: {
        ...defaultStageConfig('single_elim'),
        pairingRule: 'draw-v1',
        byeRule: 'fill-best-next',
      },
    };
    const qualifiers = groupedQualifiers(3);
    const sourceStandings = [
      ...qualifiers,
      ...Array.from({ length: 3 }, (_unused, index) => ({
        teamId: `g${index + 1}-r3`,
        group: index + 1,
        rank: 3,
        ranking: { won: index + 1, pointsDiff: index + 1, pointsFor: 30 + index },
      })),
    ];
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnFinals(target, 8),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 3,
      sourceStandings,
      rng: seededDraw(41),
      teamNames: new Map(sourceStandings.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const snapshot = result.value.advancementSnapshot;
    expect(snapshot?.method).toBe('fill-best-next');
    expect(snapshot?.fillers).toHaveLength(2);
    expect(snapshot?.inputTeamIds).toHaveLength(8);
    const repeated = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnFinals(target, 8),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 3,
      sourceStandings,
      rng: seededDraw(999),
      savedAdvancementSnapshot: snapshot,
      teamNames: new Map(sourceStandings.map((candidate) => [candidate.teamId, candidate.teamId])),
    });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) return;
    expect(repeated.value.advancementSnapshot).toBe(snapshot);
    expect(repeated.value.fills).toEqual(result.value.fills);

    const seedById = new Map(result.value.entryRows.map((entry) => [entry.team_id, entry.seed_in_stage]));
    for (const filler of snapshot?.fillers ?? []) {
      const seed = seedById.get(filler.teamId);
      expect(seed).toBeGreaterThan(6);
      const firstRound = result.value.fills.find((fill) =>
        fill.matchKey.startsWith('se:r1:') &&
        (fill.teamAId === filler.teamId || fill.teamBId === filler.teamId),
      );
      expect(firstRound).toBeDefined();
      const opponentId = firstRound?.teamAId === filler.teamId ? firstRound.teamBId : firstRound?.teamAId;
      expect(seedById.get(opponentId ?? '')).toBe(9 - seed!);
      expect(sourceStandings.find((candidate) => candidate.teamId === opponentId)?.group).not.toBe(filler.group);
    }
  });

  it('fills a group double-elimination next-stage bracket', () => {
    const base = finals('group_double_elim');
    const groupStage: StageRecord = {
      ...base,
      config: {
        ...defaultStageConfig('group_double_elim'),
        groupCount: 2,
        advanceCount: null,
      },
    };
    const qualifiers = groupedQualifiers(2);
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: groupStage,
      matches: drawnStage(groupStage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 2,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.fills.length).toBeGreaterThan(0);
    expect(result.value.entryRows.map((entry) => entry.team_id)).toHaveLength(4);
  });

  it('deterministically groups four sources into two GDE groups with no repeated source and correct first rounds', () => {
    const base = finals('group_double_elim');
    const target: StageRecord = {
      ...base,
      config: {
        ...defaultStageConfig('group_double_elim'),
        groupCount: 2,
        pairingRule: 'avoid-v1',
      },
    };
    const qualifiers = groupedQualifiers(4).map((candidate) => ({
      ...candidate,
      ranking: {
        won: candidate.group ?? 0,
        pointsDiff: candidate.group ?? 0,
        pointsFor: candidate.group ?? 0,
      },
    }));
    const input = {
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnStage(target, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);

    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const candidateById = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate]));
    const entriesByGroup = new Map<number, typeof result.value.entryRows>();
    for (const entry of result.value.entryRows) {
      const group = entry.group_no;
      if (group === null || group === undefined) throw new Error('GDE entry must have a group');
      entriesByGroup.set(group, [...(entriesByGroup.get(group) ?? []), entry]);
    }

    for (const entries of entriesByGroup.values()) {
      const ordered = [...entries].sort((left, right) =>
        (left.seed_in_stage ?? 0) - (right.seed_in_stage ?? 0),
      );
      expect(ordered.map((entry) => candidateById.get(entry.team_id)?.rank)).toEqual([1, 1, 2, 2]);
      expect(new Set(ordered.map((entry) => candidateById.get(entry.team_id)?.group)).size).toBe(4);
      for (const rank of [1, 2]) {
        const sourceGroups = ordered
          .map((entry) => candidateById.get(entry.team_id))
          .filter((candidate) => candidate?.rank === rank)
          .map((candidate) => candidate?.group ?? 0);
        expect(sourceGroups).toEqual([...sourceGroups].sort((left, right) => right - left));
      }
    }

    const firstRound = result.value.fills.filter(({ matchKey }) =>
      /^gde:g\d+:wb:r1:m\d+$/.test(matchKey),
    );
    expect(firstRound).toHaveLength(4);
    for (const match of firstRound) {
      const a = candidateById.get(match.teamAId ?? '');
      const b = candidateById.get(match.teamBId ?? '');
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a?.rank).not.toBe(b?.rank);
      expect(a?.group).not.toBe(b?.group);
    }
    expect(result.value.entryRows.map((entry) => entry.seed_in_stage)).toEqual(
      Array.from({ length: 8 }, (_unused, index) => index + 1),
    );
  });

  it('keeps the legacy snake grouping when a later GDE has no avoid-v1 marker', () => {
    const config = { ...defaultStageConfig('group_double_elim'), groupCount: 2 };
    delete config.pairingRule;
    const target: StageRecord = { ...finals('group_double_elim'), config };
    const qualifiers = groupedQualifiers(4);
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnStage(target, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const entriesByGroup = new Map<number, string[]>();
    for (const entry of result.value.entryRows) {
      const group = entry.group_no;
      if (group === null || group === undefined) throw new Error('GDE entry must have a group');
      entriesByGroup.set(group, [...(entriesByGroup.get(group) ?? []), entry.team_id]);
    }
    expect(entriesByGroup.get(1)).toEqual(['g1-r1', 'g4-r1', 'g1-r2', 'g4-r2']);
    expect(entriesByGroup.get(2)).toEqual(['g2-r1', 'g3-r1', 'g2-r2', 'g3-r2']);
  });

  it('snake-groups an ungrouped top eight into a later two-group GDE stage', () => {
    const base = finals('group_double_elim');
    const target: StageRecord = {
      ...base,
      config: { ...defaultStageConfig('group_double_elim'), groupCount: 2 },
    };
    const qualifiers: AdvancementCandidate[] = Array.from({ length: 8 }, (_unused, index) => ({
      teamId: `single-r${index + 1}`,
      group: null,
      rank: index + 1,
    }));
    const input = {
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnStage(target, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 1,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);

    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const ranksByGroup = new Map<number, number[]>();
    const rankById = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.rank]));
    for (const entry of result.value.entryRows) {
      const group = entry.group_no;
      if (group === null || group === undefined) throw new Error('GDE entry must have a group');
      ranksByGroup.set(group, [...(ranksByGroup.get(group) ?? []), rankById.get(entry.team_id) ?? 0]);
    }
    expect([...ranksByGroup].sort(([left], [right]) => left - right).map(([, ranks]) => ranks))
      .toEqual([[1, 4, 5, 8], [2, 3, 6, 7]]);

    const firstRound = new Map(result.value.fills
      .filter(({ matchKey }) => /^gde:g\d+:wb:r1:m\d+$/.test(matchKey))
      .map(({ matchKey, teamAId, teamBId }) => [matchKey, [teamAId, teamBId]]));
    expect(firstRound).toEqual(new Map([
      ['gde:g1:wb:r1:m1', ['single-r1', 'single-r8']],
      ['gde:g1:wb:r1:m2', ['single-r4', 'single-r5']],
      ['gde:g2:wb:r1:m1', ['single-r2', 'single-r7']],
      ['gde:g2:wb:r1:m2', ['single-r3', 'single-r6']],
    ]));
  });

  it('places each three-team group bye on that group\'s highest seed', () => {
    const target: StageRecord = {
      ...finals('group_double_elim'),
      config: { ...defaultStageConfig('group_double_elim'), groupCount: 2 },
    };
    const qualifiers: AdvancementCandidate[] = Array.from({ length: 6 }, (_unused, index) => ({
      teamId: `single-r${index + 1}`,
      group: null,
      rank: index + 1,
    }));
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnStage(target, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 1,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const firstRound = new Map(result.value.fills
      .filter(({ matchKey }) => /^gde:g\d+:wb:r1:m\d+$/.test(matchKey))
      .map(({ matchKey, teamAId, teamBId }) => [matchKey, [teamAId, teamBId]]));
    const entriesByGroup = new Map<number, typeof result.value.entryRows>();
    for (const entry of result.value.entryRows) {
      const group = entry.group_no;
      if (group === null || group === undefined) throw new Error('GDE entry must have a group');
      entriesByGroup.set(group, [...(entriesByGroup.get(group) ?? []), entry]);
    }

    for (const [group, entries] of entriesByGroup) {
      const seeds = [...entries].sort((left, right) =>
        (left.seed_in_stage ?? 0) - (right.seed_in_stage ?? 0),
      );
      expect(firstRound.get(`gde:g${group}:wb:r1:m1`)).toEqual([seeds[0]?.team_id, null]);
      expect(firstRound.get(`gde:g${group}:wb:r1:m2`)).toEqual([
        seeds[1]?.team_id,
        seeds[2]?.team_id,
      ]);
    }
  });

  it('refuses to move a scored first-round match in a later GDE stage', () => {
    const target: StageRecord = {
      ...finals('group_double_elim'),
      config: { ...defaultStageConfig('group_double_elim'), groupCount: 2 },
    };
    const qualifiers: AdvancementCandidate[] = Array.from({ length: 8 }, (_unused, index) => ({
      teamId: `source-${index + 1}`,
      group: null,
      rank: index + 1,
    }));
    const matches = drawnStage(target, qualifiers.length).map((match) =>
      match.matchKey === 'gde:g1:wb:r1:m1'
        ? { ...match, teamAId: 'played-team-a', teamBId: 'played-team-b', scoreA: 13, scoreB: 7 }
        : match,
    );
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage: target,
      matches,
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 1,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('已經輸入比分');
  });

  it('fills the drawn bracket without moving a single court or time', () => {
    const drawn = drawnFinals(stage, 4);
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawn,
      order: ['t1', 't5', 't2', 't6'],
      teamNames: NAMES,
    });

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    const filled = new Map(
      result.value.fills.map((fill) => [fill.matchKey, [fill.teamAId, fill.teamBId]]),
    );

    // Seed 1 meets the lowest seed, seed 2 sits in the other half — so the two
    // group winners cannot meet before the final.
    expect(filled.get('se:r1:m1')).toEqual(['t1', 't6']);
    expect(filled.get('se:r1:m2')).toEqual(['t5', 't2']);
    expect(filled.has('se:r2:m1')).toBe(false);

    expect(result.value.entryRows.map((row) => row.team_id)).toEqual([
      't1',
      't5',
      't2',
      't6',
    ]);
    expect(result.value.entryRows.map((row) => row.seed_in_stage)).toEqual([1, 2, 3, 4]);
  });

  it('keeps a legacy grouped qualifier order on the existing seed pairing', () => {
    const qualifiers: AdvancementCandidate[] = [
      { teamId: 't1', group: 1, rank: 1 },
      { teamId: 't5', group: 2, rank: 1 },
      { teamId: 't2', group: 1, rank: 2 },
      { teamId: 't6', group: 2, rank: 2 },
    ];
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, 4),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 2,
      teamNames: NAMES,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.fills.map(({ matchKey, teamAId, teamBId }) => [matchKey, teamAId, teamBId]))
      .toEqual([
        ['se:r1:m1', 't1', 't6'],
        ['se:r1:m2', 't5', 't2'],
      ]);
  });

  it('keeps rank and source groups apart in a four-group eight-team elimination opening round', () => {
    const stage: StageRecord = {
      ...finals(),
      config: { ...finals().config, pairingRule: 'avoid-v1' },
    };
    const qualifiers = groupedQualifiers(4);
    const input = {
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);
    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const byId = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate]));
    const firstRound = result.value.fills.filter((fill) => fill.matchKey.startsWith('se:r1:'));
    expect(firstRound).toHaveLength(4);
    const seedById = new Map(result.value.entryRows.map((row) => [row.team_id, row.seed_in_stage]));
    expect(seedById.get('g1-r1')).toBe(1);
    expect(seedById.get('g2-r1')).toBe(2);
    for (const match of firstRound) {
      const a = byId.get(match.teamAId ?? '');
      const b = byId.get(match.teamBId ?? '');
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a?.rank).not.toBe(b?.rank);
      expect(a?.group).not.toBe(b?.group);
    }
  });

  it('orders qualifiers of the same rank by source ranking tiebreaks', () => {
    const base = finals();
    const stage: StageRecord = {
      ...base,
      config: { ...base.config, pairingRule: 'avoid-v1' },
    };
    const qualifiers: AdvancementCandidate[] = [
      { teamId: 'g1-r1', group: 1, rank: 1, ranking: { won: 3, pointsDiff: 4, pointsFor: 38 } },
      { teamId: 'g2-r1', group: 2, rank: 1, ranking: { won: 3, pointsDiff: 9, pointsFor: 42 } },
      { teamId: 'g1-r2', group: 1, rank: 2, ranking: { won: 2, pointsDiff: 1, pointsFor: 35 } },
      { teamId: 'g2-r2', group: 2, rank: 2, ranking: { won: 2, pointsDiff: 5, pointsFor: 37 } },
    ];
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 2,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.entryRows.map((row) => row.team_id)).toEqual([
      'g2-r1',
      'g1-r1',
      'g2-r2',
      'g1-r2',
    ]);
  });

  it('avoids same-source opponents when rank tiebreak order would otherwise collide', () => {
    const base = finals();
    const stage: StageRecord = {
      ...base,
      config: { ...base.config, pairingRule: 'avoid-v1' },
    };
    const qualifiers: AdvancementCandidate[] = [
      ...Array.from({ length: 4 }, (_unused, index) => ({
        teamId: `g${index + 1}-r1`,
        group: index + 1,
        rank: 1,
        ranking: { won: 3, pointsDiff: 4 - index, pointsFor: 40 - index },
      })),
      ...Array.from({ length: 4 }, (_unused, index) => ({
        teamId: `g${index + 1}-r2`,
        group: index + 1,
        rank: 2,
        ranking: { won: 2, pointsDiff: index + 1, pointsFor: 30 + index },
      })),
    ];
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const byId = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate]));
    for (const row of result.value.entryRows) {
      const candidate = byId.get(row.team_id);
      expect(candidate).toBeDefined();
      if (candidate?.rank === 1) expect(row.seed_in_stage).toBeLessThanOrEqual(4);
      else expect(row.seed_in_stage).toBeGreaterThan(4);
    }
    const firstRound = result.value.fills.filter((fill) => fill.matchKey.startsWith('se:r1:'));
    expect(firstRound).toHaveLength(4);
    const seedById = new Map(result.value.entryRows.map((row) => [row.team_id, row.seed_in_stage]));
    expect(seedById.get('g1-r1')).toBe(1);
    expect(seedById.get('g2-r1')).toBe(2);
    expect(seedById.get('g3-r1')).toBe(3);
    expect(seedById.get('g4-r1')).toBe(4);
    for (const match of firstRound) {
      const a = byId.get(match.teamAId ?? '');
      const b = byId.get(match.teamBId ?? '');
      expect(a?.rank).not.toBe(b?.rank);
      expect(a?.group).not.toBe(b?.group);
    }
  });

  it('reproduces the same avoid-v1 pairing and needs no refill once it is saved', () => {
    const base = finals();
    const stage: StageRecord = {
      ...base,
      config: { ...base.config, pairingRule: 'avoid-v1' },
    };
    const qualifiers = groupedQualifiers(4);
    const matches = drawnFinals(stage, qualifiers.length);
    const plan = (current: readonly MatchRecord[]) =>
      planNextStageDraw({
        tournamentId: 'tour-1',
        stage,
        matches: current,
        order: qualifiers.map((candidate) => candidate.teamId),
        qualifiers,
        sourceGroupCount: 4,
        teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
      });
    const first = plan(matches);
    const again = plan(matches);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(again).toEqual(first);

    const fillById = new Map(first.value.fills.map((fill) => [fill.matchId, fill]));
    const saved = matches.map((match) => {
      const fill = fillById.get(match.id);
      return fill === undefined ? match : { ...match, teamAId: fill.teamAId, teamBId: fill.teamBId };
    });
    const replay = plan(saved);
    expect(replay).toMatchObject({ ok: true, value: { fills: [] } });
    if (!replay.ok) return;
    expect(replay.value.entryRows).toEqual(first.value.entryRows);
  });

  it('minimizes three-group six-team conflicts and gives byes to high seeds', () => {
    const base = finals();
    const stage: StageRecord = {
      ...base,
      config: { ...base.config, pairingRule: 'avoid-v1' },
    };
    const qualifiers = groupedQualifiers(3);
    const input = {
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 3,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);
    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const byId = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate]));
    const firstRound = result.value.fills.filter(
      (fill) => fill.matchKey.startsWith('se:r1:') && fill.teamAId !== null && fill.teamBId !== null,
    );
    expect(firstRound).toHaveLength(2);
    expect(firstRound.filter(
      (match) => byId.get(match.teamAId!)?.rank === byId.get(match.teamBId!)?.rank,
    )).toHaveLength(1);
    expect(firstRound.every(
      (match) => byId.get(match.teamAId!)?.group !== byId.get(match.teamBId!)?.group,
    )).toBe(true);

    const seedById = new Map(result.value.entryRows.map((row) => [row.team_id, row.seed_in_stage]));
    expect(seedById.get('g1-r1')).toBeLessThanOrEqual(2);
    expect(seedById.get('g2-r1')).toBeLessThanOrEqual(2);
    const byes = result.value.fills.filter(
      (fill) => fill.matchKey.startsWith('se:r1:') && (fill.teamAId === null || fill.teamBId === null),
    );
    expect(byes).toHaveLength(2);
    for (const bye of byes) {
      const byeTeam = bye.teamAId ?? bye.teamBId;
      expect(seedById.get(byeTeam!) ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(2);
      expect(byId.get(byeTeam!)?.rank).toBe(1);
    }
  });

  it('swaps a same-rank team out of a standard bye seed when it can avoid a nine-team conflict', () => {
    const base = finals();
    const stage: StageRecord = {
      ...base,
      config: { ...base.config, pairingRule: 'avoid-v1' },
    };
    const qualifiers: AdvancementCandidate[] = [
      ...groupedQualifiers(4),
      { teamId: 'g4-r3', group: 4, rank: 3, ranking: { won: 0, pointsDiff: -12, pointsFor: 20 } },
    ];
    const input = {
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);
    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const sourceById = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.group]));
    const firstRound = result.value.fills.filter((fill) => fill.matchKey.startsWith('se:r1:'));
    const played = firstRound.filter((fill) => fill.teamAId !== null && fill.teamBId !== null);
    expect(played).toHaveLength(1);
    expect(sourceById.get(played[0]?.teamAId ?? '')).not.toBe(sourceById.get(played[0]?.teamBId ?? ''));
  });

  it('snake-distributes grouped qualifiers across a grouped round robin', () => {
    const stage: StageRecord = {
      id: 'stage-groups',
      divisionId: 'div-1',
      stageOrder: 2,
      name: '複賽',
      format: 'round_robin',
      config: { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: null },
      status: 'draft',
    };
    stage.config.pairingRule = 'avoid-v1';
    const qualifiers = groupedQualifiers(4);
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawnStage(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const sourceGroup = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.group]));
    const membersByTarget = new Map<number, number[]>();
    for (const row of result.value.entryRows) {
      const targetGroup = row.group_no;
      const sourceNo = sourceGroup.get(row.team_id);
      if (typeof targetGroup !== 'number' || typeof sourceNo !== 'number') continue;
      const members = membersByTarget.get(targetGroup) ?? [];
      members.push(sourceNo);
      membersByTarget.set(targetGroup, members);
    }
    expect(result.value.entryRows.map((row) => row.group_no)).toEqual([1, 2, 2, 1, 2, 1, 1, 2]);
    for (const members of membersByTarget.values()) {
      expect(new Set(members).size).toBe(members.length);
    }
  });

  it('finds a zero-repeat assignment for five source groups feeding three round-robin groups', () => {
    const targetGroupCount = 3;
    const qualifiers = groupedQualifiers(5, 2);
    const stage: StageRecord = {
      id: 'stage-groups',
      divisionId: 'div-1',
      stageOrder: 2,
      name: '複賽',
      format: 'round_robin',
      config: {
        ...defaultStageConfig('round_robin'),
        groupCount: targetGroupCount,
        advanceCount: null,
        pairingRule: 'avoid-v1',
      },
      status: 'draft',
    };
    const input = {
      tournamentId: 'tour-1',
      stage,
      matches: drawnStage(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 5,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);
    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const sourceByTeam = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.group]));
    const membersByTarget = new Map<number, number[]>();
    const countsByRankAndTarget = new Map<number, Int32Array>();
    for (const row of result.value.entryRows) {
      const rank = qualifiers.find((candidate) => candidate.teamId === row.team_id)?.rank;
      const sourceGroup = sourceByTeam.get(row.team_id);
      const targetGroup = row.group_no;
      if (
        typeof rank !== 'number' ||
        typeof sourceGroup !== 'number' ||
        typeof targetGroup !== 'number'
      ) continue;
      const members = membersByTarget.get(targetGroup) ?? [];
      members.push(sourceGroup);
      membersByTarget.set(targetGroup, members);
      const counts = countsByRankAndTarget.get(rank) ?? new Int32Array(targetGroupCount);
      counts[targetGroup - 1] = (counts[targetGroup - 1] ?? 0) + 1;
      countsByRankAndTarget.set(rank, counts);
    }

    for (const members of membersByTarget.values()) {
      expect(new Set(members).size).toBe(members.length);
    }
    const expectedByRank = new Map(
      [...currentRankGroupCounts(qualifiers, targetGroupCount)].map(([rank, counts]) => [
        rank,
        Int32Array.from(counts),
      ]),
    );
    expect([...countsByRankAndTarget.entries()].sort(([a], [b]) => a - b))
      .toEqual([...expectedByRank.entries()].sort(([a], [b]) => a - b));
  });

  it('matches an exhaustive optimum for small grouped round-robin assignments', () => {
    const exhaustiveMinimum = (
      qualifiers: readonly AdvancementCandidate[],
      targetGroupCount: number,
    ): number => {
      const ordered = [...qualifiers].sort((left, right) =>
        left.rank - right.rank ||
        (left.group ?? 0) - (right.group ?? 0) ||
        (left.teamId < right.teamId ? -1 : left.teamId > right.teamId ? 1 : 0),
      );
      const quotasByRank = new Map(
        [...currentRankGroupCounts(ordered, targetGroupCount)].map(([rank, counts]) => [
          rank,
          Int32Array.from(counts),
        ]),
      );
      const remainingByRank = new Map(
        [...quotasByRank].map(([rank, quotas]) => [rank, quotas.slice()]),
      );
      const loadsBySource = new Map<number, Int32Array>();
      const assignment = new Int32Array(ordered.length);
      let best = Number.POSITIVE_INFINITY;

      const search = (index: number, conflicts: number): void => {
        if (conflicts >= best) return;
        if (index === ordered.length) {
          best = conflicts;
          return;
        }
        const candidate = ordered[index];
        if (candidate === undefined) return;
        const remaining = remainingByRank.get(candidate.rank);
        if (remaining === undefined) return;
        const loads = candidate.group === null
          ? undefined
          : (loadsBySource.get(candidate.group) ?? new Int32Array(targetGroupCount));
        for (let target = 0; target < targetGroupCount; target += 1) {
          if ((remaining[target] ?? 0) === 0) continue;
          const previous = loads?.[target] ?? 0;
          assignment[index] = target;
          remaining[target] = (remaining[target] ?? 0) - 1;
          if (loads !== undefined && candidate.group !== null) {
            loads[target] = previous + 1;
            loadsBySource.set(candidate.group, loads);
          }
          search(index + 1, conflicts + previous);
          if (loads !== undefined && candidate.group !== null) loads[target] = previous;
          remaining[target] = (remaining[target] ?? 0) + 1;
        }
      };

      search(0, 0);
      return best;
    };

    for (let sourceGroupCount = 2; sourceGroupCount <= 6; sourceGroupCount += 1) {
      for (let qualifiersPerSource = 1; qualifiersPerSource <= 3; qualifiersPerSource += 1) {
        const qualifiers = groupedQualifiers(sourceGroupCount, qualifiersPerSource);
        for (let targetGroupCount = 2; targetGroupCount <= 4; targetGroupCount += 1) {
          if (targetGroupCount > qualifiers.length / 2) continue;
          const stage: StageRecord = {
            id: 'stage-groups',
            divisionId: 'div-1',
            stageOrder: 2,
            name: '複賽',
            format: 'round_robin',
            config: {
              ...defaultStageConfig('round_robin'),
              groupCount: targetGroupCount,
              advanceCount: null,
              pairingRule: 'avoid-v1',
            },
            status: 'draft',
          };
          const input = {
            tournamentId: 'tour-1',
            stage,
            matches: drawnStage(stage, qualifiers.length),
            order: qualifiers.map((candidate) => candidate.teamId),
            qualifiers,
            sourceGroupCount,
            teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
          };
          const result = planNextStageDraw(input);
          expect(result).toEqual(planNextStageDraw(input));
          expect(result.ok).toBe(true);
          if (!result.ok) continue;

          const sourceByTeam = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.group]));
          const rankByTeam = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.rank]));
          const actualByRank = new Map<number, Int32Array>();
          const loadsByTarget = new Map<number, Map<number, number>>();
          for (const row of result.value.entryRows) {
            const rank = rankByTeam.get(row.team_id);
            const sourceGroup = sourceByTeam.get(row.team_id);
            const target = row.group_no;
            if (
              typeof rank !== 'number' ||
              typeof sourceGroup !== 'number' ||
              typeof target !== 'number'
            ) continue;
            const rankCounts = actualByRank.get(rank) ?? new Int32Array(targetGroupCount);
            rankCounts[target - 1] = (rankCounts[target - 1] ?? 0) + 1;
            actualByRank.set(rank, rankCounts);
            const targetLoads = loadsByTarget.get(target) ?? new Map<number, number>();
            targetLoads.set(sourceGroup, (targetLoads.get(sourceGroup) ?? 0) + 1);
            loadsByTarget.set(target, targetLoads);
          }

          const expectedByRank = new Map(
            [...currentRankGroupCounts(qualifiers, targetGroupCount)].map(([rank, counts]) => [
              rank,
              Int32Array.from(counts),
            ]),
          );
          expect([...actualByRank.entries()].sort(([a], [b]) => a - b))
            .toEqual([...expectedByRank.entries()].sort(([a], [b]) => a - b));

          if (qualifiers.length <= 12) {
            const actualConflicts = [...loadsByTarget.values()].reduce(
              (sum, loads) => sum + [...loads.values()].reduce((subtotal, count) =>
                subtotal + (count * (count - 1)) / 2, 0),
              0,
            );
            expect(actualConflicts).toBe(exhaustiveMinimum(qualifiers, targetGroupCount));
          }
        }
      }
    }
  });

  it('handles the configured 200-qualifier and 32-target-group limit deterministically', () => {
    const targetGroupCount = 32;
    const qualifiers: AdvancementCandidate[] = [
      ...groupedQualifiers(32, 6),
      ...Array.from({ length: 8 }, (_unused, index) => ({
        teamId: `g${index + 1}-r7`,
        group: index + 1,
        rank: 7,
        ranking: { won: 0, pointsDiff: -20, pointsFor: 20 },
      })),
    ];
    const stage: StageRecord = {
      id: 'stage-groups',
      divisionId: 'div-1',
      stageOrder: 2,
      name: '複賽',
      format: 'round_robin',
      config: {
        ...defaultStageConfig('round_robin'),
        groupCount: targetGroupCount,
        advanceCount: null,
        pairingRule: 'avoid-v1',
      },
      status: 'draft',
    };
    const input = {
      tournamentId: 'tour-1',
      stage,
      matches: drawnStage(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 32,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const firstStartedAt = performance.now();
    const result = planNextStageDraw(input);
    const firstElapsed = performance.now() - firstStartedAt;
    const secondStartedAt = performance.now();
    const secondResult = planNextStageDraw(input);
    const secondElapsed = performance.now() - secondStartedAt;
    // Loose ceilings only catch a runaway search; the full suite runs in
    // parallel, so tight wall-clock limits flake (#218).
    expect(firstElapsed).toBeLessThan(500);
    expect(secondElapsed).toBeLessThan(500);
    expect(result).toEqual(secondResult);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const rankByTeam = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.rank]));
    const actualByRank = new Map<number, Int32Array>();
    for (const row of result.value.entryRows) {
      const rank = rankByTeam.get(row.team_id);
      const target = row.group_no;
      if (typeof rank !== 'number' || typeof target !== 'number') continue;
      const counts = actualByRank.get(rank) ?? new Int32Array(targetGroupCount);
      counts[target - 1] = (counts[target - 1] ?? 0) + 1;
      actualByRank.set(rank, counts);
    }

    const expectedByRank = new Map(
      [...currentRankGroupCounts(qualifiers, targetGroupCount)].map(([rank, counts]) => [
        rank,
        Int32Array.from(counts),
      ]),
    );
    expect([...actualByRank.entries()].sort(([a], [b]) => a - b))
      .toEqual([...expectedByRank.entries()].sort(([a], [b]) => a - b));
  });

  it('bounds high-dimensional assignments deterministically without worsening the legacy greedy result', () => {
    const cases = [
      {
        name: '9 source groups, 200 teams, 32 targets',
        advancementsPerSource: [23, 23, ...Array<number>(7).fill(22)],
        targetGroupCount: 32,
      },
      {
        name: '16 source groups, 12 ranks, 8 targets',
        advancementsPerSource: Array<number>(16).fill(12),
        targetGroupCount: 8,
      },
      {
        name: '6 source groups, 33 ranks, 16 targets',
        advancementsPerSource: Array<number>(6).fill(33),
        targetGroupCount: 16,
      },
    ];

    for (const testCase of cases) {
      const qualifiers = highVolumeQualifiers(testCase.advancementsPerSource);
      const stage: StageRecord = {
        id: 'stage-groups',
        divisionId: 'div-1',
        stageOrder: 2,
        name: '複賽',
        format: 'round_robin',
        config: {
          ...defaultStageConfig('round_robin'),
          groupCount: testCase.targetGroupCount,
          advanceCount: null,
          pairingRule: 'avoid-v1',
        },
        status: 'draft',
      };
      const input = {
        tournamentId: 'tour-1',
        stage,
        matches: drawnStage(stage, qualifiers.length),
        order: qualifiers.map((candidate) => candidate.teamId),
        qualifiers,
        sourceGroupCount: testCase.advancementsPerSource.length,
        teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
      };
      const firstStartedAt = performance.now();
      const result = planNextStageDraw(input);
      const firstElapsed = performance.now() - firstStartedAt;
      const secondStartedAt = performance.now();
      const secondResult = planNextStageDraw(input);
      const secondElapsed = performance.now() - secondStartedAt;

      // Loose ceiling, as above: catches a runaway search, not timing noise (#218).
      expect(firstElapsed, `${testCase.name} first run`).toBeLessThan(5000);
      expect(secondElapsed, `${testCase.name} second run`).toBeLessThan(5000);
      expect(result, testCase.name).toEqual(secondResult);
      expect(result.ok, testCase.name).toBe(true);
      if (!result.ok) continue;

      const sourceByTeam = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.group]));
      const rankByTeam = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.rank]));
      const actualByRank = new Map<number, number[]>();
      const loadsByTarget = new Map<number, Map<number, number>>();
      let conflicts = 0;
      for (const row of result.value.entryRows) {
        const rank = rankByTeam.get(row.team_id);
        const sourceGroup = sourceByTeam.get(row.team_id);
        const targetGroup = row.group_no;
        if (typeof rank !== 'number' || typeof sourceGroup !== 'number' || typeof targetGroup !== 'number') {
          continue;
        }
        const rankCounts = actualByRank.get(rank) ?? Array<number>(testCase.targetGroupCount).fill(0);
        rankCounts[targetGroup - 1] = (rankCounts[targetGroup - 1] ?? 0) + 1;
        actualByRank.set(rank, rankCounts);

        const targetLoads = loadsByTarget.get(targetGroup) ?? new Map<number, number>();
        const previous = targetLoads.get(sourceGroup) ?? 0;
        conflicts += previous;
        targetLoads.set(sourceGroup, previous + 1);
        loadsByTarget.set(targetGroup, targetLoads);
      }

      expect([...actualByRank.entries()].sort(([left], [right]) => left - right))
        .toEqual([...currentRankGroupCounts(qualifiers, testCase.targetGroupCount).entries()]
          .sort(([left], [right]) => left - right));
      expect(conflicts).toBeLessThanOrEqual(
        legacyGreedyConflictCount(qualifiers, testCase.targetGroupCount),
      );
    }
  });

  it('uses a bye from an oversized source group to avoid a Swiss first-round conflict', () => {
    const field = teams(5);
    const sourceGroups = new Map<string, number | null>([
      ['t1', 1], ['t2', 1], ['t3', 1], ['t4', 2], ['t5', 3],
    ]);
    const config: StageConfig = { ...defaultStageConfig('swiss'), roundCount: 3 };
    const first = generateSwissRound1(field, config, sourceGroups);
    expect(first).toEqual(generateSwissRound1(field, config, sourceGroups));

    const bye = first.matches.find((match) => match.b.kind === 'bye');
    expect(bye?.a.kind).toBe('team');
    if (!bye || bye.a.kind !== 'team') return;
    expect(sourceGroups.get(bye.a.teamId)).toBe(1);
    const played = first.matches.filter((match) => match.b.kind !== 'bye');
    for (const match of played) {
      if (match.a.kind !== 'team' || match.b.kind !== 'team') continue;
      expect(sourceGroups.get(match.a.teamId)).not.toBe(sourceGroups.get(match.b.teamId));
    }
  });

  it('minimizes unavoidable Swiss conflicts for an uneven even-sized field', () => {
    const field = teams(6);
    const sourceGroups = new Map<string, number | null>([
      ['t1', 1], ['t2', 1], ['t3', 1], ['t4', 1], ['t5', 2], ['t6', 3],
    ]);
    const config: StageConfig = { ...defaultStageConfig('swiss'), roundCount: 3 };
    const first = generateSwissRound1(field, config, sourceGroups);
    expect(first).toEqual(generateSwissRound1(field, config, sourceGroups));
    const conflicts = first.matches.filter((match) => {
      if (match.a.kind !== 'team' || match.b.kind !== 'team') return false;
      return sourceGroups.get(match.a.teamId) === sourceGroups.get(match.b.teamId);
    });
    expect(first.matches).toHaveLength(3);
    expect(conflicts).toHaveLength(1);
  });

  it('avoids same-source groups in the Swiss first round', () => {
    const stage: StageRecord = {
      id: 'stage-swiss',
      divisionId: 'div-1',
      stageOrder: 2,
      name: '瑞士複賽',
      format: 'swiss',
      config: { ...defaultStageConfig('swiss'), roundCount: 3, advanceCount: null },
      status: 'draft',
    };
    stage.config.pairingRule = 'avoid-v1';
    const qualifiers = groupedQualifiers(4);
    const input = {
      tournamentId: 'tour-1',
      stage,
      matches: drawnStage(stage, qualifiers.length),
      order: qualifiers.map((candidate) => candidate.teamId),
      qualifiers,
      sourceGroupCount: 4,
      teamNames: new Map(qualifiers.map((candidate) => [candidate.teamId, candidate.teamId])),
    };
    const result = planNextStageDraw(input);
    expect(result).toEqual(planNextStageDraw(input));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const byId = new Map(qualifiers.map((candidate) => [candidate.teamId, candidate]));
    const firstRound = result.value.fills.filter((fill) => fill.matchKey.startsWith('swiss:r1:'));
    expect(firstRound).toHaveLength(4);
    for (const match of firstRound) {
      const a = byId.get(match.teamAId ?? '');
      const b = byId.get(match.teamBId ?? '');
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a?.group).not.toBe(b?.group);
    }
  });

  it('is idempotent', () => {
    const drawn = drawnFinals(stage, 4);
    const order = ['t1', 't5', 't2', 't6'];
    const first = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawn,
      order,
      teamNames: NAMES,
    });

    expect(first.ok).toBe(true);

    if (!first.ok) return;

    const applied = drawn.map((match) => {
      const fill = first.value.fills.find((entry) => entry.matchKey === match.matchKey);

      return fill === undefined
        ? match
        : { ...match, teamAId: fill.teamAId, teamBId: fill.teamBId };
    });

    const second = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: applied,
      order,
      teamNames: NAMES,
    });

    expect(second).toMatchObject({ ok: true, value: { fills: [] } });
  });

  it('refuses when a match of the next stage is already scored differently', () => {
    const drawn = drawnFinals(stage, 4).map((match) =>
      match.matchKey === 'se:r1:m1'
        ? { ...match, teamAId: 't1', teamBId: 't5', scoreA: 13, scoreB: 7 }
        : match,
    );

    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawn,
      order: ['t1', 't5', 't2', 't6'],
      teamNames: NAMES,
    });

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(result.error).toContain('已經輸入比分');
  });

  it('refuses when the drawn bracket is the wrong size', () => {
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, 4),
      order: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'],
      teamNames: NAMES,
    });

    expect(result.ok).toBe(false);
  });

  it('never writes a placeholder id into a team column', () => {
    const result = planNextStageDraw({
      tournamentId: 'tour-1',
      stage,
      matches: drawnFinals(stage, 4),
      order: ['t1', 't5', 't2', 't6'],
      teamNames: NAMES,
    });

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    for (const fill of result.value.fills) {
      for (const teamId of [fill.teamAId, fill.teamBId]) {
        expect(teamId?.startsWith(PLACEHOLDER_TEAM_PREFIX) ?? false).toBe(false);
      }
    }
  });
});

describe('eliminationGrouping', () => {
  // 第十屆星芽盃測試（2026-10-21）：4 組分組雙敗、每組取 2、名次範圍 2，排名頁曾因沒帶分組而擋住晉級。
  const placements: EliminationPlacements = {
    scope: 2,
    placements: Array.from({ length: 4 }, (_unusedGroup, groupIndex) =>
      Array.from({ length: 2 }, (_unusedPlace, placeIndex) => ({
        rank: (placeIndex + 1) as 1 | 2,
        teamId: `g${groupIndex + 1}-r${placeIndex + 1}`,
        decidedBy: `gde:g${groupIndex + 1}:place-${placeIndex + 1}`,
        group: groupIndex + 1,
      })),
    ).flat(),
    complete: true,
  };
  const stage = {
    format: 'group_double_elim' as const,
    config: { ...defaultStageConfig('group_double_elim'), groupCount: 4, advanceCount: 8 },
  };

  it('counts a group double elimination per group', () => {
    expect(eliminationGrouping(stage)).toEqual({ grouped: true, groupCount: 4 });

    // Without the grouping the plan reads "前 8 名" across the stage and blocks.
    expect(planEliminationAdvancement({
      stageName: '小組賽', advanceCount: 8, placements, outstanding: 0,
    }).blockedReason).toContain('前 8 名');

    const plan = planEliminationAdvancement({
      stageName: '小組賽',
      advanceCount: 8,
      placements,
      outstanding: 0,
      ...eliminationGrouping(stage),
    });

    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified).toHaveLength(8);
  });

  it('leaves a whole-stage elimination ungrouped', () => {
    expect(eliminationGrouping({ format: 'single_elim', config: defaultStageConfig('single_elim') })).toEqual({});
  });
});
