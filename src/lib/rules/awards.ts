/**
 * 頒獎名額規則（#14）：依組別參賽隊數決定取前幾名。
 *
 * 規則是分級表：「參賽達 minTeams 隊 → 取前 places 名」。隊數比第一級還少時不頒獎。
 */

export interface AwardTier {
  minTeams: number;
  places: number;
}

export type AwardRule = readonly AwardTier[];

/** Places awarded for `teamCount` teams; 0 when the rule is absent or the field is below the first tier. */
export function placesForTeamCount(rule: AwardRule | null, teamCount: number): number {
  if (rule === null) return 0;

  let places = 0;

  for (const tier of rule) {
    if (tier.minTeams <= teamCount) places = tier.places;
  }

  return places;
}

/** One line per tier: `3–5 隊取 1 名`, `15 隊以上取 4 名`. */
export function describeAwardRuleLines(rule: AwardRule | null): string[] {
  if (rule === null) return [];

  return rule.map((tier, index) => {
    const next = rule[index + 1];

    if (next === undefined) return `${tier.minTeams} 隊以上取 ${tier.places} 名`;

    const max = next.minTeams - 1;

    return max <= tier.minTeams
      ? `${tier.minTeams} 隊取 ${tier.places} 名`
      : `${tier.minTeams}–${max} 隊取 ${tier.places} 名`;
  });
}

/** The rule as table rows: `{ teams: '3–5 隊', places: '取 1 名' }`. */
export function describeAwardRuleRows(rule: AwardRule | null): { teams: string; places: string }[] {
  if (rule === null) return [];

  return rule.map((tier, index) => {
    const next = rule[index + 1];
    const max = next === undefined ? null : next.minTeams - 1;
    const teams =
      max === null ? `${tier.minTeams} 隊以上` : max <= tier.minTeams ? `${tier.minTeams} 隊` : `${tier.minTeams}–${max} 隊`;

    return { teams, places: `取 ${tier.places} 名` };
  });
}

/** All tiers on one line, separated by `；`. */
export function describeAwardRule(rule: AwardRule | null): string {
  return describeAwardRuleLines(rule).join('；');
}

/** `本組 8 隊，取前 2 名`, or `本組 2 隊，不頒獎`. */
export function describeDivisionAward(rule: AwardRule | null, teamCount: number): string {
  const places = placesForTeamCount(rule, teamCount);

  return places === 0 ? `本組 ${teamCount} 隊，不頒獎` : `本組 ${teamCount} 隊，取前 ${places} 名`;
}
