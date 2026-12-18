import { describe, expect, it } from 'vitest';

import {
  applyBracketSnapshot,
  applyGroupDoubleEliminationSnapshot,
  applyGroupSnapshot,
  adjustmentWarnings,
  byeHolders,
  drawBracketOrder,
  drawGroupDoubleElimination,
  drawGroups,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateRoundRobin,
  isSnapshotProducedBySwaps,
  snapshotMatchesInput,
  swapInSnapshot,
  type DrawRng,
  type DrawSnapshot,
  type GeneratedBracket,
  type Team,
} from './index';
import { generateSingleElimination } from './elimination';
import type { StageConfig } from './types';

function fixedRng(...values: number[]): DrawRng {
  let index = 0;
  return () => values[index++] ?? 0;
}

function field(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `Team ${index + 1}`,
    seed: index + 1,
  }));
}

const eliminationConfig: StageConfig = {
  format: 'single_elim',
  pointsToWin: 13,
  time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
};

describe('draw snapshots', () => {
  it('rebuilds groups and bracket order exactly from their snapshots', () => {
    const teams = field(8);
    const groups = drawGroups(
      teams,
      { method: 'random', sameUnit: 'allow', groupCount: 3 },
      fixedRng(0.2, 0.8, 0.1, 0.5, 0.3, 0.9, 0.4),
    );
    const bracket = drawBracketOrder(teams, fixedRng(0.3));

    expect(applyGroupSnapshot(groups, [...teams].reverse()).map((group) => group.map((team) => team.id)))
      .toEqual(groups.groups);
    expect(applyBracketSnapshot(bracket, [...teams].reverse()).map((team) => team.id))
      .toEqual(bracket.order);
    expect(snapshotMatchesInput(groups, teams, {
      groupMethod: 'random', sameUnit: 'allow', groupCount: 3,
    })).toBe(true);
    expect(snapshotMatchesInput(groups, teams, {
      groupMethod: 'random', sameUnit: 'allow', groupCount: 3,
    })).toBe(true);
    const seedSnapshot = drawGroups(
      teams,
      { method: 'seed', sameUnit: 'separate', groupCount: 3 },
      fixedRng(0.2, 0.8, 0.1),
    );
    expect(snapshotMatchesInput(seedSnapshot, teams, {
      groupMethod: 'seed', sameUnit: 'separate', groupCount: 3,
    })).toBe(true);
    expect(snapshotMatchesInput(drawGroups(
      teams,
      { method: 'random', sameUnit: 'separate', groupCount: 3 },
      fixedRng(0.2, 0.8, 0.1),
    ), teams, { groupCount: 3 })).toBe(true);
    expect(groups.inputTeamIds).toEqual(teams.map((team) => team.id).sort());
    expect(snapshotMatchesInput(groups, teams, {
      groupMethod: 'seed', sameUnit: 'allow', groupCount: 3,
    })).toBe(false);
    expect(snapshotMatchesInput(groups, teams, {
      groupMethod: 'random', sameUnit: 'separate', groupCount: 3,
    })).toBe(false);
    expect(snapshotMatchesInput(groups, teams, {
      groupMethod: 'random', sameUnit: 'allow', groupCount: 2,
    })).toBe(false);
    expect(snapshotMatchesInput(bracket, teams, {})).toBe(true);
    expect(bracket.inputTeamIds).toEqual(teams.map((team) => team.id).sort());
  });

  it('uses a group snapshot to build round-robin assignments and matches', () => {
    const teams = field(8);
    const snapshot = drawGroups(
      teams,
      { method: 'random', sameUnit: 'allow', groupCount: 3 },
      fixedRng(0.2, 0.8, 0.1, 0.5, 0.3, 0.9, 0.4),
    );
    const config: StageConfig = {
      format: 'round_robin',
      pointsToWin: 11,
      groupCount: 3,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    };
    const bracket = generateRoundRobin(teams, config, snapshot);

    expect(Object.fromEntries(snapshot.groups.flatMap((group, index) =>
      group.map((id) => [id, index + 1] as const),
    ))).toEqual(bracket.groupAssignments);
  });

  it('repeats a draw for the same input and fixed rng sequence', () => {
    const teams = field(9).map((team) => ({ ...team, seed: null }));
    const options = { method: 'random' as const, sameUnit: 'allow' as const, groupCount: 4 };
    const sequence = [0.11, 0.52, 0.73, 0.28, 0.94, 0.39, 0.65, 0.04];

    expect(drawGroups(teams, options, fixedRng(...sequence)))
      .toEqual(drawGroups(teams, options, fixedRng(...sequence)));
    expect(drawBracketOrder(teams, fixedRng(...sequence)))
      .toEqual(drawBracketOrder(teams, fixedRng(...sequence)));
  });

  it('deals seeds in snake order and shuffles unseeded teams after all seeds', () => {
    const teams = field(8).map((team, index) => ({
      ...team,
      seed: index < 4 ? index + 1 : null,
    }));
    const groups = drawGroups(
      teams,
      { method: 'seed', sameUnit: 'allow', groupCount: 3 },
      fixedRng(0.25, 0.75, 0.5),
    );

    expect(groups.groups).toEqual([
      ['t1', 't8', 't7'],
      ['t2', 't5', 't6'],
      ['t3', 't4'],
    ]);

    const bracket = drawBracketOrder(teams, fixedRng(0));
    expect(bracket.order.slice(0, 4)).toEqual(['t1', 't2', 't3', 't4']);
    expect(new Set(bracket.order.slice(4))).toEqual(new Set(['t5', 't6', 't7', 't8']));
  });

  it('spreads normalized same-unit names and keeps unit counts within one', () => {
    const teams: Team[] = [
      ...Array.from({ length: 7 }, (_unused, index) => ({
        id: `club-${index + 1}`,
        name: `Club ${index + 1}`,
        seed: index + 1,
        org: index === 0 ? 'Club A' : index === 1 ? 'Ｃｌｕｂ Ａ  ' : 'Club A',
      })),
      ...Array.from({ length: 4 }, (_unused, index) => ({
        id: `other-${index + 1}`,
        name: `Other ${index + 1}`,
        seed: index + 8,
        org: `Other ${index + 1}`,
      })),
    ];
    const snapshot = drawGroups(
      teams,
      { method: 'seed', sameUnit: 'separate', groupCount: 3 },
      fixedRng(0.4, 0.7, 0.2),
    );

    const clubCounts = snapshot.groups.map((group) =>
      group.filter((id) => id.startsWith('club-')).length,
    );
    expect([...clubCounts].sort()).toEqual([2, 2, 3]);
    expect(Math.max(...clubCounts) - Math.min(...clubCounts)).toBe(1);
    expect(snapshot.groups.map((group) => group.length).sort()).toEqual([3, 4, 4]);

    const twoSameUnitTeams = teams.slice(0, 2);
    const twoTeamSnapshot = drawGroups(
      twoSameUnitTeams,
      { method: 'random', sameUnit: 'separate', groupCount: 3 },
      fixedRng(0.1, 0.8),
    );
    const groupByTeam = new Map(twoTeamSnapshot.groups.flatMap((group, index) =>
      group.map((id) => [id, index] as const),
    ));
    expect(groupByTeam.get('club-1')).not.toBe(groupByTeam.get('club-2'));

    const allowed = drawGroups(
      field(4).map((team, index) => ({
        ...team,
        org: index >= 2 ? 'Club A' : `Other ${index}`,
      })),
      { method: 'seed', sameUnit: 'allow', groupCount: 3 },
      fixedRng(),
    );
    expect(allowed.groups[2]).toEqual(['t3', 't4']);
  });

  it('keeps every group within one team of every other group', () => {
    for (const teamCount of [2, 5, 8, 11, 17]) {
      for (const sameUnit of ['separate', 'allow'] as const) {
        const teams = field(teamCount).map((team) => ({ ...team, org: `org-${Number(team.id.slice(1)) % 4}` }));
        const snapshot = drawGroups(
          teams,
          { method: 'random', sameUnit, groupCount: 4 },
          fixedRng(0.37, 0.61, 0.05, 0.88, 0.42, 0.73, 0.19, 0.51, 0.92, 0.23,
            0.67, 0.34, 0.12, 0.79, 0.48, 0.03, 0.56, 0.84, 0.29, 0.71),
        );
        const counts = snapshot.groups.map((group) => group.length);
        expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('uses standard seeded byes and lottery-selected unseeded byes', () => {
    const seeded = field(6).map((team, index) => ({
      ...team,
      seed: index < 2 ? index + 1 : null,
    }));
    const seededSnapshot = drawBracketOrder(seeded, fixedRng(0.2, 0.8, 0.4, 0.6));
    const seededBracket = generateSingleElimination(seeded, eliminationConfig, seededSnapshot);
    const seededByes = seededBracket.matches
      .filter((match) => match.round === 1 && (match.a.kind === 'bye' || match.b.kind === 'bye'))
      .map((match) => match.a.kind === 'team' ? match.a.teamId : match.b.kind === 'team' ? match.b.teamId : '');
    expect(seededByes.sort()).toEqual(['t1', 't2']);

    const unseeded = field(6).map((team) => ({ ...team, seed: null }));
    const first = drawBracketOrder(unseeded, fixedRng(0));
    const second = drawBracketOrder(unseeded, fixedRng(0.7, 0.2, 0.9, 0.4, 0.1));
    expect(first.order).not.toEqual(second.order);
    const byeIds = (order: string[]) => {
      const bracket = generateSingleElimination(unseeded, eliminationConfig, {
        ...first,
        order,
      });
      return bracket.matches
        .filter((match) => match.round === 1 && (match.a.kind === 'bye' || match.b.kind === 'bye'))
        .map((match) => match.a.kind === 'team' ? match.a.teamId : match.b.kind === 'team' ? match.b.teamId : '')
        .sort();
    };
    expect(byeIds(first.order)).not.toEqual(byeIds(second.order));
  });
});

describe('manual draw adjustments', () => {
  function byesInFirstWinnersRound(
    bracket: GeneratedBracket,
    keyPrefix: string,
  ): string[] {
    return bracket.matches
      .filter((match) =>
        match.key.startsWith(keyPrefix) && match.round === 1 &&
        (match.a.kind === 'bye' || match.b.kind === 'bye'),
      )
      .flatMap((match) => {
        const teamSlot = match.a.kind === 'team' ? match.a : match.b.kind === 'team' ? match.b : null;
        return teamSlot === null ? [] : [teamSlot.teamId];
      });
  }

  function matchKeys(bracket: { matches: { key: string }[] }): string[] {
    return bracket.matches.map((match) => match.key).sort();
  }

  it('swaps teams in all snapshot kinds without changing group or slot counts', () => {
    const teams = field(4);
    const groupSnapshot: DrawSnapshot = {
      version: 1,
      kind: 'groups',
      method: 'random',
      sameUnit: 'allow',
      groupCount: 2,
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      groups: [['t1', 't2'], ['t3', 't4']],
    };
    const groupOriginal = structuredClone(groupSnapshot);
    const sameGroupSwap = swapInSnapshot(groupSnapshot, 't1', 't2');
    const crossGroupSwap = swapInSnapshot(groupSnapshot, 't2', 't3');
    expect(groupSnapshot).toEqual(groupOriginal);
    expect(sameGroupSwap.kind === 'groups' && sameGroupSwap.groups).toEqual([['t2', 't1'], ['t3', 't4']]);
    expect(crossGroupSwap.kind === 'groups' && crossGroupSwap.groups).toEqual([['t1', 't3'], ['t2', 't4']]);
    for (const result of [sameGroupSwap, crossGroupSwap]) {
      expect(result.adjusted).toBe(true);
      expect(result.inputTeamIds).toEqual(groupSnapshot.inputTeamIds);
      if (result.kind === 'groups') expect(result.groups.map((group) => group.length)).toEqual([2, 2]);
    }

    const bracketSnapshot: DrawSnapshot = {
      version: 1,
      kind: 'bracket',
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      order: ['t1', 't2', 't3', 't4'],
    };
    const bracketSwap = swapInSnapshot(bracketSnapshot, 't1', 't4');
    expect(bracketSwap.kind === 'bracket' && bracketSwap.order).toEqual(['t4', 't2', 't3', 't1']);
    expect(bracketSwap.adjusted).toBe(true);
    expect(bracketSwap.inputTeamIds).toEqual(bracketSnapshot.inputTeamIds);

    const groupedEliminationSnapshot: DrawSnapshot = {
      version: 1,
      kind: 'group_double_elim',
      method: 'seed',
      sameUnit: 'allow',
      groupCount: 2,
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      groups: [['t1', 't2'], ['t3', 't4']],
      bracketOrders: [['t2', 't1'], ['t4', 't3']],
    };
    const groupedOriginal = structuredClone(groupedEliminationSnapshot);
    const groupedSameSwap = swapInSnapshot(groupedEliminationSnapshot, 't1', 't2');
    const groupedCrossSwap = swapInSnapshot(groupedEliminationSnapshot, 't2', 't3');
    expect(groupedEliminationSnapshot).toEqual(groupedOriginal);
    expect(groupedSameSwap.kind === 'group_double_elim' && groupedSameSwap.groups)
      .toEqual(groupedEliminationSnapshot.groups);
    expect(groupedSameSwap.kind === 'group_double_elim' && groupedSameSwap.bracketOrders)
      .toEqual([['t1', 't2'], ['t4', 't3']]);
    expect(groupedCrossSwap.kind === 'group_double_elim' && groupedCrossSwap.groups)
      .toEqual([['t1', 't3'], ['t2', 't4']]);
    expect(groupedCrossSwap.kind === 'group_double_elim' && groupedCrossSwap.bracketOrders)
      .toEqual([['t3', 't1'], ['t4', 't2']]);
    expect(groupedCrossSwap.adjusted).toBe(true);
    expect(groupedCrossSwap.inputTeamIds).toEqual(groupedEliminationSnapshot.inputTeamIds);
    if (groupedCrossSwap.kind === 'group_double_elim') {
      expect(groupedCrossSwap.groups.map((group) => group.length)).toEqual([2, 2]);
      expect(groupedCrossSwap.bracketOrders.map((order) => order.length)).toEqual([2, 2]);
    }
    if (groupedCrossSwap.kind !== 'group_double_elim') throw new Error('expected grouped snapshot');
    expect(applyGroupDoubleEliminationSnapshot(groupedCrossSwap, teams)).toHaveLength(2);
  });

  it('rejects self swaps and teams missing from the snapshot', () => {
    const snapshot = drawBracketOrder(field(4), fixedRng());
    expect(() => swapInSnapshot(snapshot, 't1', 't1')).toThrow();
    expect(() => swapInSnapshot(snapshot, 't1', 'missing')).toThrow();
  });

  it('accepts only snapshots replayable through swaps from the current draw', () => {
    const groups: DrawSnapshot = {
      version: 1,
      kind: 'groups',
      method: 'random',
      sameUnit: 'allow',
      groupCount: 2,
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      groups: [['t1', 't2'], ['t3', 't4']],
    };
    const bracket: DrawSnapshot = {
      version: 1,
      kind: 'bracket',
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      order: ['t1', 't2', 't3', 't4'],
    };
    const grouped: DrawSnapshot = {
      version: 1,
      kind: 'group_double_elim',
      method: 'seed',
      sameUnit: 'allow',
      groupCount: 2,
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      groups: [['t1', 't2'], ['t3', 't4']],
      bracketOrders: [['t2', 't1'], ['t4', 't3']],
    };

    expect(isSnapshotProducedBySwaps(groups, swapInSnapshot(groups, 't1', 't4'))).toBe(true);
    expect(isSnapshotProducedBySwaps(bracket, swapInSnapshot(bracket, 't1', 't4'))).toBe(true);
    expect(isSnapshotProducedBySwaps(grouped, swapInSnapshot(grouped, 't1', 't4'))).toBe(true);
    expect(isSnapshotProducedBySwaps(grouped, swapInSnapshot(grouped, 't1', 't2'))).toBe(true);
    expect(isSnapshotProducedBySwaps(groups, { ...groups, adjusted: true })).toBe(false);
    expect(isSnapshotProducedBySwaps(groups, {
      ...groups,
      adjusted: true,
      inputTeamIds: ['t1', 't2', 't3', 't5'],
    })).toBe(false);
    expect(isSnapshotProducedBySwaps(groups, {
      ...groups,
      adjusted: true,
      groups: [['t1'], ['t2', 't3', 't4']],
    })).toBe(false);

    if (grouped.kind !== 'group_double_elim') throw new Error('expected grouped snapshot');
    expect(isSnapshotProducedBySwaps(grouped, {
      ...grouped,
      adjusted: true,
      bracketOrders: [['t1', 't2'], ['t4', 't3']],
    })).toBe(true);
  });

  it('derives and transfers byes for single elimination, double elimination, and each grouped bracket', () => {
    const singleTeams = field(6);
    const singleSnapshot = drawBracketOrder(singleTeams, fixedRng());
    const movedSingle = swapInSnapshot(singleSnapshot, 't1', 't6');
    if (movedSingle.kind !== 'bracket') throw new Error('expected a bracket snapshot');
    expect(byeHolders(singleSnapshot)).toHaveLength(2);
    expect(byeHolders(movedSingle)).toContain('t6');
    expect(byeHolders(movedSingle)).not.toContain('t1');
    const singleBefore = generateSingleElimination(singleTeams, eliminationConfig, singleSnapshot);
    const singleAfter = generateSingleElimination(singleTeams, eliminationConfig, movedSingle);
    expect(matchKeys(singleAfter)).toEqual(matchKeys(singleBefore));
    expect(singleAfter.matches).toHaveLength(singleBefore.matches.length);
    expect(byesInFirstWinnersRound(singleAfter, 'se:r1:').sort()).toEqual(byeHolders(movedSingle).sort());

    const doubleTeams = field(5);
    const doubleSnapshot = drawBracketOrder(doubleTeams, fixedRng());
    const movedDouble = swapInSnapshot(doubleSnapshot, 't1', 't5');
    if (movedDouble.kind !== 'bracket') throw new Error('expected a bracket snapshot');
    expect(byeHolders(doubleSnapshot)).toHaveLength(3);
    expect(byeHolders(movedDouble)).toContain('t5');
    expect(byeHolders(movedDouble)).not.toContain('t1');
    const doubleConfig: StageConfig = {
      ...eliminationConfig,
      format: 'double_elim',
      placementRule: 'band',
    };
    const doubleBefore = generateDoubleElimination(doubleTeams, doubleConfig, doubleSnapshot);
    const doubleAfter = generateDoubleElimination(doubleTeams, doubleConfig, movedDouble);
    expect(matchKeys(doubleAfter)).toEqual(matchKeys(doubleBefore));
    expect(doubleAfter.matches).toHaveLength(doubleBefore.matches.length);
    expect(byesInFirstWinnersRound(doubleAfter, 'de:wb:r1:').sort()).toEqual(byeHolders(movedDouble).sort());

    const groupedTeams = field(10);
    const groupedSnapshot = drawGroupDoubleElimination(groupedTeams, {
      method: 'seed',
      sameUnit: 'allow',
      groupCount: 2,
    }, fixedRng());
    const groupedMoved = swapInSnapshot(groupedSnapshot, 't1', 't8');
    if (groupedMoved.kind !== 'group_double_elim') throw new Error('expected a group double-elimination snapshot');
    expect(groupedSnapshot.groups.map((group) => group.length)).toEqual([5, 5]);
    expect(byeHolders(groupedSnapshot)).toHaveLength(6);
    expect(byeHolders(groupedMoved)).toContain('t8');
    expect(byeHolders(groupedMoved)).not.toContain('t1');
    const groupedConfig: StageConfig = {
      ...eliminationConfig,
      format: 'group_double_elim',
      groupCount: 2,
      groupMethod: 'seed',
      sameUnit: 'allow',
      placementScope: 5,
    };
    const groupedBefore = generateGroupDoubleElimination(groupedTeams, groupedConfig, groupedSnapshot);
    const groupedAfter = generateGroupDoubleElimination(groupedTeams, groupedConfig, groupedMoved);
    expect(matchKeys(groupedAfter)).toEqual(matchKeys(groupedBefore));
    expect(groupedAfter.matches).toHaveLength(groupedBefore.matches.length);
    const firstGroupByes = byeHolders(groupedMoved).filter((id) => groupedMoved.groups[0].includes(id));
    expect(byesInFirstWinnersRound(groupedAfter, 'gde:g1:wb:r1:').sort()).toEqual(firstGroupByes.sort());
  });

  it('reports same-unit groups and first-round meetings, then clears warnings after swaps', () => {
    const groupTeams: Team[] = [
      { id: 't1', name: '1', org: ' Club A ', seed: 1 },
      { id: 't2', name: '2', org: 'Ｃｌｕｂ Ａ', seed: 2 },
      { id: 't3', name: '3', org: '   ', seed: 3 },
      { id: 't4', name: '4', org: undefined, seed: 4 },
    ];
    const groups = {
      version: 1 as const,
      kind: 'groups' as const,
      method: 'random' as const,
      sameUnit: 'allow' as const,
      groupCount: 2,
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      groups: [['t1', 't2'], ['t3', 't4']],
    };
    expect(adjustmentWarnings(groups, groupTeams)).toEqual([
      { kind: 'same_unit_group', teamIds: ['t1', 't2'], group: 1 },
    ]);
    expect(adjustmentWarnings(swapInSnapshot(groups, 't2', 't3'), groupTeams)).toEqual([]);

    const bracketTeams = field(4).map((team, index) => ({
      ...team,
      org: index === 0 || index === 3 ? 'Ａ隊' : `Unit ${index}`,
    }));
    const bracket = {
      version: 1 as const,
      kind: 'bracket' as const,
      inputTeamIds: ['t1', 't2', 't3', 't4'],
      order: ['t1', 't2', 't3', 't4'],
    };
    expect(adjustmentWarnings(bracket, bracketTeams)).toEqual([
      { kind: 'same_unit_first_round', teamIds: ['t1', 't4'], round: 1, match: 1 },
    ]);
    expect(adjustmentWarnings(swapInSnapshot(bracket, 't4', 't2'), bracketTeams)).toEqual([]);

    const fiveTeams = field(5).map((team, index) => ({
      ...team,
      org: index < 3 ? 'Top Unit' : `Unit ${index}`,
    }));
    const fiveTeamBracket = {
      version: 1 as const,
      kind: 'bracket' as const,
      inputTeamIds: ['t1', 't2', 't3', 't4', 't5'],
      order: ['t1', 't2', 't3', 't4', 't5'],
    };
    expect(adjustmentWarnings(fiveTeamBracket, fiveTeams)).toEqual([]);
  });

  it('warns for grouped double-elimination memberships and matchups in each group', () => {
    const teams: Team[] = Array.from({ length: 8 }, (_unused, index) => ({
      id: `t${index + 1}`,
      name: `Team ${index + 1}`,
      org: index === 0 || index === 3 ? 'Same Unit' : `Unit ${index}`,
    }));
    const snapshot = {
      version: 1 as const,
      kind: 'group_double_elim' as const,
      method: 'seed' as const,
      sameUnit: 'allow' as const,
      groupCount: 2,
      inputTeamIds: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'],
      groups: [['t1', 't2', 't3', 't4'], ['t5', 't6', 't7', 't8']],
      bracketOrders: [['t1', 't2', 't3', 't4'], ['t5', 't6', 't7', 't8']],
    };
    expect(adjustmentWarnings(snapshot, teams)).toEqual([
      { kind: 'same_unit_group', teamIds: ['t1', 't4'], group: 1 },
      { kind: 'same_unit_first_round', teamIds: ['t1', 't4'], round: 1, match: 1, group: 1 },
    ]);
    expect(adjustmentWarnings(swapInSnapshot(snapshot, 't4', 't5'), teams)).toEqual([]);
  });

  it('accepts adjusted snapshots as the same inputs and generates identical brackets', () => {
    const teams = field(8);
    const roundRobinConfig: StageConfig = {
      ...eliminationConfig,
      format: 'round_robin',
      groupCount: 2,
      groupMethod: 'seed',
      sameUnit: 'allow',
    };
    const groups = drawGroups(teams, { method: 'seed', sameUnit: 'allow', groupCount: 2 }, fixedRng());
    const adjustedGroups = { ...groups, adjusted: true as const };
    expect(snapshotMatchesInput(adjustedGroups, teams, {
      groupMethod: 'seed', sameUnit: 'allow', groupCount: 2,
    })).toBe(true);
    expect(generateRoundRobin(teams, roundRobinConfig, adjustedGroups))
      .toEqual(generateRoundRobin(teams, roundRobinConfig, groups));

    const bracket = drawBracketOrder(teams, fixedRng());
    const adjustedBracket = { ...bracket, adjusted: true as const };
    expect(snapshotMatchesInput(adjustedBracket, teams, {})).toBe(true);
    expect(generateSingleElimination(teams, eliminationConfig, adjustedBracket))
      .toEqual(generateSingleElimination(teams, eliminationConfig, bracket));
    expect(generateDoubleElimination(teams, {
      ...eliminationConfig,
      format: 'double_elim',
      placementRule: 'band',
    }, adjustedBracket)).toEqual(generateDoubleElimination(teams, {
      ...eliminationConfig,
      format: 'double_elim',
      placementRule: 'band',
    }, bracket));

    const groupedConfig: StageConfig = {
      ...eliminationConfig,
      format: 'group_double_elim',
      groupCount: 2,
      groupMethod: 'seed',
      sameUnit: 'allow',
      placementScope: 4,
    };
    const grouped = drawGroupDoubleElimination(teams, {
      method: 'seed',
      sameUnit: 'allow',
      groupCount: 2,
    }, fixedRng());
    const adjustedGrouped = { ...grouped, adjusted: true as const };
    expect(snapshotMatchesInput(adjustedGrouped, teams, {
      groupMethod: 'seed', sameUnit: 'allow', groupCount: 2,
    })).toBe(true);
    expect(generateGroupDoubleElimination(teams, groupedConfig, adjustedGrouped))
      .toEqual(generateGroupDoubleElimination(teams, groupedConfig, grouped));
    expect(snapshotMatchesInput(
      { ...adjustedBracket, adjusted: false } as unknown as DrawSnapshot,
      teams,
      {},
    )).toBe(false);
  });
});
