/* eslint-disable */
// @ts-nocheck
// Source: 06b0430669b928002054eee06098f6059cfca6f2 apps/participant/src/model/group-label.ts
import type { PublicTournamentV1 } from '@contract/v1';

/** 同階段多小組才顯示組名；依積分表、比賽字母、組號取名。 */
export function stageGroupLabel(snapshot: PublicTournamentV1, stageId: string, groupNo: number | null): string | null {
  if (groupNo === null) return null;
  const matches = snapshot.matches.filter((match) => match.stageId === stageId);
  if (new Set(matches.flatMap((match) => match.groupNo === null ? [] : [match.groupNo])).size <= 1) return null;
  const label = snapshot.results.standings.find((table) => table.stageId === stageId && table.groupNo === groupNo)?.groupLabel
    || matches.filter((match) => match.groupNo === groupNo).map((match) => /^([A-Z]+) 組/.exec(match.label)?.[1]).find(Boolean);
  return label ? `${label} 組` : `第 ${groupNo} 組`;
}
