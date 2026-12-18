import { moveItem } from '@/lib/rules/editor-draft';

const STROKE_ORDER = new Intl.Collator('zh-Hant-TW-u-co-stroke', { numeric: true });

type RosterTeam = { id: string; teamNo: number };
type NamedRosterTeam = RosterTeam & { name: string; org: string | null };

export function sortTeamsByOrg<T extends NamedRosterTeam>(teams: readonly T[]): T[] {
  return [...teams].sort((a, b) => {
    const orgA = a.org?.trim() ?? '';
    const orgB = b.org?.trim() ?? '';
    return Number(!orgA) - Number(!orgB)
      || STROKE_ORDER.compare(orgA, orgB)
      || STROKE_ORDER.compare(a.name, b.name)
      || a.teamNo - b.teamNo;
  });
}

export function moveTeam<T>(order: readonly T[], from: number, to: number): T[] {
  return moveItem(order, from, to);
}

export function needsRenumber(teams: readonly RosterTeam[], order: readonly RosterTeam[]): boolean {
  const numbersById = new Map(teams.map((team) => [team.id, team.teamNo]));
  return teams.length !== order.length
    || order.some((team, index) => numbersById.get(team.id) !== index + 1);
}
