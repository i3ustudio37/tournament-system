/** Enable only after the engine, database, and all consumers are ready. */
export const ROUND_ROBIN_CYCLES_ENABLED: boolean = true;
export const MAX_ROUND_ROBIN_CYCLES = 4;

export function isRoundRobinCycleCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= 1 && value <= MAX_ROUND_ROBIN_CYCLES;
}

/** `round` is a 1-based match round and `roundsPerCycle` comes from `cycleRounds`. */
export function cycleOfRound(round: number, roundsPerCycle: number): number {
  return Math.floor((round - 1) / roundsPerCycle) + 1;
}

/**
 * The length of one cycle is shared by every group. Counts can fall after the
 * draw, but teams cannot be added or moved across groups, and replacements are
 * one-for-one. Withdrawals record forfeits without deleting fixtures, and
 * regeneration replaces the entire draw. The larger estimate tolerates a
 * shorter roster or missing fixtures independently.
 */
export function cycleRounds(cycleCount: number, groupSizes: readonly number[], maxRound = 0): number {
  let rounds = Math.max(1, Math.ceil(maxRound / cycleCount));
  for (const size of groupSizes) {
    if (size >= 2) rounds = Math.max(rounds, size % 2 === 0 ? size - 1 : size);
  }
  return rounds;
}
