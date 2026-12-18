import {
  applyBracketSnapshot,
  applyGroupDoubleEliminationSnapshot,
  applyGroupSnapshot,
  normalizedUnit,
  type BracketDrawSnapshot,
  type DrawSnapshot,
  type GroupDoubleElimDrawSnapshot,
  type GroupDrawSnapshot,
} from './draw';
import { seedOrder } from './elimination';
import { pairSwissFirstRound } from './swiss';
import type { Team } from './types';

export type AdjustmentWarning =
  | { kind: 'same_unit_group'; teamIds: [string, string]; group: number }
  | {
      kind: 'same_unit_first_round';
      teamIds: [string, string];
      round: 1;
      match: number;
      group?: number;
    };

function assertAdjusted(snapshot: object): void {
  const record = snapshot as Record<string, unknown>;
  if (
    Object.prototype.hasOwnProperty.call(record, 'adjusted') &&
    record.adjusted !== true
  ) {
    throw new Error('draw snapshot adjusted marker must be true when present');
  }
}

function uniquePosition(values: readonly string[], teamId: string, field: string): number {
  let position = -1;
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] !== teamId) continue;
    if (position !== -1) throw new Error(`team ${teamId} appears more than once in ${field}`);
    position = index;
  }
  if (position === -1) throw new Error(`team ${teamId} is not present in ${field}`);
  return position;
}

function uniqueGroupPosition(
  groups: readonly (readonly string[])[],
  teamId: string,
  field: string,
): { group: number; position: number } {
  let found: { group: number; position: number } | undefined;
  for (let group = 0; group < groups.length; group += 1) {
    const position = uniquePositionOrMissing(groups[group], teamId, `${field}[${group}]`);
    if (position === -1) continue;
    if (found !== undefined) throw new Error(`team ${teamId} appears more than once in ${field}`);
    found = { group, position };
  }
  if (found === undefined) throw new Error(`team ${teamId} is not present in ${field}`);
  return found;
}

function uniquePositionOrMissing(values: readonly string[], teamId: string, field: string): number {
  let position = -1;
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] !== teamId) continue;
    if (position !== -1) throw new Error(`team ${teamId} appears more than once in ${field}`);
    position = index;
  }
  return position;
}

function swapped<T extends DrawSnapshot>(snapshot: T, changes: Partial<T>): T {
  return { ...snapshot, ...changes, adjusted: true } as T;
}

