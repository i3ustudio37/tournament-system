import 'server-only';

import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';

import { divisionBracketPath, divisionStagesPath, divisionStandingsPath } from '@/lib/divisions/routing';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import { createClient } from '@/lib/supabase/server';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

import type { DrawSnapshot } from '@/lib/engine';

import type { GeneratedStage } from './generate';
import type { ScheduleEditMatch } from './locked-placement';
import { parseActiveCourtOverlap, readAdjustMatchWriteResponse } from './match-write-response';
import { buildDivisionSchedulePayload, listScoredMatches, readDivisionSchedulesResponse } from './repository';
import type { ActiveCourtOverlap, ScheduleConfirmation, ScheduleConflictDetail } from './schedule';

export const SCHEDULE_NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
export const SCHEDULE_SAVE_ERROR = '儲存失敗，請稍後再試一次。';
export const SCHEDULE_DRIFT_ERROR = '賽程資源剛被其他分頁更新，請重新整理後再產生。';

export function requireWarningConfirmation(
  tournamentId: string,
  revision: number,
  operation: unknown,
  warnings: ScheduleConflictDetail[],
  submittedKey: unknown,
): ScheduleConfirmation | null {
  if (warnings.length === 0) return null;
  const warningKey = createHash('sha256').update(JSON.stringify([
    tournamentId, revision, operation, warnings.map((warning) => JSON.stringify(warning)).sort(),
  ])).digest('hex');
  return submittedKey === warningKey ? null : { status: 'needs_confirmation', revision, warningKey, warnings };
}

export async function authoriseScheduleAction(form: unknown) {
  const user = await requireUser();
  if (!(form instanceof FormData)) return { ok: false, error: SCHEDULE_NOT_FOUND_ERROR } as const;
  const id = parseTournamentId(form.get('tournamentId'))?.toLowerCase();
  if (id === undefined) return { ok: false, error: SCHEDULE_NOT_FOUND_ERROR } as const;
  try {
    const detail = await getTournamentDetail(id, user.id);
    if (detail === null) return { ok: false, error: SCHEDULE_NOT_FOUND_ERROR } as const;
    return { ok: true, detail, ownerId: user.id, form } as const;
  } catch {
    return { ok: false, error: SCHEDULE_SAVE_ERROR } as const;
  }
}

export function revalidateEditedSchedule(id: string, divisions: readonly { id: string }[]): void {
  for (const division of divisions) {
    revalidatePath(divisionStagesPath(id, division.id));
    revalidatePath(divisionBracketPath(id, division.id));
    revalidatePath(divisionStandingsPath(id, division.id));
  }
  for (const path of ['/stages', '', '/schedule', '/bracket', '/standings', '/summary']) {
    revalidatePath(`/t/${id}${path}`);
    if (path === '') revalidatePath('/');
  }
}

export async function listScheduleEditMatches(tournamentId: string): Promise<ScheduleEditMatch[]> {
  const client = await createClient();
  // The generated database types predate S12a. No widening of the app client.
  const [matches, locks] = await Promise.all([
    listScoredMatches(tournamentId),
    readAllRows(async (from, to) => {
      const { data, error } = await client.from('matches').select('id, schedule_locked')
        .eq('tournament_id', tournamentId).order('id').range(from, to)
        .overrideTypes<Array<{ id: string; schedule_locked: boolean }>, { merge: false }>();
      if (error) throw new Error('無法載入賽程。');
      return data ?? [];
    }),
  ]);
  const byId = new Map(locks.map((match) => [match.id, match.schedule_locked]));
  if (matches.length !== byId.size) throw new Error('無法載入賽程。');
  return matches.map((match) => {
    const scheduleLocked = byId.get(match.id);
    if (typeof scheduleLocked !== 'boolean') throw new Error('無法載入賽程。');
    return { ...match, scheduleLocked };
  });
}

