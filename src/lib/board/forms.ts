import { matchExpectationFields } from '@/app/(app)/t/[id]/scoring/expectation';
import type { ScoreState, StartState } from '@/app/(app)/t/[id]/scoring/actions';
import type { AdjustState } from '@/app/(app)/t/[id]/schedule/actions';
import { clockFromTimestamp } from '@/lib/stages/mapping';
import type { BoardMatch } from './model';
import type { CallsPayload } from './call-mode';
import type { CallMatchesResult } from '@/lib/calls/types';

export const emptyScoreState: ScoreState = { error: null, savedAt: null };
export const emptyAdjustState: AdjustState = { error: null, conflicts: [], savedAt: null, pendingPlacement: null };
export function matchForm(tournamentId: string, revision: number, match: BoardMatch): FormData {
  const form = new FormData();
  for (const [key, value] of matchExpectationFields({ ...match, tournamentId, expectedRevision: revision, matchId: match.id })) form.set(key, value);
  return form;
}
export function startForm(tournamentId: string, revision: number, match: BoardMatch): FormData {
  const form = matchForm(tournamentId, revision, match); form.set('intent', 'start'); return form;
}

const MAX_BATCH_START_MATCHES = 64;
const MAX_BATCH_START_BYTES = 128 * 1024;

export function startBatchForm(tournamentId: string, revision: number, matches: readonly BoardMatch[], warningKey?: string): FormData {
  const form = new FormData();
  form.set('tournamentId', tournamentId);
  if (warningKey !== undefined) form.set('warningKey', warningKey);
  // Next's RSC transport can lose later entries when it receives FormData[].
  // Keep the same per-match fields inside a single multipart part.
  form.set('matches', JSON.stringify(matches.map((match) => Object.fromEntries(startForm(tournamentId, revision, match)))));
  return form;
}

export function parseStartBatchForms(form: FormData): FormData[] | 'over_limit' | null {
  const raw = form.get('matches');
  if (typeof raw !== 'string') return null;
  if (raw.length > MAX_BATCH_START_BYTES || new TextEncoder().encode(raw).length > MAX_BATCH_START_BYTES) return 'over_limit';

  let matches: unknown;
  try { matches = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(matches) || matches.length === 0) return null;
  if (matches.length > MAX_BATCH_START_MATCHES) return 'over_limit';

  const forms: FormData[] = [];
  for (const match of matches) {
    if (match === null || typeof match !== 'object' || Array.isArray(match)) return null;
    const fields = new FormData();
    for (const [key, value] of Object.entries(match)) {
      if (typeof value !== 'string') return null;
      fields.set(key, value);
    }
    forms.push(fields);
  }
  return forms;
}

export function scoreForm(tournamentId: string, revision: number, match: BoardMatch, a: number, b: number): FormData {
  const form = matchForm(tournamentId, revision, match);
  form.set('scoreA', String(a)); form.set('scoreB', String(b)); form.set('finish', '1'); return form;
}
/** U2: the same correction, resent after the operator confirmed revision `rankingConfirmed`. */
export function rankConfirmedScoreForm(tournamentId: string, revision: number, match: BoardMatch, a: number, b: number, rankingConfirmed: number): FormData {
  const form = scoreForm(tournamentId, revision, match, a, b); form.set('rankingConfirmed', String(rankingConfirmed)); return form;
}
export function forfeitForm(tournamentId: string, revision: number, match: BoardMatch, side: 'a' | 'b'): FormData {
  const form = matchForm(tournamentId, revision, match); form.set('forfeitSide', side); return form;
}
export function callTargetForm(tournamentId: string, matchId: string): FormData {
  const form = new FormData(); form.set('tournamentId', tournamentId); form.set('matchId', matchId);
  return form;
}
export function adjustForm(tournamentId: string, match: BoardMatch, courtNo: number, confirm = false): FormData {
  const form = callTargetForm(tournamentId, match.id);
  form.set('courtNo', String(courtNo));
  form.set('expectedCourtNo', match.court === null ? '' : String(match.court));
  form.set('expectedScheduledAt', match.scheduledAt ?? '');
  form.set('startTime', match.scheduledAt === null ? '' : clockFromTimestamp(match.scheduledAt));
  if (confirm) form.set('confirm', '1'); return form;
}
export function wasSaved(state: ScoreState | StartState | AdjustState): boolean { return state.savedAt !== null; }
/** Pass the warning state itself: pendingPlacement is the server's candidate. */
export function adjustRequest(tournamentId: string, match: BoardMatch, courtNo: number, warning?: AdjustState): { previous: AdjustState; form: FormData } {
  return { previous: warning ?? emptyAdjustState, form: adjustForm(tournamentId, match, courtNo, warning !== undefined) };
}
export function validMatchId(raw: unknown): raw is string { return typeof raw === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw); }

/** The action carries only placement; the revision is read on the server. */
export function applyCallsForm(tournamentId: string, payload: CallsPayload): FormData {
  const form = new FormData();
  form.set('tournamentId', tournamentId);
  form.set('calls', JSON.stringify(payload.calls));
  form.set('moves', JSON.stringify(payload.moves));
  return form;
}
export function parseApplyCalls(form: FormData): CallsPayload | null {
  try {
    const read = (key: string) => {
      const raw = form.get(key);
      if (typeof raw !== 'string') throw new Error('array required');
      return JSON.parse(raw) as unknown;
    };
    const calls = read('calls'), moves = read('moves');
    if (!Array.isArray(calls) || !Array.isArray(moves)) return null;
    const entries = [...calls, ...moves];
    if (entries.length < 1 || entries.length > 64 || new TextEncoder().encode(JSON.stringify({ calls, moves })).length > 16384) return null;
    for (const e of entries) {
      if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).length !== 2 || !validMatchId(e.match_id) || !Number.isInteger(e.court_no) || e.court_no < 1 || e.court_no > 2147483647) return null;
    }
    if (new Set(entries.map((e) => e.match_id.toLowerCase())).size !== entries.length || new Set(entries.map((e) => e.court_no)).size !== entries.length) return null;
    return { calls, moves };
  } catch { return null; }
}
/** Repository already validates the RPC wire response. Preserve kind for row routing. */
export function parseApplyCallsResult(result: CallMatchesResult) {
  if (result.ok) return { status: 'saved' as const, revision: result.revision };
  if (result.code === 'conflicts') return { status: 'conflicts' as const, conflicts: result.conflicts };
  if (result.code === 'stale_revision') return { status: 'stale' as const, message: '資料已更新' };
  return { status: 'error' as const, message: '叫場未完成，請重新整理確認。' };
}

/** A called match moves alone; no new call or swap is sent from the panel. */
export function moveCalledForm(tournamentId: string, matchId: string, courtNo: number): FormData {
  return applyCallsForm(tournamentId, { calls: [], moves: [{ match_id: matchId, court_no: courtNo }] });
}
