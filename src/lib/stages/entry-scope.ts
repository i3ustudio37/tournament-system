/**
 * Pure trust-boundary check for replacement `stage_entries` rows.
 *
 * The advancement action derives these rows, but the repository accepts a
 * normal JavaScript value and is therefore responsible for checking them
 * again. Keeping the check free of server imports lets the empty and
 * sibling-scope abuse cases run in Vitest.
 */

export interface StageEntryScope {
  tournamentId: string;
  divisionId: string;
  stageId: string;
}

export interface ScopedStageEntryRow {
  tournament_id: string;
  division_id: string;
  stage_id: string;
}

/** A replacement must contain at least one row, all for the exact target. */
export function stageEntryRowsHaveExactScope(
  target: StageEntryScope,
  rows: readonly ScopedStageEntryRow[],
): boolean {
  return (
    rows.length > 0 &&
    rows.every(
      (row) =>
        row.tournament_id === target.tournamentId &&
        row.division_id === target.divisionId &&
        row.stage_id === target.stageId,
    )
  );
}