/** Returns a new snapshot with two known teams exchanged and marked as adjusted. */
export function swapInSnapshot(
  snapshot: DrawSnapshot,
  teamIdA: string,
  teamIdB: string,
): DrawSnapshot {
  if (teamIdA === teamIdB) throw new Error('cannot swap a team with itself');
  assertAdjusted(snapshot);

  if (snapshot.kind === 'groups') {
    const positionA = uniqueGroupPosition(snapshot.groups, teamIdA, 'groups');
    const positionB = uniqueGroupPosition(snapshot.groups, teamIdB, 'groups');
    const groups = snapshot.groups.map((group) => [...group]);
    groups[positionA.group][positionA.position] = teamIdB;
    groups[positionB.group][positionB.position] = teamIdA;
    return swapped(snapshot, { groups });
  }

  if ('order' in snapshot) {
    const positionA = uniquePosition(snapshot.order, teamIdA, 'order');
    const positionB = uniquePosition(snapshot.order, teamIdB, 'order');
    const order = [...snapshot.order];
    order[positionA] = teamIdB;
    order[positionB] = teamIdA;
    return swapped(snapshot, { order });
  }

  const groupA = uniqueGroupPosition(snapshot.groups, teamIdA, 'groups');
  const groupB = uniqueGroupPosition(snapshot.groups, teamIdB, 'groups');
  const orderA = uniqueGroupPosition(snapshot.bracketOrders, teamIdA, 'bracketOrders');
  const orderB = uniqueGroupPosition(snapshot.bracketOrders, teamIdB, 'bracketOrders');
  if (groupA.group !== orderA.group || groupB.group !== orderB.group) {
    throw new Error('group double-elimination bracket order does not match group membership');
  }

  const groups = snapshot.groups.map((group) => [...group]);
  const bracketOrders = snapshot.bracketOrders.map((order) => [...order]);
  if (groupA.group !== groupB.group) {
    groups[groupA.group][groupA.position] = teamIdB;
    groups[groupB.group][groupB.position] = teamIdA;
  }
  bracketOrders[orderA.group][orderA.position] = teamIdB;
  bracketOrders[orderB.group][orderB.position] = teamIdA;
  return swapped(snapshot, { groups, bracketOrders });
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameStringMatrix(left: readonly (readonly string[])[], right: readonly (readonly string[])[]): boolean {
  return left.length === right.length && left.every((row, index) => sameStringList(row, right[index]));
}

function sameSnapshot(left: DrawSnapshot, right: DrawSnapshot): boolean {
  if (left.kind !== right.kind || left.version !== right.version || left.adjusted !== right.adjusted ||
      !sameStringList(left.inputTeamIds, right.inputTeamIds)) return false;

  if ('order' in left && 'order' in right) {
    return sameStringList(left.order, right.order);
  }
  if (left.kind === 'groups' && right.kind === 'groups') {
    return left.method === right.method && left.sameUnit === right.sameUnit &&
      left.groupCount === right.groupCount && sameStringMatrix(left.groups, right.groups);
  }
  if (left.kind === 'group_double_elim' && right.kind === 'group_double_elim') {
    return left.method === right.method && left.sameUnit === right.sameUnit &&
      left.groupCount === right.groupCount && sameStringMatrix(left.groups, right.groups) &&
      sameStringMatrix(left.bracketOrders, right.bracketOrders);
  }
  return false;
}

/**
 * Checks a submitted adjusted snapshot by replaying the transpositions implied
 * by its positions through `swapInSnapshot`. This proves the candidate is
 * reachable through the same operation exposed by the editor, including the
 * synchronized group membership and seed order in grouped double elimination.
 */
export function isSnapshotProducedBySwaps(
  current: DrawSnapshot,
  candidate: DrawSnapshot,
): boolean {
  if (candidate.adjusted !== true || current.kind !== candidate.kind || current.version !== candidate.version ||
      !sameStringList(current.inputTeamIds, candidate.inputTeamIds)) return false;

  let replay: DrawSnapshot = current;
  let changed = false;

  if ('order' in current && 'order' in candidate) {
    if (current.order.length !== candidate.order.length) return false;
    for (let index = 0; index < current.order.length; index += 1) {
      const from = 'order' in replay ? replay.order[index] : undefined;
      const to = candidate.order[index];
      if (from === undefined || to === undefined) return false;
      if (from !== to) {
        try {
          replay = swapInSnapshot(replay, from, to);
        } catch {
          return false;
        }
        changed = true;
      }
    }
    return changed && sameSnapshot(replay, candidate);
  }

  if (current.kind === 'groups' && candidate.kind === 'groups') {
    if (current.method !== candidate.method || current.sameUnit !== candidate.sameUnit ||
        current.groupCount !== candidate.groupCount || current.groups.length !== candidate.groups.length ||
        current.groups.some((group, index) => group.length !== candidate.groups[index]?.length)) return false;
    for (let groupIndex = 0; groupIndex < current.groups.length; groupIndex += 1) {
      for (let position = 0; position < current.groups[groupIndex].length; position += 1) {
        const from = replay.kind === 'groups' ? replay.groups[groupIndex]?.[position] : undefined;
        const to = candidate.groups[groupIndex]?.[position];
        if (from === undefined || to === undefined) return false;
        if (from !== to) {
          try {
            replay = swapInSnapshot(replay, from, to);
          } catch {
            return false;
          }
          changed = true;
        }
      }
    }
    return changed && sameSnapshot(replay, candidate);
  }

  if (current.kind !== 'group_double_elim' || candidate.kind !== 'group_double_elim' ||
      current.method !== candidate.method || current.sameUnit !== candidate.sameUnit ||
      current.groupCount !== candidate.groupCount || current.groups.length !== candidate.groups.length ||
      current.groups.some((group, index) => group.length !== candidate.groups[index]?.length) ||
      current.bracketOrders.length !== candidate.bracketOrders.length ||
      current.bracketOrders.some((order, index) => order.length !== candidate.bracketOrders[index]?.length)) {
    return false;
  }

  for (let groupIndex = 0; groupIndex < current.groups.length; groupIndex += 1) {
    for (let position = 0; position < current.groups[groupIndex].length; position += 1) {
      const from = replay.kind === 'group_double_elim' ? replay.groups[groupIndex]?.[position] : undefined;
      const to = candidate.groups[groupIndex]?.[position];
      if (from === undefined || to === undefined) return false;
      if (from !== to) {
        try {
          replay = swapInSnapshot(replay, from, to);
        } catch {
          return false;
        }
        changed = true;
      }
    }
  }

  // Swapping two teams within one GDE group changes only that group's seed
  // order; group membership intentionally stays in place. Replay those
  // within-group transpositions after cross-group membership is aligned.
  for (let groupIndex = 0; groupIndex < current.bracketOrders.length; groupIndex += 1) {
    for (let position = 0; position < current.bracketOrders[groupIndex].length; position += 1) {
      const from = replay.kind === 'group_double_elim'
        ? replay.bracketOrders[groupIndex]?.[position]
        : undefined;
      const to = candidate.bracketOrders[groupIndex]?.[position];
      if (from === undefined || to === undefined) return false;
      if (from !== to) {
        try {
          replay = swapInSnapshot(replay, from, to);
        } catch {
          return false;
        }
        changed = true;
      }
    }
  }
  return changed && sameSnapshot(replay, candidate);
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length || new Set(left).size !== left.length || new Set(right).size !== right.length) {
    return false;
  }
  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}

