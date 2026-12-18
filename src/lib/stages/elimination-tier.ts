import type { RankedEntrant } from '@/lib/engine';

/** Group rounds have different depths; compare their local finishing bands. */
export function eliminationTierKey(
  entry: RankedEntrant,
  ranking: readonly RankedEntrant[],
  grouped: boolean,
): string {
  if (entry.placementRank !== null) return `p${entry.placementRank}`;
  if (!grouped) return `r${entry.eliminatedRound}`;
  const ahead = ranking.filter((other) => other.group === entry.group && (
    other.placementRank !== null ||
    (other.eliminatedRound ?? 0) > (entry.eliminatedRound ?? 0)
  )).length;
  return `g${ahead + 1}`;
}
