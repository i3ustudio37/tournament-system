import type { PublicTournamentV1 } from '@contract/v1';

/** 包含追蹤隊伍的組別，也包含尚未排賽的隊伍。 */
export function divisionsWithFollowed(tournament: PublicTournamentV1, followed: ReadonlySet<string>): Set<string> {
  return new Set(tournament.teams.filter((team) => followed.has(team.id)).map((team) => team.divisionId));
}
