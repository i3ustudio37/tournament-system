/** Keep recorded ranks and statistics when displaying withdrawn teams last. */
export function orderWithdrawnLast<T extends { teamId: string }>(
  standings: T[],
  withdrawnTeamIds?: ReadonlySet<string>,
): T[] {
  if (!withdrawnTeamIds?.size) return standings;

  return [
    ...standings.filter(({ teamId }) => !withdrawnTeamIds.has(teamId)),
    ...standings.filter(({ teamId }) => withdrawnTeamIds.has(teamId)),
  ];
}