function assertSnapshotIds(inputTeamIds: readonly string[], ids: readonly string[], field: string): void {
  if (
    !Array.isArray(inputTeamIds) ||
    !inputTeamIds.every((id) => typeof id === 'string') ||
    !Array.isArray(ids) ||
    !ids.every((id) => typeof id === 'string') ||
    !sameIds(inputTeamIds, ids)
  ) {
    throw new Error(`draw snapshot ${field} does not match its input teams`);
  }
}

function nextPowerOfTwo(count: number): number {
  let size = 1;
  while (size < count) size *= 2;
  return size;
}

function byeHoldersForOrder(order: readonly string[]): string[] {
  if (order.length < 2) return [];
  const seeds = seedOrder(nextPowerOfTwo(order.length));
  const holders: string[] = [];
  for (let index = 0; index < seeds.length; index += 2) {
    const seedA = seeds[index];
    const seedB = seeds[index + 1];
    const teamA = seedA <= order.length ? order[seedA - 1] : undefined;
    const teamB = seedB <= order.length ? order[seedB - 1] : undefined;
    if (teamA !== undefined && teamB === undefined) holders.push(teamA);
    else if (teamB !== undefined && teamA === undefined) holders.push(teamB);
  }
  return holders;
}

/** Returns team ids that receive a first-round bye under the current seed orders. */
export function byeHolders(snapshot: DrawSnapshot): string[] {
  assertAdjusted(snapshot);
  if (snapshot.kind === 'groups') {
    assertSnapshotIds(snapshot.inputTeamIds, snapshot.groups.flat(), 'groups');
    return [];
  }
  if ('order' in snapshot) {
    assertSnapshotIds(snapshot.inputTeamIds, snapshot.order, 'order');
    if (snapshot.kind === 'swiss') {
      return pairSwissFirstRound(snapshot.order).flatMap(({ a, b }) =>
        a.kind === 'team' && b.kind === 'bye' ? [a.teamId] : [],
      );
    }
    return byeHoldersForOrder(snapshot.order);
  }

  assertSnapshotIds(snapshot.inputTeamIds, snapshot.groups.flat(), 'groups');
  if (snapshot.groups.length !== snapshot.bracketOrders.length) {
    throw new Error('group double-elimination bracket order count does not match groups');
  }
  const holders: string[] = [];
  snapshot.groups.forEach((group, index) => {
    assertSnapshotIds(group, snapshot.bracketOrders[index], `bracketOrders[${index}]`);
    holders.push(...byeHoldersForOrder(snapshot.bracketOrders[index]));
  });
  return holders;
}

