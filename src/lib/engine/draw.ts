import type { GroupMethod, SameUnitRule, StageConfig, Team } from './types';

export const DRAW_SNAPSHOT_VERSION = 1 as const;

export type DrawRng = () => number;

export interface GroupDrawOptions {
  method: GroupMethod;
  sameUnit: SameUnitRule;
  groupCount: number;
}

export interface GroupDrawSnapshot {
  version: typeof DRAW_SNAPSHOT_VERSION;
  kind: 'groups';
  adjusted?: true;
  method: GroupMethod;
  sameUnit: SameUnitRule;
  groupCount: number;
  inputTeamIds: string[];
  groups: string[][];
}

export interface BracketDrawSnapshot {
  version: typeof DRAW_SNAPSHOT_VERSION;
  kind: 'bracket';
  adjusted?: true;
  inputTeamIds: string[];
  order: string[];
}

export interface SwissDrawSnapshot {
  version: typeof DRAW_SNAPSHOT_VERSION;
  kind: 'swiss';
  adjusted?: true;
  inputTeamIds: string[];
  order: string[];
}

/** Group assignment plus an independently drawn bracket order for every group. */
export interface GroupDoubleElimDrawSnapshot {
  version: typeof DRAW_SNAPSHOT_VERSION;
  kind: 'group_double_elim';
  adjusted?: true;
  method: GroupMethod;
  sameUnit: SameUnitRule;
  groupCount: number;
  inputTeamIds: string[];
  groups: string[][];
  /** Index n contains the bracket seed order for groups[n]. */
  bracketOrders: string[][];
}

export type DrawSnapshot =
  | GroupDrawSnapshot
  | BracketDrawSnapshot
  | GroupDoubleElimDrawSnapshot
  | SwissDrawSnapshot;

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalTeams(teams: readonly Team[]): Team[] {
  const ids = new Set<string>();
  for (const team of teams) {
    if (ids.has(team.id)) throw new Error(`duplicate team id in draw input: ${team.id}`);
    ids.add(team.id);
  }
  return [...teams].sort((left, right) => compareIds(left.id, right.id));
}

function randomIndex(rng: DrawRng, upperExclusive: number): number {
  const value = rng();
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError('draw rng must return a finite number in [0, 1)');
  }
  return Math.floor(value * upperExclusive);
}

