/** Pure, local filtering of the already published board snapshot. */
export function findPublicTeams<T extends { name: string; org: string | null }>(
  teams: readonly T[],
  rawSearch: string,
): T[] {
  const search = rawSearch.trim().toLocaleLowerCase('zh-Hant');
  if (search.length === 0) return [];
  return teams.filter((team) =>
    [team.name, team.org ?? ''].some((part) =>
      part.toLocaleLowerCase('zh-Hant').includes(search),
    ),
  );
}

export function fixturesForPublicTeam<T extends { teamAId: string | null; teamBId: string | null }>(
  fixtures: readonly T[],
  teamId: string,
): T[] {
  return fixtures.filter((fixture) => fixture.teamAId === teamId || fixture.teamBId === teamId);
}

/** Status keys of a fixture the team has still to play. */
const UNPLAYED = new Set(['live', 'sched', 'wait']);

/**
 * The fixture the "my team" card leads with: the one being played, else the
 * first one still to play. `fixtures` is already in time order.
 */
export function nextPublicTeamFixture<
  T extends { teamAId: string | null; teamBId: string | null; statusKey: string },
>(fixtures: readonly T[], teamId: string): T | null {
  const own = fixturesForPublicTeam(fixtures, teamId);

  return (
    own.find((fixture) => fixture.statusKey === 'live') ??
    own.find((fixture) => UNPLAYED.has(fixture.statusKey)) ??
    null
  );
}
