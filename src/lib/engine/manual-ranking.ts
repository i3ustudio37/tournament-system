import type { Standing } from './types';

export interface ManualRanking {
  groupNo: number;
  teamIds: readonly string[];
  basis: readonly (readonly string[])[];
}
export function rankingBasis(rows: readonly Pick<Standing, 'teamId' | 'rank'>[]): string[][] {
  const ranks = [...new Set(rows.map(row => row.rank))].sort((a, b) => a - b);
  return ranks.map(rank => rows.filter(row => row.rank === rank).map(row => row.teamId.toLowerCase()).sort());
}
export function applyManualRanking(rows: Standing[], manual: ManualRanking | undefined): Standing[] {
  if (!manual || manual.teamIds.length !== rows.length) return rows;
  const ids = manual.teamIds.map(id => id.toLowerCase());
  const byId = new Map(rows.map(row => [row.teamId.toLowerCase(), row]));
  if (new Set(ids).size !== rows.length || ids.some(id => !byId.has(id))) return rows;
  const basis = manual.basis.map(block => block.map(id => id.toLowerCase()).sort());
  if (JSON.stringify(basis) !== JSON.stringify(rankingBasis(rows))) return rows;
  return ids.map((id, i) => ({ ...byId.get(id)!, rank: i + 1, manual: true, decidedBy: null, tieResolution: null }));
}