function shuffled<T>(values: readonly T[], rng: DrawRng): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = randomIndex(rng, index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function snakeGroupAt(index: number, groupCount: number): number {
  const row = Math.floor(index / groupCount);
  const position = index % groupCount;
  return row % 2 === 0 ? position : groupCount - 1 - position;
}

function groupOrder(teams: Team[], options: GroupDrawOptions, rng: DrawRng): Team[] {
  if (options.method === 'random') return shuffled(teams, rng);

  const seeded = teams
    .filter((team) => team.seed !== null && team.seed !== undefined)
    .sort((left, right) => {
      const leftSeed = left.seed as number;
      const rightSeed = right.seed as number;
      return leftSeed - rightSeed || compareIds(left.id, right.id);
    });
  const unseeded = shuffled(
    teams.filter((team) => team.seed === null || team.seed === undefined),
    rng,
  );
  return [...seeded, ...unseeded];
}

/** Returns the normalized organization name, or null for an unassigned unit. */
export function normalizedUnit(team: Team): string | null {
  const org = typeof team.org === 'string' ? team.org.normalize('NFKC').trim() : '';
  return org.length === 0 ? null : org;
}

function unitKey(team: Team): string {
  const org = normalizedUnit(team);
  return org === null ? JSON.stringify(['team', team.id]) : JSON.stringify(['org', org]);
}

function separateUnits(
  ordered: Team[],
  options: GroupDrawOptions,
  rng: DrawRng,
): Team[][] {
  const groups: Team[][] = Array.from({ length: options.groupCount }, () => []);
  const groupLoads = Array<number>(options.groupCount).fill(0);
  const buckets = new Map<string, Team[]>();
  const positionOf = new Map<string, number>();

  ordered.forEach((team, index) => {
    const key = unitKey(team);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(team);
    else buckets.set(key, [team]);
    positionOf.set(team.id, index);
  });

  const randomGroupPreference = shuffled(
    Array.from({ length: options.groupCount }, (_unused, index) => index),
    rng,
  );

  for (const members of buckets.values()) {
    const eachGroup = Math.floor(members.length / options.groupCount);
    const extras = members.length % options.groupCount;
    for (let group = 0; group < options.groupCount; group += 1) {
      groupLoads[group] += eachGroup;
    }

    const selectedExtras = new Set<number>();
    for (let extra = 0; extra < extras; extra += 1) {
      const minimumLoad = Math.min(...groupLoads);
      const candidates = groupLoads
        .map((load, group) => ({ load, group }))
        .filter(({ load, group }) => load === minimumLoad && !selectedExtras.has(group))
        .map(({ group }) => group);

      if (options.method === 'random') {
        const selected = randomGroupPreference.find((group) => candidates.includes(group));
        if (selected === undefined) throw new Error('unable to balance group draw');
        selectedExtras.add(selected);
        groupLoads[selected] += 1;
        continue;
      }

      const preferenceCounts = new Map<number, number>();
      for (const member of members) {
        const preferred = snakeGroupAt(positionOf.get(member.id) ?? 0, options.groupCount);
        preferenceCounts.set(preferred, (preferenceCounts.get(preferred) ?? 0) + 1);
      }
      const selected = [...candidates].sort((left, right) => {
        const preference = (preferenceCounts.get(right) ?? 0) - (preferenceCounts.get(left) ?? 0);
        return preference || left - right;
      })[0];
      if (selected === undefined) throw new Error('unable to balance group draw');
      selectedExtras.add(selected);
      groupLoads[selected] += 1;
    }

    const remaining = Array.from({ length: options.groupCount }, (_unused, group) =>
      eachGroup + (selectedExtras.has(group) ? 1 : 0),
    );
    const groupPreference =
      options.method === 'random'
        ? randomGroupPreference
        : Array.from({ length: options.groupCount }, (_unused, group) => group);

    for (const team of members) {
      const available = groupPreference.filter((group) => remaining[group] > 0);
      if (available.length === 0) throw new Error('group draw quotas do not cover all teams');

      let selected: number | undefined;
      if (options.method === 'seed') {
        const preferred = snakeGroupAt(positionOf.get(team.id) ?? 0, options.groupCount);
        selected = available.includes(preferred)
          ? preferred
          : [...available].sort(
              (left, right) => Math.abs(left - preferred) - Math.abs(right - preferred) || left - right,
            )[0];
      } else {
        selected = available[0];
      }

      if (selected === undefined) throw new Error('unable to assign team to a group');
      groups[selected].push(team);
      remaining[selected] -= 1;
    }
  }

  return groups;
}

/** Draws and snapshots round-robin groups. All random choices come from `rng`. */
export function drawGroups(
  teams: readonly Team[],
  options: GroupDrawOptions,
  rng: DrawRng,
): GroupDrawSnapshot {
  if (!Number.isSafeInteger(options.groupCount) || options.groupCount < 1) {
    throw new RangeError('groupCount must be a positive integer');
  }
  if (options.method !== 'random' && options.method !== 'seed') {
    throw new TypeError('unknown group draw method');
  }
  if (options.sameUnit !== 'separate' && options.sameUnit !== 'allow') {
    throw new TypeError('unknown same-unit rule');
  }

  const input = canonicalTeams(teams);
  const ordered = groupOrder(input, options, rng);
  const groups =
    options.sameUnit === 'separate'
      ? separateUnits(ordered, options, rng)
      : options.method === 'seed'
        ? Array.from({ length: options.groupCount }, (_unused, index) =>
            ordered.filter((_team, teamIndex) => snakeGroupAt(teamIndex, options.groupCount) === index),
          )
        : Array.from({ length: options.groupCount }, (_unused, index) =>
            ordered.filter((_team, teamIndex) => teamIndex % options.groupCount === index),
          );

  return {
    version: DRAW_SNAPSHOT_VERSION,
    kind: 'groups',
    method: options.method,
    sameUnit: options.sameUnit,
    groupCount: options.groupCount,
    inputTeamIds: input.map((team) => team.id),
    groups: groups.map((group) => group.map((team) => team.id)),
  };
}

/** Draws groups, then a separate bracket order and bye placement in each group. */
export function drawGroupDoubleElimination(
  teams: readonly Team[],
  options: GroupDrawOptions,
  rng: DrawRng,
): GroupDoubleElimDrawSnapshot {
  const groups = drawGroups(teams, options, rng);
  const teamById = new Map(teams.map((team) => [team.id, team]));
  const bracketOrders = groups.groups.map((group) =>
    drawBracketOrder(group.map((id) => teamById.get(id) as Team), rng).order,
  );
  return {
    version: DRAW_SNAPSHOT_VERSION,
    kind: 'group_double_elim',
    method: groups.method,
    sameUnit: groups.sameUnit,
    groupCount: groups.groupCount,
    inputTeamIds: groups.inputTeamIds,
    groups: groups.groups.map((group) => [...group]),
    bracketOrders,
  };
}

/** Seeded teams retain standard seed positions; unseeded teams are randomized after them. */
export function drawBracketOrder(teams: readonly Team[], rng: DrawRng): BracketDrawSnapshot {
  const input = canonicalTeams(teams);
  const seeded = input
    .filter((team) => team.seed !== null && team.seed !== undefined)
    .sort((left, right) => {
      const leftSeed = left.seed as number;
      const rightSeed = right.seed as number;
      return leftSeed - rightSeed || compareIds(left.id, right.id);
    });
  const unseeded = shuffled(
    input.filter((team) => team.seed === null || team.seed === undefined),
    rng,
  );

  return {
    version: DRAW_SNAPSHOT_VERSION,
    kind: 'bracket',
    inputTeamIds: input.map((team) => team.id),
    order: [...seeded, ...unseeded].map((team) => team.id),
  };
}

export function drawSwissOrder(teams: readonly Team[], rng: DrawRng): SwissDrawSnapshot {
  return { ...drawBracketOrder(teams, rng), kind: 'swiss' };
}

function teamMap(teams: readonly Team[]): Map<string, Team> {
  const map = new Map<string, Team>();
  for (const team of teams) {
    if (map.has(team.id)) throw new Error(`duplicate team id in draw input: ${team.id}`);
    map.set(team.id, team);
  }
  return map;
}

function assertExactTeamSet(ids: readonly string[], teams: readonly Team[]): void {
  if (!ids.every((id) => typeof id === 'string')) {
    throw new Error('draw snapshot team ids must be strings');
  }
  const expected = canonicalTeams(teams).map((team) => team.id);
  const actual = [...ids].sort(compareIds);
  if (
    ids.length !== expected.length ||
    actual.some((id, index) => id !== expected[index]) ||
    new Set(ids).size !== ids.length
  ) {
    throw new Error('draw snapshot does not contain every input team exactly once');
  }
}

function hasValidAdjusted(snapshot: object): boolean {
  const record = snapshot as Record<string, unknown>;
  return !Object.prototype.hasOwnProperty.call(record, 'adjusted') || record.adjusted === true;
}

/** Rebuilds groups exactly as listed in a stored snapshot. */
export function applyGroupSnapshot(
  snapshot: GroupDrawSnapshot,
  teams: readonly Team[],
): Team[][] {
  if (
    snapshot.version !== DRAW_SNAPSHOT_VERSION ||
    snapshot.kind !== 'groups' ||
    !hasValidAdjusted(snapshot) ||
    !Number.isSafeInteger(snapshot.groupCount) ||
    snapshot.groupCount < 1 ||
    !Array.isArray(snapshot.groups) ||
    snapshot.groups.length !== snapshot.groupCount
  ) {
    throw new Error('invalid group draw snapshot');
  }
  if (!snapshot.groups.every((group) => Array.isArray(group))) {
    throw new Error('group draw snapshot groups must be arrays');
  }
  const ids = snapshot.groups.flat();
  assertExactTeamSet(ids, teams);
  const byId = teamMap(teams);
  return snapshot.groups.map((group) => group.map((id) => byId.get(id) as Team));
}

/** Rebuilds group membership and its per-group bracket order exactly as drawn. */
export function applyGroupDoubleEliminationSnapshot(
  snapshot: GroupDoubleElimDrawSnapshot,
  teams: readonly Team[],
): { group: number; teams: Team[]; bracketOrder: Team[] }[] {
  if (
    snapshot.version !== DRAW_SNAPSHOT_VERSION ||
    snapshot.kind !== 'group_double_elim' ||
    !hasValidAdjusted(snapshot) ||
    !Number.isSafeInteger(snapshot.groupCount) ||
    snapshot.groupCount < 2 ||
    !Array.isArray(snapshot.groups) ||
    snapshot.groups.length !== snapshot.groupCount ||
    !Array.isArray(snapshot.bracketOrders) ||
    snapshot.bracketOrders.length !== snapshot.groupCount
  ) {
    throw new Error('invalid group double-elimination draw snapshot');
  }

  const groupIds = snapshot.groups.flat();
  assertExactTeamSet(groupIds, teams);
  const byId = teamMap(teams);
  return snapshot.groups.map((ids, index) => {
    const groupTeams = ids.map((id) => byId.get(id) as Team);
    const bracketOrder = snapshot.bracketOrders[index];
    if (!Array.isArray(bracketOrder)) throw new Error('invalid group bracket order');
    assertExactTeamSet(bracketOrder, groupTeams);
    const groupById = new Map(groupTeams.map((team) => [team.id, team]));
    return {
      group: index + 1,
      teams: groupTeams,
      bracketOrder: bracketOrder.map((id) => groupById.get(id) as Team),
    };
  });
}

/** Rebuilds the ordered seed list exactly as listed in a stored snapshot. */
export function applyBracketSnapshot(
  snapshot: BracketDrawSnapshot,
  teams: readonly Team[],
): Team[] {
  if (
    snapshot.version !== DRAW_SNAPSHOT_VERSION ||
    snapshot.kind !== 'bracket' ||
    !hasValidAdjusted(snapshot) ||
    !Array.isArray(snapshot.order)
  ) {
    throw new Error('invalid bracket draw snapshot');
  }
  assertExactTeamSet(snapshot.order, teams);
  const byId = teamMap(teams);
  return snapshot.order.map((id) => byId.get(id) as Team);
}

/** Checks whether a stored draw belongs to these entrants and draw settings. */
export function snapshotMatchesInput(
  snapshot: DrawSnapshot,
  teams: readonly Team[],
  config: Pick<StageConfig, 'groupMethod' | 'sameUnit' | 'groupCount'>,
): boolean {
  if (snapshot === null || typeof snapshot !== 'object') return false;
  if (!hasValidAdjusted(snapshot)) return false;
  const inputIds = canonicalTeams(teams).map((team) => team.id);
  const inputTeamIds = (snapshot as unknown as { inputTeamIds?: unknown }).inputTeamIds;
  if (
    snapshot.version !== DRAW_SNAPSHOT_VERSION ||
    !Array.isArray(inputTeamIds) ||
    !inputTeamIds.every((id: unknown) => typeof id === 'string') ||
    inputTeamIds.length !== inputIds.length ||
    inputTeamIds.some((id: string, index: number) => id !== inputIds[index])
  ) {
    return false;
  }
  if (snapshot.kind === 'bracket') {
    try {
      applyBracketSnapshot(snapshot as BracketDrawSnapshot, teams);
      return true;
    } catch {
      return false;
    }
  }
  if (snapshot.kind === 'swiss') {
    if (!Array.isArray(snapshot.order)) return false;
    try {
      assertExactTeamSet(snapshot.order, teams);
      return true;
    } catch {
      return false;
    }
  }
  if (snapshot.kind === 'group_double_elim') {
    if (
      (snapshot.method !== 'random' && snapshot.method !== 'seed') ||
      (snapshot.sameUnit !== 'separate' && snapshot.sameUnit !== 'allow') ||
      snapshot.method !== (config.groupMethod ?? 'random') ||
      snapshot.sameUnit !== (config.sameUnit ?? 'separate') ||
      snapshot.groupCount !== (config.groupCount ?? 1)
    ) {
      return false;
    }
    try {
      applyGroupDoubleEliminationSnapshot(snapshot, teams);
      return true;
    } catch {
      return false;
    }
  }
  if (
    snapshot.kind !== 'groups' ||
    (snapshot.method !== 'random' && snapshot.method !== 'seed') ||
    (snapshot.sameUnit !== 'separate' && snapshot.sameUnit !== 'allow') ||
    !Number.isSafeInteger(snapshot.groupCount) ||
    snapshot.groupCount < 1 ||
    !Array.isArray(snapshot.groups) ||
    snapshot.groups.length !== snapshot.groupCount ||
    !snapshot.groups.every((group) => Array.isArray(group))
  ) {
    return false;
  }

  if (
    snapshot.method === (config.groupMethod ?? 'random') &&
    snapshot.sameUnit === (config.sameUnit ?? 'separate') &&
    snapshot.groupCount === (config.groupCount ?? 1)
  ) {
    try {
      applyGroupSnapshot(snapshot, teams);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
