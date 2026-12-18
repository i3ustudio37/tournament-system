import { BYE_TEAM_ID, type MatchResult, type Team } from '../types';

/**
 * Test oracle for at most 12 teams. Exhaustively removes every possible round
 * from the remaining graph until a schedule is found. The masks encode
 * unordered opponents by roster index and have no dependency on ranking, the
 * production search, or its node budget.
 */
export function makeSwissOracle() {
  const known = new Map<string, boolean>();

  return (teams: readonly Team[], history: readonly MatchResult[], rounds: number) => {
    const size = teams.length;
    if (size > 12) throw new Error('Swiss oracle is only for small fields');
    const field = new Map(teams.map(({ id }, index) => [id, index]));
    const all = (1 << size) - 1;
    const opponents = teams.map((_, index) => all ^ (1 << index));
    const byes = teams.map(() => 0);
    for (const { teamAId, teamBId } of history) {
      const a = field.get(teamAId);
      const b = field.get(teamBId);
      if (a !== undefined && b !== undefined) {
        opponents[a] &= ~(1 << b);
        opponents[b] &= ~(1 << a);
      } else if (teamBId === BYE_TEAM_ID && a !== undefined) {
        byes[a] += 1;
      } else if (teamAId === BYE_TEAM_ID && b !== undefined) {
        byes[b] += 1;
      }
    }

    function schedule(left: number): boolean {
      if (left === 0) return true;
      const odd = size % 2 !== 0;
      const key = `${left};${opponents.join(',')};${odd ? byes.join(',') : ''}`;
      const cached = known.get(key);
      if (cached !== undefined) return cached;

      const min = Math.min(...byes);
      const eligible = odd ? byes.flatMap((count, index) => count === min ? [index] : []) : [];
      const canFit = opponents.every((mask, index) => {
        let count = 0;
        for (let bits = mask; bits; bits &= bits - 1) count += 1;
        if (!odd) return count >= left;
        // If only the current minimum group can get byes in this horizon,
        // everyone plays all but their one possible bye.
        return left > eligible.length || count >= left - Number(eligible.includes(index));
      });

      function match(unseated: number): boolean {
        if (unseated === 0) return schedule(left - 1);
        const headBit = unseated & -unseated;
        const head = 31 - Math.clz32(headBit);
        const others = unseated ^ headBit;
        for (let choices = opponents[head] & others; choices; choices &= choices - 1) {
          const bit = choices & -choices;
          const other = 31 - Math.clz32(bit);
          opponents[head] ^= bit;
          opponents[other] ^= headBit;
          const found = match(others ^ bit);
          opponents[head] ^= bit;
          opponents[other] ^= headBit;
          if (found) return true;
        }
        return false;
      }

      const found = canFit && (odd ? eligible.some((bye) => {
        byes[bye] += 1;
        const works = match(all ^ (1 << bye));
        byes[bye] -= 1;
        return works;
      }) : match(all));
      known.set(key, found);
      return found;
    }

    return schedule(rounds);
  };
}
