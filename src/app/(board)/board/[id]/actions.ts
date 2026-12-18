'use server';

import { createHash } from 'node:crypto';
import { sweepAfterWrite } from '@/lib/teams/withdrawal-sweep';
import { revalidatePath } from 'next/cache';
import { applyMatchCalls, cancelMatchCall, listMatchCalls, setCourtDisabled as writeCourtDisabled } from '@/lib/calls/repository';
import type { CallMatchesResult } from '@/lib/calls/types';
import { courtDisableState, parseCourtDisable, type CourtDisableState } from '@/lib/board/court-disable';
import { parseApplyCalls, parseStartBatchForms, validMatchId } from '@/lib/board/forms';
import {
  listScoredMatches, listStageEntries, listStages, readScheduleRevision, setMatchStartAtomically,
} from '@/lib/stages/repository';
import { placementSeedsForStageData } from '@/lib/stages/propagate';
import { emptyCallMode, preflightCalls, type CallEntry } from '@/lib/board/call-mode';
import type { BoardData, BoardMatch } from '@/lib/board/model';
import {
  liveBufferWarnings, loadStartSnapshot, matchStartResult, parseMatchStart, prepareMatchStart,
  START_INVALID, START_NOT_FOUND, type LiveBufferConfirmation, type LiveTarget,
} from '@/lib/board/live-buffer';
import { emptyStartState } from '@/app/(app)/t/[id]/scoring/expectation';
import { COURT_DISABLED_ERROR, MOVED_ERROR, NOT_STARTABLE_ERROR, UNKNOWN_START_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import type { StartState, StartAllResult } from '@/app/(app)/t/[id]/scoring/actions';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';
import type { ConfirmedCallRest } from '@/lib/board/call-rest';

type ApplyCallsResult = CallMatchesResult | ConfirmedCallRest | LiveBufferConfirmation;

async function write(form: FormData, intent: 'cancel'): Promise<CallMatchesResult>;
async function write(form: FormData, intent: 'apply'): Promise<ApplyCallsResult>;
async function write(form: FormData, intent: 'apply' | 'cancel'): Promise<ApplyCallsResult> {
  const user = await requireUser();
  const id = parseTournamentId(form.get('tournamentId'));
  if (id === null || await getTournamentDetail(id, user.id) === null) return { ok: false, code: 'not_found' };
  const payload = intent === 'apply' ? parseApplyCalls(form) : null;
  const matchId = form.get('matchId');
  if ((intent === 'apply' && payload === null) || (intent !== 'apply' && !validMatchId(matchId))) return { ok: false, code: 'invalid_payload' };
  const revision = await readScheduleRevision(id);
  const rows = (entries: NonNullable<typeof payload>['calls']) => entries.map((e) => ({ matchId: e.match_id, courtNo: e.court_no }));
  let restConfirmed = false;
  if (payload?.calls.length) {
    const entries: CallEntry[] = [
      ...rows(payload.calls).map((entry) => ({ ...entry, kind: 'call' as const, originalCourtNo: null })),
      ...rows(payload.moves).map((entry) => ({ ...entry, kind: 'move' as const, originalCourtNo: null })),
    ].map((entry) => ({ ...entry, matchId: entry.matchId.toLowerCase() }));
    const context = await readRestContext(id, user.id, revision);
    if (context && !preflightCalls(context.board, { ...emptyCallMode, entries }).length) {
      const byId = new Map(context.board.matches.map((match) => [match.id, match]));
      const targets = entries.flatMap((entry) => {
        const match = byId.get(entry.matchId);
        return entry.kind === 'call' && match ? [liveTarget(match, entry.courtNo)] : [];
      });
      const request = ['call', entries.map(({ kind, matchId, courtNo }) => [kind, matchId, courtNo])];
      const warning = restConfirmation(context, targets, request, form.get('warningKey'));
      if (warning === 'confirmed') restConfirmed = true;
      else if (warning) return warning;
    }
  }
  const result = intent === 'apply' ? await applyMatchCalls(id, revision, rows(payload!.calls), rows(payload!.moves))
    : await cancelMatchCall(id, revision, matchId as string);
  if (result.ok) {
    const confirmed = restConfirmed && payload ? await confirmedCallRest(id, result.revision, rows(payload.calls)) : null;
    revalidatePath(`/board/${id}`);
    revalidatePath(`/t/${id}/schedule`);
    if (confirmed) return confirmed;
  }
  return result;
}
export async function applyCalls(form: FormData): Promise<ApplyCallsResult> { return write(form, 'apply'); }
export async function cancelBoardCall(form: FormData): Promise<CallMatchesResult> { return write(form, 'cancel'); }

async function confirmedCallRest(
  id: string,
  revision: number,
  targets: readonly { matchId: string; courtNo: number }[],
): Promise<ConfirmedCallRest | null> {
  try {
    if (await readScheduleRevision(id) !== revision) return null;
    const calls = new Map((await listMatchCalls(id)).map((call) => [call.matchId, call]));
    if (await readScheduleRevision(id) !== revision) return null;
    const batches = [];
    for (const target of targets) {
      const call = calls.get(target.matchId.toLowerCase());
      if (!call?.batchId || call.courtNo !== target.courtNo) return null;
      batches.push({ matchId: call.matchId, batchId: call.batchId });
    }
    return { ok: true, revision, restConfirmed: true, batches };
  } catch {
    return null;
  }
}

function liveTarget(match: BoardMatch, courtNo = match.court): LiveTarget {
  return { id: match.id, stageId: match.stageId, matchKey: match.matchKey,
    teamAId: match.teamAId, teamBId: match.teamBId, courtNo };
}

type RestContext = Awaited<ReturnType<typeof import('@/lib/board/live-buffer-repository').readLiveBufferContext>>;

async function readRestContext(tournamentId: string, ownerId: string, revision: number): Promise<RestContext | null> {
  try {
    const { readLiveBufferContext } = await import('@/lib/board/live-buffer-repository');
    const context = await readLiveBufferContext(tournamentId, ownerId);
    // The write still uses its original revision and will reject stale snapshots.
    if (context.board.revision !== revision || !Array.isArray(context.board.matches)
      || !Array.isArray(context.board.courts) || !Array.isArray(context.finished)) {
      throw new Error('Invalid board preview snapshot');
    }
    return context;
  } catch {
    console.warn('[board] live rest preview unavailable');
    return null;
  }
}

function restConfirmation(
  { board, finished, teamNames }: RestContext,
  targets: readonly LiveTarget[],
  request: readonly unknown[],
  confirmedKey: unknown,
): LiveBufferConfirmation | 'confirmed' | null {
  try {
    const { warnings, warningKey: evidence } = liveBufferWarnings(targets, finished, teamNames, Date.now());
    if (warnings.length === 0) return null;
    const key = createHash('sha256').update(JSON.stringify([board.tournamentId, request, evidence])).digest('hex');
    return key === confirmedKey ? 'confirmed' : { status: 'needs_confirmation', revision: board.revision, warningKey: key, warnings };
  } catch {
    console.warn('[board] live rest preview unavailable');
    return null;
  }
}

function boardStartBlocker(board: BoardData, targets: readonly BoardMatch[]) {
  const playing = board.matches.filter(({ boardStatus }) => boardStatus === 'lv');
  const courts = new Set(playing.map(({ court }) => court).filter((court) => court !== null));
  const teams = new Set(playing.flatMap(({ teamAId, teamBId }) => [teamAId, teamBId]));
  const disabled = new Set(board.courts.filter(({ disabled }) => disabled).map(({ courtNo }) => courtNo));
  for (const { id, court, teamAId, teamBId } of targets) {
    if (court !== null && disabled.has(court)) return { matchId: id, error: COURT_DISABLED_ERROR };
    if ((court !== null && courts.has(court)) || teamAId === null || teamBId === null
      || teams.has(teamAId) || teams.has(teamBId)) return { matchId: id, error: NOT_STARTABLE_ERROR };
    if (court !== null) courts.add(court);
    teams.add(teamAId);
    teams.add(teamBId);
  }
  return null;
}

type StartInput = NonNullable<ReturnType<typeof parseMatchStart>>;
type StartBatch = StartAllResult | LiveBufferConfirmation;
const START_BATCH_LIMIT = '超過批次開賽上限，請減少選取場次再試。';

async function startOnBoard(form: FormData, warningKey: unknown, batch: false): Promise<StartState | LiveBufferConfirmation>;
async function startOnBoard(form: FormData, warningKey: unknown, batch: true): Promise<StartBatch>;
async function startOnBoard(form: FormData, warningKey: unknown, batch: boolean):
  Promise<StartState | StartBatch> {
  const user = await requireUser();
  const id = parseTournamentId(form.get('tournamentId'));
  const tournament = id === null ? null : await getTournamentDetail(id, user.id);
  const fail = (error: string, matchId: string | null = null) => batch
    ? { started: [], failed: { matchId, error } }
    : emptyStartState(error);
  if (id === null || tournament === null) return fail(START_NOT_FOUND);
  const forms = batch ? parseStartBatchForms(form) : [form];
  if (forms === 'over_limit') return fail(START_BATCH_LIMIT);
  if (forms === null) return fail(START_INVALID);

  const inputs: StartInput[] = [];
  const matchIds = new Set<string>();
  for (const fields of forms) {
    const input = parseMatchStart(fields);
    if (input?.action !== 'start') return fail(START_INVALID, input?.matchId ?? null);
    if (batch) {
      const matchId = input.matchId.toLowerCase();
      if (matchIds.has(matchId)) return fail(NOT_STARTABLE_ERROR, input.matchId);
      matchIds.add(matchId);
    }
    inputs.push(input);
  }
  if (tournament.publishedAt === null) return fail(NOT_PUBLISHED_ERROR);

  let snapshot;
  try {
    snapshot = await loadStartSnapshot(id, {
      readScheduleRevision, listScoredMatches, listStages, listStageEntries, listTeams, placementSeedsForStageData,
    });
  } catch {
    console.error('[board] start snapshot failed');
    return fail(START_INVALID);
  }
  if (snapshot === null) return fail(MOVED_ERROR, inputs[0].matchId);

  const candidates = [];
  for (const input of inputs) {
    const candidate = prepareMatchStart(id, input, snapshot);
    if ('error' in candidate) return fail(candidate.error ?? START_INVALID, input.matchId);
    candidates.push(candidate);
  }

  const context = await readRestContext(id, user.id, snapshot.revision);
  if (context) {
    const matches = new Map(context.board.matches.map((match) => [match.id, match]));
    const targets = [];
    for (const { matchId } of inputs) {
      const match = matches.get(matchId);
      if (!match) return fail(MOVED_ERROR, matchId);
      targets.push(match);
    }
    const blocker = boardStartBlocker(context.board, targets);
    if (blocker) return fail(blocker.error, blocker.matchId);
    const calls = new Map(context.board.courtMove?.calls.map((call) => [call.matchId, call]));
    const request = [batch ? 'start-all' : 'start', targets.map(({ id }) => {
      const call = calls.get(id);
      return [id, call?.batchId ?? null, call?.courtNo ?? null];
    })];
    const warning = restConfirmation(context, targets.map((match) => liveTarget(match)), request, warningKey);
    if (warning && warning !== 'confirmed') return { ...warning, warnings: warning.warnings.map((item) => {
      const call = calls.get(item.targetId);
      return { ...item, batchId: call?.batchId ?? null, courtNo: call?.courtNo ?? null };
    }) };
  }

  if (!batch) {
    const { setMatchStart } = await import('@/app/(app)/t/[id]/scoring/actions');
    return setMatchStart(emptyStartState(), form);
  }

  let revision = snapshot.revision;
  const started: StartAllResult['started'] = [];
  try {
    for (const [index, candidate] of candidates.entries()) {
      const { matchId } = inputs[index];
      let result: StartState;
      try {
        if (await readScheduleRevision(id) !== revision) result = emptyStartState(MOVED_ERROR);
        else {
          const reply = await setMatchStartAtomically(id, revision, 'start', candidate);
          result = matchStartResult(matchId, reply, Date.now());
        }
      } catch {
        console.error('[board] start write failed');
        result = emptyStartState(UNKNOWN_START_ERROR);
      }
      if (result.matchId === null || result.actualStartedAt === null || result.revision === null) {
        return { started, failed: { matchId, error: result.error ?? UNKNOWN_START_ERROR } };
      }
      revision = result.revision;
      started.push({ matchId: result.matchId, actualStartedAt: result.actualStartedAt, revision });
    }
    return { started, failed: null };
  } finally {
    if (batch) {
      revalidatePath(`/board/${id}`);
      if (started.length) revalidateBoardStart(id);
    }
  }
}

function revalidateBoardStart(id: string) {
  for (const page of ['standings', 'schedule', 'bracket']) revalidatePath(`/t/${id}/${page}`);
}

export async function startBoardMatch(
  previous: StartState,
  form: FormData,
  warningKey?: string,
): Promise<StartState | LiveBufferConfirmation> {
  if (!(form instanceof FormData)) return emptyStartState(START_INVALID);
  if (form.get('intent') === 'undo') {
    const { setMatchStart } = await import('@/app/(app)/t/[id]/scoring/actions');
    return setMatchStart(previous, form);
  }
  return startOnBoard(form, warningKey, false);
}

export async function startBoardMatches(form: FormData): Promise<StartBatch> {
  if (!(form instanceof FormData)) return { started: [], failed: { matchId: null, error: START_INVALID } };
  return startOnBoard(form, form.get('warningKey'), true);
}

/** S4: disable or enable one court. Ownership, lock and occupancy are rechecked in set_court_disabled_v1. */
export async function setCourtDisabled(form: FormData): Promise<CourtDisableState> {
  const user = await requireUser();
  const id = parseTournamentId(form.get('tournamentId'));
  if (id === null || await getTournamentDetail(id, user.id) === null) return courtDisableState({ ok: false, code: 'not_found' });
  const input = parseCourtDisable(form);
  if (input === null) return courtDisableState({ ok: false, code: 'invalid_payload' });
  const revision = await readScheduleRevision(id);
  const result = await writeCourtDisabled(id, revision, input.courtNo, input.disabled);
  if (result.ok) {
    revalidatePath(`/board/${id}`);
    revalidatePath(`/t/${id}/schedule`);
  }
  return courtDisableState(result);
}

/** M36 authenticates before the definer RPC repeats owner-before-lock checks. */
export async function rollbackBoardScore(
  tournamentId: string,
  expected: import('@/lib/stages/repository').AtomicScoreExpected & { actualStartedAt: string | null },
  next: import('@/lib/stages/repository').NextScore,
  options: { preview: true } | { preview: false; expectedRevision: number; confirm: string[] },
): Promise<import('@/lib/board/rollback-correction').RollbackResult> {
  const user = await requireUser();
  const { rollbackCorrectMatchScore } = await import('@/lib/stages/repository');
  // Preview is read-only and preserves existing RPC blocker priority.
  const preview = await rollbackCorrectMatchScore(tournamentId, expected, next, { preview: true });
  if (!preview.ok) return preview;
  const { rollbackConfirmationGuard } = await import('@/lib/stages/group-confirmation-guard');
  try {
    const error = await rollbackConfirmationGuard(tournamentId, user.id, expected.id, next, options.preview ? preview.revision : options.expectedRevision, options.preview);
    if (error) return { ok: false, code: 'group_confirmation', error };
  } catch { return { ok: false, code: 'unknown' }; }
  if (options.preview) return preview;
  const result = await rollbackCorrectMatchScore(tournamentId, expected, next, options);
  if (result.ok && result.code === 'applied') {
    for (const route of ['board', 't']) revalidatePath(`/${route}/${tournamentId}`, 'layout');
    await sweepAfterWrite(tournamentId);
  }
  return result;
}

/**
 * M47 「取消賽果」. Arguments arrive over a direct POST, so they are only shape
 * checks here; ownership, the lock and every condition are rechecked inside
 * the definer RPC, called with the operator's own (cookie-scoped) client.
 */
export async function voidBoardResult(
  tournamentId: string,
  expected: import('@/lib/board/void-result').VoidExpected,
  revision: number,
): Promise<import('@/lib/board/void-result').VoidResult> {
  await requireUser();
  if (parseTournamentId(tournamentId) === null || expected === null || typeof expected !== 'object'
    || !validMatchId(expected.id) || expected.tournamentId !== tournamentId
    || !Number.isSafeInteger(revision) || revision < 0) return { ok: false, code: 'invalid_payload' };
  const { callVoidMatchResult } = await import('@/lib/board/void-result');
  let result: import('@/lib/board/void-result').VoidResult;
  try {
    const { createClient } = await import('@/lib/supabase/server');
    const client = await createClient();
    result = await callVoidMatchResult(client as unknown as import('@/lib/board/void-result').VoidRpcClient, tournamentId, expected, revision);
  } catch { return { ok: false, code: 'unknown' }; }
  if (result.ok) {
    for (const route of ['board', 't']) revalidatePath(`/${route}/${tournamentId}`, 'layout');
    await sweepAfterWrite(tournamentId);
  }
  return result;
}

async function withdrawalOwner(tournamentId: string, teamId: string) {
 const user = await requireUser();
 return parseTournamentId(tournamentId) !== null && validMatchId(teamId)
  && await getTournamentDetail(tournamentId,user.id) !== null;
}
export async function previewWithdrawTeam(tournamentId: string, teamId: string) {
 if (!await withdrawalOwner(tournamentId,teamId)) return {ok:false as const,code:'not_owner'};
 const { previewWithdrawal } = await import('@/lib/teams/withdrawal');
 try { return {ok:true as const,...await previewWithdrawal(tournamentId,teamId)}; }
 catch { return {ok:false as const,code:'unknown'}; }
}
export async function withdrawTeam(tournamentId: string, teamId: string, expectedRevision: number) {
 if (!await withdrawalOwner(tournamentId,teamId)) return {ok:false as const,code:'not_owner'};
 const { previewWithdrawal,writeWithdrawal } = await import('@/lib/teams/withdrawal');
 const { sweepWithdrawnForfeits } = await import('@/lib/teams/withdrawal-sweep');
 try {
  const preview = await previewWithdrawal(tournamentId,teamId);
  if (preview.revision !== expectedRevision) return {ok:false as const,code:'stale_revision'};
  const result = await writeWithdrawal(tournamentId,teamId,expectedRevision,preview.matches.filter(m => m.opponentWins !== false).length);
  if (!result.ok) return result;
  const sweep = await sweepWithdrawnForfeits(tournamentId,teamId);
  revalidatePath(`/board/${tournamentId}`);
  revalidatePath(`/t/${tournamentId}`,'layout');
  return {...result,sweep};
 } catch { return {ok:false as const,code:'unknown'}; }
}
export async function reinstateTeam(tournamentId: string, teamId: string) {
 if (!await withdrawalOwner(tournamentId,teamId)) return {ok:false as const,code:'not_owner'};
 const { writeReinstatement } = await import('@/lib/teams/withdrawal');
 try {
  const result = await writeReinstatement(tournamentId,teamId);
  if (result.ok) { revalidatePath(`/board/${tournamentId}`); revalidatePath(`/t/${tournamentId}`,'layout'); }
  return result;
 } catch { return {ok:false as const,code:'unknown'}; }
}
