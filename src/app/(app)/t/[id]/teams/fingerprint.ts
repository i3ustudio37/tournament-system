import { TEAM_STAFF_FIELDS, type TeamStaff } from '@/lib/teams/staff';

/**
 * What the teams page's autosave bar compares to notice a saved change: every
 * field a director can edit on this page, staff and members included, so
 * editing only a coach's name still shows as saved.
 */
export function teamsFingerprint(teams: readonly (TeamStaff & {
  id: string; name: string; org: string | null; seed: number | null;
})[]): string {
  return JSON.stringify(teams.map((team) => [
    team.id, team.name, team.org, team.seed, ...TEAM_STAFF_FIELDS.map((field) => team[field]),
  ]));
}