type CommonArgs = { p_tournament_id: string; p_expected_revision: number };
type ScheduleRpcArgs = {
  adjust_match_v1: CommonArgs & {
    p_division_id: string; p_match_id: string; p_court_no: number; p_scheduled_at: string; p_exact_time: boolean;
  };
  swap_matches_v1: CommonArgs & { p_match_a: string; p_match_b: string };
  set_match_locks_v1: CommonArgs & { p_match_ids: string[]; p_locked: boolean };
  renumber_matches_by_time_v1: CommonArgs;
  persist_division_schedules_v2: CommonArgs & { p_payload: NonNullable<ReturnType<typeof buildDivisionSchedulePayload>> };
  adjust_stage_and_schedule_v1: CommonArgs & {
    p_stage_id: string;
    p_expected_draw_version: number;
    p_reason: string;
    p_snapshot: DrawSnapshot;
    p_acknowledged_locked_match_ids: string[];
    p_payload: NonNullable<ReturnType<typeof buildDivisionSchedulePayload>>;
  };
};
type RpcResult = { data: unknown; error: { code: string } | null };

export async function callScheduleRpc<K extends keyof ScheduleRpcArgs>(
  name: K,
  args: ScheduleRpcArgs[K],
): Promise<RpcResult> {
  const client = await createClient();
  const rpc = client as unknown as {
    rpc(name: K, args: ScheduleRpcArgs[K]): PromiseLike<RpcResult>;
  };
  return rpc.rpc(name, args);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function isScheduleRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

type MatchOverlap = {
  kind: 'court_overlap' | 'team_overlap';
  matchId: string;
  otherMatchId: string;
  teamId?: string;
};

type ScheduleRowRef = { stageId: string; matchKey: string; matchId?: string };

type PersistOverlap = { target: ScheduleRowRef; other: ScheduleRowRef };

type EditWriteResult =
  | { ok: true; revision: number; changedCount?: number }
  | { ok: false; code: string; overlap?: MatchOverlap; activeOverlap?: ActiveCourtOverlap };

function parseLockOverlap(data: Record<string, unknown>): MatchOverlap | null {
  const { code } = data;
  if (code !== 'court_overlap' && code !== 'team_overlap') return null;
  const keys = ['ok', 'code', 'match_id', 'other_match_id'];
  if (code === 'team_overlap') keys.push('team_id');
  if (!exactKeys(data, keys)) return null;
  const matchId = parseTournamentId(data.match_id);
  const otherMatchId = parseTournamentId(data.other_match_id);
  const teamId = code === 'team_overlap' ? parseTournamentId(data.team_id) : undefined;
  return matchId !== null && otherMatchId !== null && matchId !== otherMatchId && teamId !== null
    ? { kind: code, matchId, otherMatchId, teamId }
    : null;
}

function parsePersistOverlap(data: Record<string, unknown>): PersistOverlap | null {
  if (data.code !== 'court_overlap') return null;
  const keys = ['ok', 'code', 'stage_id', 'match_key', 'other_stage_id', 'other_match_key'];
  if (Object.hasOwn(data, 'match_id')) keys.push('match_id');
  if (Object.hasOwn(data, 'other_match_id')) keys.push('other_match_id');
  if (!exactKeys(data, keys)) return null;
  const stageId = parseTournamentId(data.stage_id);
  const otherStageId = parseTournamentId(data.other_stage_id);
  const matchId = Object.hasOwn(data, 'match_id') ? parseTournamentId(data.match_id) : undefined;
  const otherMatchId = Object.hasOwn(data, 'other_match_id') ? parseTournamentId(data.other_match_id) : undefined;
  const isMatchKey = (key: unknown): key is string =>
    typeof key === 'string' && key.length >= 1 && key.length <= 128 && !key.includes('\0');
  if (stageId === null || otherStageId === null || matchId === null || otherMatchId === null
    || !isMatchKey(data.match_key) || !isMatchKey(data.other_match_key)
    || (stageId === otherStageId && data.match_key === data.other_match_key)) return null;
  return {
    target: { stageId, matchKey: data.match_key, matchId },
    other: { stageId: otherStageId, matchKey: data.other_match_key, matchId: otherMatchId },
  };
}

const ADJUST_FAILURE_CODES = [
  'not_found', 'not_owner', 'stale_revision', 'tournament_published', 'invalid_reason',
  'affected_results', 'playing_matches', 'draw_not_found', 'version_exhausted',
  'invalid_payload', 'invalid_transaction_state', 'lock_impact_changed',
  'locked_match_changed', 'court_overlap',
] as const;

type AdjustFailureCode = typeof ADJUST_FAILURE_CODES[number] | 'unknown' | 'write_failed';
export type AdjustScheduleReply =
  | { ok: true; matchCount: number }
  | { ok: false; code: 'court_overlap_active'; activeOverlap: ActiveCourtOverlap }
  | { ok: false; code: AdjustFailureCode };

export function readAdjustScheduleReply(
  { data, error }: RpcResult,
  input: { revision: number; stageId: string; drawVersion: number; matchCount: number },
): AdjustScheduleReply {
  if (error !== null) {
    // Postgres exceptions prove that the request was rolled back. A missing or
    // malformed response may happen after commit and needs a fresh read.
    return { ok: false, code: error.code === '40001' ? 'stale_revision'
      : /^[0-9A-Z]{5}$/.test(error.code) && !error.code.startsWith('08') ? 'write_failed' : 'unknown' };
  }
  if (!record(data)) return { ok: false, code: 'unknown' };
  if (data.ok === true && exactKeys(data, ['ok', 'revision', 'stage_id', 'draw_version', 'match_count'])
    && data.revision === input.revision + 1 && data.stage_id === input.stageId
    && data.draw_version === input.drawVersion + 1 && data.match_count === input.matchCount) {
    return { ok: true, matchCount: input.matchCount };
  }
  if (data.ok === false && typeof data.code === 'string') {
    const activeOverlap = parseActiveCourtOverlap(data);
    if (activeOverlap) return { ok: false, code: 'court_overlap_active', activeOverlap };
    const code = ADJUST_FAILURE_CODES.find((candidate) => candidate === data.code);
    if (code !== undefined && (exactKeys(data, ['ok', 'code'])
      || (code === 'court_overlap' && parsePersistOverlap(data) !== null)
      || (code === 'locked_match_changed' && exactKeys(data, ['ok', 'code', 'match_id'])
        && parseTournamentId(data.match_id) !== null))) return { ok: false, code };
  }
  return { ok: false, code: 'unknown' };
}

export async function adjustStageScheduleAtomically(input: {
  id: string;
  divisionId: string;
  stageId: string;
  revision: number;
  drawVersion: number;
  reason: string;
  snapshot: DrawSnapshot;
  acknowledgedLocks: string[];
  generated: readonly GeneratedStage[];
}): Promise<AdjustScheduleReply> {
  const payload = buildDivisionSchedulePayload([input.divisionId], input.generated, []);
  if (payload === null) return { ok: false, code: 'invalid_payload' };
  const matchCount = input.generated.reduce((total, { rows }) => total + rows.length, 0);
  try {
    return readAdjustScheduleReply(await callScheduleRpc('adjust_stage_and_schedule_v1', {
      p_tournament_id: input.id,
      p_stage_id: input.stageId,
      p_expected_revision: input.revision,
      p_expected_draw_version: input.drawVersion,
      p_reason: input.reason,
      p_snapshot: input.snapshot,
      p_acknowledged_locked_match_ids: input.acknowledgedLocks,
      p_payload: payload,
    }), { ...input, matchCount });
  } catch {
    return { ok: false, code: 'unknown' };
  }
}

export function readScheduleEditReply(
  { data, error }: RpcResult,
  name: Exclude<keyof ScheduleRpcArgs, 'persist_division_schedules_v2' | 'adjust_stage_and_schedule_v1'>,
  revision: number,
): EditWriteResult {
  if (error !== null) {
    if (error.code === 'P1210' && name === 'adjust_match_v1') return { ok: false, code: 'schedule_locked' };
    if (error.code === 'ZC001' && name === 'adjust_match_v1') return { ok: false, code: 'court_disabled' };
    return { ok: false, code: error.code === '40001' ? 'stale_revision' : 'unknown' };
  }
  if (name === 'adjust_match_v1') return readAdjustMatchWriteResponse(data, revision);
  if (!record(data)) return { ok: false, code: 'unknown' };
  if (data.ok === false && exactKeys(data, ['ok', 'code']) && typeof data.code === 'string') {
    return { ok: false, code: data.code };
  }
  if (data.ok === false && name === 'set_match_locks_v1') {
    const overlap = parseLockOverlap(data);
    if (overlap !== null) return { ok: false, code: overlap.kind, overlap };
  }
  if (name === 'swap_matches_v1') {
    const activeOverlap = parseActiveCourtOverlap(data);
    if (activeOverlap) return { ok: false, code: 'court_overlap_active', activeOverlap };
  }
  const unchangedLocks = name === 'set_match_locks_v1' && data.revision === revision && data.changed_count === 0;
  if (data.ok !== true || (data.revision !== revision + 1 && !unchangedLocks)) return { ok: false, code: 'unknown' };
  if (name === 'swap_matches_v1' && exactKeys(data, ['ok', 'revision'])) {
    return { ok: true, revision: revision + 1 };
  }
  if (name !== 'swap_matches_v1' && exactKeys(data, ['ok', 'revision', 'changed_count'])
    && typeof data.changed_count === 'number' && Number.isSafeInteger(data.changed_count) && data.changed_count >= 0) {
    return { ok: true, revision: data.revision as number, changedCount: data.changed_count };
  }
  return { ok: false, code: 'unknown' };
}

export async function persistDivisionSchedulesV2(
  id: string,
  revision: number,
  divisionIds: readonly string[],
  generated: readonly GeneratedStage[],
): Promise<{ ok: true } | { ok: false; error: string; lockedMatchId?: string; overlap?: PersistOverlap; activeOverlap?: ActiveCourtOverlap }> {
  if (!isScheduleRevision(revision)) return { ok: false, error: SCHEDULE_SAVE_ERROR };
  const payload = buildDivisionSchedulePayload(divisionIds, generated, []);
  if (payload === null) return { ok: false, error: SCHEDULE_SAVE_ERROR };
  const { data, error } = await callScheduleRpc('persist_division_schedules_v2', {
    p_tournament_id: id, p_expected_revision: revision, p_payload: payload,
  });
  if (error !== null) {
    return error.code === '40001'
      ? readDivisionSchedulesResponse({ ok: false, code: 'stale_revision' })
      : { ok: false, error: SCHEDULE_SAVE_ERROR };
  }
  if (record(data) && data.ok === false) {
    const activeOverlap = parseActiveCourtOverlap(data);
    if (activeOverlap) return { ok: false, error: SCHEDULE_SAVE_ERROR, activeOverlap };
    const overlap = parsePersistOverlap(data);
    if (overlap !== null) return { ok: false, error: SCHEDULE_SAVE_ERROR, overlap };
    if (data.code === 'not_owner' && exactKeys(data, ['ok', 'code'])) {
      return { ok: false, error: SCHEDULE_NOT_FOUND_ERROR };
    }
    if (data.code === 'locked_match_changed' && exactKeys(data, ['ok', 'code', 'match_id'])) {
      const lockedMatchId = parseTournamentId(data.match_id);
      if (lockedMatchId !== null) return { ok: false, error: SCHEDULE_SAVE_ERROR, lockedMatchId };
    }
  }

  const result = readDivisionSchedulesResponse(data, generated.flatMap(({ stage, drawSnapshot }) =>
    drawSnapshot === undefined ? [] : [{ stageId: stage.id, snapshot: drawSnapshot }]));
  return result.ok && result.revision !== revision + 1 ? { ok: false, error: SCHEDULE_SAVE_ERROR } : result;
}
