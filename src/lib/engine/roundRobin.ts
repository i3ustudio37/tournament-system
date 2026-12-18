/**
 * Round robin — snake-seeded groups, circle-method draw.
 */

import type { GeneratedBracket, GeneratedMatch, StageConfig, Team } from './types';
import { applyGroupSnapshot, type GroupDrawSnapshot } from './draw';
import { cycleRounds, isRoundRobinCycleCount, ROUND_ROBIN_CYCLES_ENABLED } from './round-robin-cycles';

/**
 * Canonical team order: seeded teams first in seed order, then unseeded teams
 * by name. Every downstream decision keys off this order, so it is the single
 * place determinism has to be established.
 */
export function sortTeamsForDraw(teams: Team[]): Team[] {
  return [...teams].sort((x, y) => {
    const sx = x.seed ?? null;
    const sy = y.seed ?? null;
    if (sx !== null && sy !== null && sx !== sy) return sx - sy;
    if (sx !== null && sy === null) return -1;
    if (sx === null && sy !== null) return 1;
    if (x.name !== y.name) return x.name < y.name ? -1 : 1;
    return x.id < y.id ? -1 : 1;
  });
}

/**
 * Snake ("boustrophedon") distribution: 1,2,3 then 3,2,1 then 1,2,3 …
 * Straight dealing would stack every top seed's group-mate at the same
 * strength; snaking balances the sum of seeds across groups instead.
 */
export function snakeGroups(ordered: Team[], groupCount: number): Team[][] {
  const groups: Team[][] = Array.from({ length: groupCount }, () => []);
  ordered.forEach((team, index) => {
    const row = Math.floor(index / groupCount);
    const pos = index % groupCount;
    const target = row % 2 === 0 ? pos : groupCount - 1 - pos;
    groups[target].push(team);
  });
  return groups;
}

/** `null` stands in for the bye seat that makes an odd field even. */
type Seat = Team | null;

/**
 * Circle method: seat 0 stays put while the rest rotate one place per round,
 * which enumerates every pair exactly once in n-1 rounds.
 */
function circleRounds(members: Team[]): Seat[][][] {
  const seats: Seat[] = [...members];
  if (seats.length % 2 === 1) seats.push(null);

  const n = seats.length;
  const rounds: Seat[][][] = [];
  if (n < 2) return rounds;

  let arrangement = seats;
  for (let r = 0; r < n - 1; r += 1) {
    const pairs: Seat[][] = [];
    for (let i = 0; i < n / 2; i += 1) {
      pairs.push([arrangement[i], arrangement[n - 1 - i]]);
    }
    rounds.push(pairs);

    const [fixed, ...rotating] = arrangement;
    const last = rotating.pop();
    arrangement = last === undefined ? [fixed, ...rotating] : [fixed, last, ...rotating];
  }
  return rounds;
}

export function generateRoundRobin(
  teams: Team[],
  config: StageConfig,
  snapshot?: GroupDrawSnapshot,
  assignedGroups?: ReadonlyMap<string, number>,
): GeneratedBracket {
  const requestedCycles = config.cycleCount === undefined ? 1 : config.cycleCount;
  if (!isRoundRobinCycleCount(requestedCycles)) {
    throw new Error('round-robin cycleCount must be an integer from 1 to 4');
  }
  const cycleCount = ROUND_ROBIN_CYCLES_ENABLED ? requestedCycles : 1;
  const groupCount = Math.max(1, config.groupCount ?? 1);
  if (snapshot !== undefined && assignedGroups !== undefined) {
    throw new Error('group snapshot and explicit assignments cannot both be supplied');
  }
  if (snapshot && snapshot.groupCount !== groupCount) {
    throw new Error('group draw snapshot does not match the configured group count');
  }
  const ordered = sortTeamsForDraw(teams);
  const groups = snapshot
    ? applyGroupSnapshot(snapshot, teams)
    : assignedGroups === undefined
      ? snakeGroups(ordered, groupCount)
      : groupsFromAssignments(ordered, groupCount, assignedGroups);

  const groupAssignments: Record<string, number> = {};
  groups.forEach((members, index) => {
    for (const team of members) groupAssignments[team.id] = index + 1;
  });

  const matches: GeneratedMatch[] = [];
  const roundsPerCycle = cycleRounds(cycleCount, groups.map((members) => members.length));

  groups.forEach((members, groupIndex) => {
    const group = groupIndex + 1;
    const rounds = circleRounds(members);

    for (let cycle = 1; cycle <= cycleCount; cycle += 1) {
      const swapSides = cycle % 2 === 0;
      rounds.forEach((pairs, roundIndex) => {
        const round = (cycle - 1) * roundsPerCycle + roundIndex + 1;
        let matchIndex = 0;
        for (const [a, b] of pairs) {
          // The team drawn against the bye seat simply sits the round out; a
          // round robin has nothing to advance to, so no match is emitted.
          if (a === null || b === null) continue;
          matchIndex += 1;
          matches.push({
            key: `rr:g${group}:r${round}:m${matchIndex}`,
            round,
            group,
            a: { kind: 'team', teamId: swapSides ? b.id : a.id },
            b: { kind: 'team', teamId: swapSides ? a.id : b.id },
          });
        }
      });
    }
  });

  // An empty single-cycle field historically reports zero rounds.
  const totalRounds = teams.length === 0 && cycleCount === 1 ? 0 : cycleCount * roundsPerCycle;
  return { matches, groupAssignments, totalRounds };
}

function groupsFromAssignments(
  teams: readonly Team[],
  groupCount: number,
  assignments: ReadonlyMap<string, number>,
): Team[][] {
  if (assignments.size !== teams.length) {
    throw new Error('group assignments must contain every input team exactly once');
  }
  const groups: Team[][] = Array.from({ length: groupCount }, () => []);
  for (const team of teams) {
    const groupNo = assignments.get(team.id);
    if (!Number.isSafeInteger(groupNo) || groupNo === undefined || groupNo < 1 || groupNo > groupCount) {
      throw new Error('group assignment is outside the configured group count');
    }
    groups[groupNo - 1].push(team);
  }
  return groups;
}
