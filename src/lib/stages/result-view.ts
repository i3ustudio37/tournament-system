import type { StageFormat } from '@/lib/engine';
import { describeMatchKey, matchNumberLabel } from './labels';
import { countOutstanding } from './results';
import type { MatchRecord } from './types';

export type ResultViewKind = 'standings' | 'placements' | 'mixed';

export function isEliminationFormat(format: StageFormat): boolean {
  return (
    format === 'single_elim' ||
    format === 'double_elim' ||
    format === 'group_double_elim'
  );
}

/**
 * Chooses page language from every visible stage, rather than letting the last
 * stage rename a mixed-format tournament. An empty page stays generic.
 */
export function classifyResultView(formats: readonly StageFormat[]): ResultViewKind {
  const hasPlacements = formats.some(isEliminationFormat);
  const hasStandings = formats.some((format) => !isEliminationFormat(format));

  if (hasPlacements && hasStandings) return 'mixed';
  if (hasPlacements) return 'placements';
  return 'standings';
}

export function resultViewLabel(kind: ResultViewKind): '積分榜' | '最終名次' | '比賽結果' {
  if (kind === 'placements') return '最終名次';
  if (kind === 'mixed') return '比賽結果';
  return '積分榜';
}

/** Pending placement fixtures, excluding byes and engine-voided matches. */
export function pendingPlacementMatchLabels(
  matches: readonly MatchRecord[],
  voided: ReadonlySet<string>,
  describeMatch: (key: string) => string = describeMatchKey,
): string[] {
  return matches
    .filter(
      (match) =>
        isPlacementMatchKey(match.matchKey) && countOutstanding([match], voided) > 0,
    )
    .map((match) => {
      const number = matchNumberLabel(match.matchNo);
      const label = describeMatch(match.matchKey);
      return number === null ? label : `${number} · ${label}`;
    });
}

function isPlacementMatchKey(matchKey: string): boolean {
  return (
    matchKey.startsWith('pl:') ||
    /^gde:g\d+:pl:p\d+-\d+(?::(?:s1|s2|f|t))?$/.test(matchKey)
  );
}