function sameUnitGroupWarnings(
  ids: readonly string[],
  group: number,
  teamById: ReadonlyMap<string, Team>,
): AdjustmentWarning[] {
  const warnings: AdjustmentWarning[] = [];
  for (let left = 0; left < ids.length; left += 1) {
    const leftId = ids[left];
    const leftUnit = normalizedUnit(teamById.get(leftId) as Team);
    if (leftUnit === null) continue;
    for (let right = left + 1; right < ids.length; right += 1) {
      const rightId = ids[right];
      if (normalizedUnit(teamById.get(rightId) as Team) === leftUnit) {
        warnings.push({ kind: 'same_unit_group', teamIds: [leftId, rightId], group });
      }
    }
  }
  return warnings;
}

function sameUnitFirstRoundWarnings(
  order: readonly Team[],
  teamById: ReadonlyMap<string, Team>,
  group?: number,
): AdjustmentWarning[] {
  if (order.length < 2) return [];
  const seeds = seedOrder(nextPowerOfTwo(order.length));
  const warnings: AdjustmentWarning[] = [];
  for (let index = 0; index < seeds.length; index += 2) {
    const seedA = seeds[index];
    const seedB = seeds[index + 1];
    const teamA = seedA <= order.length ? order[seedA - 1] : undefined;
    const teamB = seedB <= order.length ? order[seedB - 1] : undefined;
    if (teamA === undefined || teamB === undefined) continue;
    const unitA = normalizedUnit(teamById.get(teamA.id) as Team);
    if (unitA === null || normalizedUnit(teamById.get(teamB.id) as Team) !== unitA) continue;
    warnings.push({
      kind: 'same_unit_first_round',
      teamIds: [teamA.id, teamB.id],
      round: 1,
      match: index / 2 + 1,
      ...(group === undefined ? {} : { group }),
    });
  }
  return warnings;
}

/** Returns structured warnings for same-unit group membership and first-round matchups. */
export function adjustmentWarnings(
  snapshot: DrawSnapshot,
  teams: readonly Team[],
): AdjustmentWarning[] {
  const teamById = new Map(teams.map((team) => [team.id, team]));
  if (teamById.size !== teams.length) throw new Error('duplicate team id in draw input');

  if (snapshot.kind === 'groups') {
    const groups = applyGroupSnapshot(snapshot as GroupDrawSnapshot, teams);
    return groups.flatMap((group, index) =>
      sameUnitGroupWarnings(group.map((team) => team.id), index + 1, teamById),
    );
  }
  if (snapshot.kind === 'bracket') {
    const order = applyBracketSnapshot(snapshot as BracketDrawSnapshot, teams);
    return sameUnitFirstRoundWarnings(order, teamById);
  }
  if (snapshot.kind === 'swiss') {
    assertSnapshotIds(teams.map(({ id }) => id), snapshot.order, 'order');
    return pairSwissFirstRound(snapshot.order).flatMap(({ a, b }, index): AdjustmentWarning[] => {
      if (a.kind !== 'team' || b.kind !== 'team') return [];
      const unit = normalizedUnit(teamById.get(a.teamId)!);
      return unit !== null && normalizedUnit(teamById.get(b.teamId)!) === unit
        ? [{ kind: 'same_unit_first_round', teamIds: [a.teamId, b.teamId], round: 1, match: index + 1 }]
        : [];
    });
  }

  const groups = applyGroupDoubleEliminationSnapshot(snapshot as GroupDoubleElimDrawSnapshot, teams);
  return groups.flatMap((draw) => [
    ...sameUnitGroupWarnings(draw.teams.map((team) => team.id), draw.group, teamById),
    ...sameUnitFirstRoundWarnings(draw.bracketOrder, teamById, draw.group),
  ]);
}
