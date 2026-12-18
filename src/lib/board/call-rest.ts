import type { LiveBufferWarning } from './live-buffer';
import type { BoardData } from './model';

export interface ConfirmedCallRest {
  ok: true;
  revision: number;
  restConfirmed: true;
  batches: { matchId: string; batchId: string }[];
}

export interface CallRestRecord {
  tournamentId: string;
  matchId: string;
  revision: number;
  batchId: string;
  courtNo: number;
  teamAId: string | null;
  teamBId: string | null;
  warnings: readonly LiveBufferWarning[];
}

export function confirmedCallRecords(
  data: BoardData,
  targets: readonly { match_id: string; court_no: number }[],
  warnings: readonly LiveBufferWarning[] | undefined,
  result: { ok: true; revision: number } | ConfirmedCallRest,
): CallRestRecord[] {
  if (!warnings?.length || !('restConfirmed' in result) || result.restConfirmed !== true) return [];
  return targets.flatMap(({ match_id: matchId, court_no: courtNo }) => {
    const batchId = result.batches.find((batch) => batch.matchId === matchId)?.batchId;
    const match = data.matches.find(({ id }) => id === matchId);
    const matchWarnings = warnings.filter(({ targetId }) => targetId === matchId);
    if (!batchId || !match || !matchWarnings.length) return [];
    return [{ tournamentId: data.tournamentId, matchId, revision: result.revision,
      batchId, courtNo, teamAId: match.teamAId, teamBId: match.teamBId, warnings: matchWarnings }];
  });
}

export function pruneCallRest(records: CallRestRecord[], data: BoardData): CallRestRecord[] {
  const remaining = records.filter((record) => {
    if (record.tournamentId !== data.tournamentId) return false;
    // The successful action can return before the server snapshot catches up.
    if (data.revision < record.revision) return true;
    const match = data.matches.find(({ id }) => id === record.matchId);
    const call = data.courtMove?.calls.find(({ matchId }) => matchId === record.matchId);
    return match?.boardStatus === 'wt' && match.teamAId === record.teamAId && match.teamBId === record.teamBId
      && call?.batchId === record.batchId && call.courtNo === record.courtNo;
  });
  return remaining.length === records.length ? records : remaining;
}

export function canReuseCallRest(records: readonly CallRestRecord[], warnings: readonly LiveBufferWarning[]): boolean {
  return warnings.length > 0 && warnings.every((warning) => records.some((record) =>
    record.matchId === warning.targetId && record.batchId === warning.batchId && record.courtNo === warning.courtNo
    && record.warnings.some((confirmed) => confirmed.kind === warning.kind && confirmed.teamId === warning.teamId
      && confirmed.previousMatchId === warning.previousMatchId && confirmed.previousFinishedAt === warning.previousFinishedAt
      && confirmed.earliestStartAt === warning.earliestStartAt && confirmed.message === warning.message)));
}
