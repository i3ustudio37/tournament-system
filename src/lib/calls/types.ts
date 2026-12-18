/** Owner-only call records; not part of the public board contract before S8. */
export interface MatchCall {
  matchId: string;
  tournamentId: string;
  divisionId: string;
  courtNo: number;
  originalCourtNo: number | null;
  batchId: string;
  calledAt: string;
  calledBy: string;
}

export type CallConflictReason =
  | 'not_called'
  | 'not_pending'
  | 'teams_not_ready'
  | 'not_published'
  | 'already_called'
  | 'court_not_allocated'
  | 'court_busy'
  | 'team_busy'
  | 'court_unavailable';

export interface CallConflict {
  matchId: string;
  courtNo: number;
  kind?: 'call' | 'move';
  reasons: CallConflictReason[];
}

export type CallFailureCode =
  | 'not_found'
  | 'not_called'
  | 'invalid_payload'
  | 'invalid_transaction_state'
  | 'stale_revision'
  | 'court_not_allocated'
  | 'court_unavailable'
  | 'court_busy'
  | 'unknown';

export type CallMatchesResult =
  | { ok: true; revision: number }
  | { ok: false; code: 'conflicts'; conflicts: CallConflict[] }
  | { ok: false; code: CallFailureCode };

/** M33 set_court_disabled_v1 codes (S4 plan §3.3, §4). */
export type CourtDisableFailureCode =
  | 'no_change'
  | 'not_found'
  | 'invalid_payload'
  | 'invalid_transaction_state'
  | 'stale_revision'
  | 'court_not_found'
  | 'court_occupied'
  | 'unknown';

export type SetCourtDisabledResult =
  | { ok: true; revision: number }
  /** Only the owner reaches this; playing occupant first, then called. */
  | { ok: false; code: 'court_occupied'; matchId: string }
  | { ok: false; code: Exclude<CourtDisableFailureCode, 'court_occupied'> };
