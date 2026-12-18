'use server';

/**
 * Recording and correcting scores, and starting or undoing a match start.
 *
 * Like every other Server Action in this app it calls `requireUser()` and then
 * re-reads the tournament through `getTournamentDetail(id, user.id)`. A Server
 * Action is a public HTTP endpoint reachable with any payload whatever the page
 * around it renders, and `src/proxy.ts` only refreshes the session — it decides
 * nothing. The repository asks about ownership a third time; the redundancy is
 * the point.
 *
 * Two decisions worth stating.
 *
 * **A recorded score is always correctable.** Nothing here deletes and nothing
 * refuses on the grounds that the match is already finished. A referee mistypes
 * 13 as 3 and finds out ten minutes later; the fix is to type it again, from the
 * same card, with the same button.
 *
 * **Two referees may have the same match open.** The score the card was rendered
 * with travels back in the payload and becomes part of the atomic RPC's exact
 * target CAS, so a save that would land on top of somebody else's entry changes
 * nothing. Postgres decides that after taking the tournament lock.
 *
 * **A score moves the teams standing on later matches.** A bracket row records
 * who is on it, not where its winner goes. The database resolves and writes the
 * score plus every affected slot in one transaction; `planPropagation` is only
 * the same-revision UX witness used to explain a database-confirmed blocker.
 */

import { scoreConfirmationGuard } from '@/lib/stages/group-confirmation-guard';
import { advancementSubmitted, type ConfirmationContext } from '@/lib/stages/group-confirmation';
import { fullUnwindMessage, type RankBlockedList, type RankConfirm } from '@/lib/board/rank-confirm';
import { sweepAfterWrite } from '@/lib/teams/withdrawal-sweep';
import { revalidatePath } from 'next/cache';

import {
  placementSeedsForStageData,
  planPropagation,
  propagationBlockMessage,
} from '@/lib/stages/propagate';
import {
  correctMatchScoreAtRevision,
  listStageEntries,
  listScoredMatches,
  listStages,
  readScheduleRevision,
  setMatchStartAtomicallyV2,
  type AtomicScoreExpected,
  type NextScore,
} from '@/lib/stages/repository';
import { statusFor, type ScoredMatchRecord } from '@/lib/stages/results';
import { validateTotals } from '@/lib/stages/scoring';
import type { StageRecord } from '@/lib/stages/types';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { emptyStartState } from './expectation';
import {
  loadStartSnapshot, matchStartResult, parseMatchId, parseMatchStart, parseExpectedScore,
  parseExpectedStatus, parseExpectedRevision, parseExpectedMatchKey, parseExpectedEndScores,
  parseExpectedStartedAt, prepareMatchStart, sameEnds,
} from '@/lib/board/live-buffer';
import { prepareForfeit, commitForfeitScore } from '@/lib/teams/forfeit-core';
import {
  ADVANCEMENT_INCOMPLETE_ERROR,
  COURT_DISABLED_ERROR,
  MATCH_MISSING_ERROR,
  MOVED_ERROR,
  NO_SCORE_CHANGE_ERROR,
  SCORE_GRAPH_ERROR,
  UNKNOWN_SCORE_ERROR,
  UNKNOWN_START_ERROR,
} from './messages';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存，請稍後再試。';
const BLOCKED_REF_LIMIT = 8;

function compareBlockedRef(
  left: { stageId: string; matchKey: string },
  right: { stageId: string; matchKey: string },
): number {
  if (left.stageId !== right.stageId) return left.stageId < right.stageId ? -1 : 1;
  if (left.matchKey !== right.matchKey) return left.matchKey < right.matchKey ? -1 : 1;
  return 0;
}

function parityRefs(blocked: readonly { stageId: string; matchKey: string }[]): string {
  return JSON.stringify(blocked.map(({ stageId, matchKey }) => ({ stageId, matchKey })));
}

/**
 * A type, not a value. Every *value* exported from a `'use server'` module is
 * turned into a server reference, so the initial state lives with the component
 * that needs it.
 */
export interface ScoreState {
  error: string | null;
  savedAt: number | null;
  code?: string;
  scoreRevision?: number;
  /** Revision of a successful board reopen. */
  reopenRevision?: number;
  /**
   * U2: nothing was saved; the board asks the operator to confirm these
   * ranking/seat changes and resends with `rankingConfirmed = revision`.
   */
  confirm?: RankConfirm;
  /** U2 (F4): the refusal's match list, for the board's schedule rows. Nothing was saved. */
  blocked?: RankBlockedList;
}

export interface StartState {
  error: string | null;
  savedAt: number | null;
  matchId: string | null;
  actualStartedAt: string | null;
  revision: number | null;
}

function failStart(error: string): StartState {
  return emptyStartState(error);
}

function fail(error: string, code?: string): ScoreState {
  return code ? { error, savedAt: null, code } : { error, savedAt: null };
}

export async function setMatchStart(
  _previousState: StartState,
  formData: FormData,
): Promise<StartState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return failStart(NOT_FOUND_ERROR);

  const detail = await getTournamentDetail(tournamentId, user.id);
  if (detail === null) return failStart(NOT_FOUND_ERROR);

  const result = await writeMatchStart(detail.id, formData);
  if (result.savedAt !== null) revalidateScoring(detail.id);
  return result;
}

export interface StartedMatch {
  matchId: string;
  actualStartedAt: string;
  revision: number;
}

export interface StartAllResult {
  started: StartedMatch[];
  failed: { matchId: string | null; error: string } | null;
}

export async function startAllMatches(rawTournamentId: string, forms: FormData[]): Promise<StartAllResult> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(rawTournamentId);
  if (tournamentId === null || !await getTournamentDetail(tournamentId, user.id)) {
    return { started: [], failed: { matchId: null, error: NOT_FOUND_ERROR } };
  }
  if (!Array.isArray(forms) || forms.length === 0) {
    return { started: [], failed: { matchId: null, error: GENERIC_ERROR } };
  }

  const started: StartedMatch[] = [];
  try {
    // The board submits in court order. Each write sees earlier writes and
    // still checks the observed target against its own authoritative snapshot.
    for (const form of forms) {
      if (!(form instanceof FormData)) return { started, failed: { matchId: null, error: GENERIC_ERROR } };
      const matchId = parseMatchId(form.get('matchId'));
      if (form.get('intent') !== 'start') return { started, failed: { matchId, error: GENERIC_ERROR } };
      let result: StartState;
      try { result = await writeMatchStart(tournamentId, form); }
      catch (error) {
        console.error('[scoring] batch start failed:', error);
        return { started, failed: { matchId, error: UNKNOWN_START_ERROR } };
      }
      if (result.matchId === null || result.actualStartedAt === null || result.revision === null) {
        return { started, failed: { matchId, error: result.error ?? UNKNOWN_START_ERROR } };
      }
      started.push({ matchId: result.matchId, actualStartedAt: result.actualStartedAt, revision: result.revision });
    }
    return { started, failed: null };
  } finally {
    revalidatePath(`/board/${tournamentId}`);
    if (started.length) revalidateScoring(tournamentId);
  }
}

function revalidateScoring(tournamentId: string) {
  revalidatePath(`/t/${tournamentId}/standings`);
  revalidatePath(`/t/${tournamentId}/schedule`);
  revalidatePath(`/t/${tournamentId}/bracket`);
}

async function writeMatchStart(tournamentId: string, formData: FormData): Promise<StartState> {
  const input = parseMatchStart(formData);
  if (input === null) return failStart(GENERIC_ERROR);
  let snapshot;
  try {
    snapshot = await loadStartSnapshot(tournamentId, {
      readScheduleRevision, listStages, listScoredMatches, listStageEntries, listTeams,
      placementSeedsForStageData,
    });
    if (snapshot === null) return failStart(MOVED_ERROR);
  } catch (error) {
    console.error('[scoring] start snapshot failed:', error);
    return failStart(GENERIC_ERROR);
  }
  const expected = prepareMatchStart(tournamentId, input, snapshot);
  if ('error' in expected) return expected;
  const result = await setMatchStartAtomicallyV2(tournamentId, snapshot.revision, input.action, expected);
  return matchStartResult(expected.id, result, Date.now());
}

export async function saveScore(
  _previousState: ScoreState,
  formData: FormData,
): Promise<ScoreState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));

  if (tournamentId === null) return fail(NOT_FOUND_ERROR);

  const detail = await getTournamentDetail(tournamentId, user.id);

  if (detail === null) return fail(NOT_FOUND_ERROR);

  const matchId = parseMatchId(formData.get('matchId'));

  if (matchId === null) return fail(GENERIC_ERROR);

  const expectedScoreA = parseExpectedScore(formData.get('expectedScoreA'));
  const expectedScoreB = parseExpectedScore(formData.get('expectedScoreB'));
  const expectedStatus = parseExpectedStatus(formData.get('expectedStatus'));
  const expectedRevision = parseExpectedRevision(formData.get('expectedRevision'));
  const expectedStageId = parseMatchId(formData.get('expectedStageId'));
  const expectedMatchKey = parseExpectedMatchKey(formData.get('expectedMatchKey'));
  const expectedTeamAId = parseMatchId(formData.get('expectedTeamAId'));
  const expectedTeamBId = parseMatchId(formData.get('expectedTeamBId'));
  const expectedEndScores = parseExpectedEndScores(formData.get('expectedEndScores'));
  const expectedStartedAt = parseExpectedStartedAt(formData.get('expectedStartedAt'));
  // U2: the revision the operator confirmed. Compared with the revision this
  // request reads on the server, never with the client's expectedRevision.
  const rankingConfirmed = parseExpectedRevision(formData.get('rankingConfirmed'));

  if (expectedScoreA === undefined || expectedScoreB === undefined || expectedStatus === null
    || expectedRevision === null || expectedStageId === null || expectedMatchKey === null
    || expectedTeamAId === null || expectedTeamBId === null || expectedEndScores === undefined || expectedStartedAt === undefined) {
    return fail(GENERIC_ERROR);
  }

  let confirmationContext: ConfirmationContext;
  let snapshotRevision: number;
  let stages: readonly StageRecord[];
  let matches: readonly ScoredMatchRecord[];
  let placementSeedsByStage: ReturnType<typeof placementSeedsForStageData>;
  try {
    snapshotRevision = await readScheduleRevision(detail.id);
    const [loadedStages, loadedMatches, entries, teams] = await Promise.all([
      listStages(detail.id),
      listScoredMatches(detail.id),
      listStageEntries(detail.id),
      listTeams(detail.id),
    ]);
    confirmationContext = { stages: loadedStages, matches: loadedMatches, entries, teams };
    stages = loadedStages;
    matches = loadedMatches;
    placementSeedsByStage = placementSeedsForStageData(entries, teams);
    if (await readScheduleRevision(detail.id) !== snapshotRevision) return fail(MOVED_ERROR);
  } catch (error) {
    console.error('[scoring] submit snapshot failed:', error);
    return fail(GENERIC_ERROR);
  }

  const match = matches.find((entry) => entry.id === matchId);

  if (match === undefined) return fail(MATCH_MISSING_ERROR);

  const stage = stages.find((entry) => entry.id === match.stageId);

  if (stage === undefined) return fail(MOVED_ERROR);

  if (match.stageId !== expectedStageId || match.matchKey !== expectedMatchKey
    || match.teamAId !== expectedTeamAId || match.teamBId !== expectedTeamBId
    || match.scoreA !== expectedScoreA || match.scoreB !== expectedScoreB
    || match.status !== expectedStatus || !sameEnds(match.endScores, expectedEndScores)
    || (match.actualStartedAt ?? null) !== expectedStartedAt) {
    return fail(MOVED_ERROR);
  }

  // Both sides have to be known before anyone can play, let alone score. A
  // bracket slot whose feeder is unplayed reaches this only through a
  // hand-rolled request, and a bye is not a fixture at all.
  if (match.teamAId === null || match.teamBId === null) {
    return fail('無法輸入比分，因為這場比賽的出賽隊伍尚未確定，或這場比賽為輪空。');
  }

  const expected: AtomicScoreExpected & { actualStartedAt: string | null } = {
    id: match.id, tournamentId: detail.id, divisionId: stage.divisionId,
    stageId: match.stageId, matchKey: match.matchKey,
    teamAId: expectedTeamAId, teamBId: expectedTeamBId,
    scoreA: expectedScoreA, scoreB: expectedScoreB,
    endScores: expectedEndScores, status: expectedStatus, actualStartedAt: expectedStartedAt,
  };

  const context = {
    confirmationContext,
    tournamentId: detail.id,
    expectedRevision: snapshotRevision,
    rankingConfirmed,
    stages,
    matches,
    placementSeedsByStage,
  };

  if (formData.get('intent') === 'reopen') {
    if (match.scoreA === null || match.scoreB === null) return fail(MOVED_ERROR);

    return commit(context, matchId, expected, {
      scoreA: match.scoreA,
      scoreB: match.scoreB,
      // Reopening must preserve the exact stored representation. Older rows may
      // still carry per-end history; new final-score-only rows use SQL NULL.
      endScores: match.endScores,
      status: 'playing',
    });
  }

  const wantsFinish = formData.get('finish') === '1';
  const parsed = validateTotals(
    { a: formData.get('scoreA'), b: formData.get('scoreB') },
    stage.config,
    wantsFinish,
  );

  if (!parsed.ok) return fail(parsed.error);

  return commit(context, matchId, expected, {
    scoreA: parsed.value.a,
    scoreB: parsed.value.b,
    endScores: null,
    status: statusFor(parsed.value.a, parsed.value.b, wantsFinish, stage.config),
  });
}

/**
 * Record "this team did not play, the opponent wins" on a match nobody has
 * started (#168 S2b).
 *
 * The stage's forfeit scores (defaulting to `pointsToWin` and 0) form an ordinary
 * final score that goes through the same
 * revision read, expected-value comparison and `commit` as `saveScore`, so the
 * database's exact-target CAS and `planPropagation`'s rehearsal both still apply.
 * What this adds is the eligibility check, which the server repeats on the match
 * it just re-read: the page that sent the request may be minutes old.
 */
export async function forfeitMatch(
  _previousState: ScoreState,
  formData: FormData,
): Promise<ScoreState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));

  if (tournamentId === null) return fail(NOT_FOUND_ERROR);

  const detail = await getTournamentDetail(tournamentId, user.id);

  if (detail === null) return fail(NOT_FOUND_ERROR);

  const matchId = parseMatchId(formData.get('matchId'));
  const forfeiting = formData.get('forfeitSide');
  const expectedScoreA = parseExpectedScore(formData.get('expectedScoreA'));
  const expectedScoreB = parseExpectedScore(formData.get('expectedScoreB'));
  const expectedStatus = parseExpectedStatus(formData.get('expectedStatus'));
  const expectedRevision = parseExpectedRevision(formData.get('expectedRevision'));
  const expectedStageId = parseMatchId(formData.get('expectedStageId'));
  const expectedMatchKey = parseExpectedMatchKey(formData.get('expectedMatchKey'));
  const expectedTeamAId = parseMatchId(formData.get('expectedTeamAId'));
  const expectedTeamBId = parseMatchId(formData.get('expectedTeamBId'));
  const expectedEndScores = parseExpectedEndScores(formData.get('expectedEndScores'));
  const expectedStartedAt = parseExpectedStartedAt(formData.get('expectedStartedAt'));

  if (matchId === null || (forfeiting !== 'a' && forfeiting !== 'b')
    || expectedScoreA === undefined || expectedScoreB === undefined || expectedStatus === null
    || expectedRevision === null || expectedStageId === null || expectedMatchKey === null
    || expectedTeamAId === null || expectedTeamBId === null || expectedEndScores === undefined || expectedStartedAt === undefined) {
    return fail(GENERIC_ERROR);
  }

  let snapshotRevision: number;
  let stages: readonly StageRecord[];
  let matches: readonly ScoredMatchRecord[];
  let placementSeedsByStage: ReturnType<typeof placementSeedsForStageData>;
  try {
    snapshotRevision = await readScheduleRevision(detail.id);
    const [loadedStages, loadedMatches, entries, teams] = await Promise.all([
      listStages(detail.id),
      listScoredMatches(detail.id),
      listStageEntries(detail.id),
      listTeams(detail.id),
    ]);
    stages = loadedStages;
    matches = loadedMatches;
    placementSeedsByStage = placementSeedsForStageData(entries, teams);
    if (await readScheduleRevision(detail.id) !== snapshotRevision) return fail(MOVED_ERROR);
  } catch (error) {
    console.error('[scoring] forfeit snapshot failed:', error);
    return fail(GENERIC_ERROR);
  }

  const match = matches.find((entry) => entry.id === matchId);

  if (match === undefined) return fail(MATCH_MISSING_ERROR);

  const stage = stages.find((entry) => entry.id === match.stageId);

  if (stage === undefined) return fail(MOVED_ERROR);

  if (match.stageId !== expectedStageId || match.matchKey !== expectedMatchKey
    || match.teamAId !== expectedTeamAId || match.teamBId !== expectedTeamBId
    || match.scoreA !== expectedScoreA || match.scoreB !== expectedScoreB
    || match.status !== expectedStatus || !sameEnds(match.endScores, expectedEndScores)
    || (match.actualStartedAt ?? null) !== expectedStartedAt) {
    return fail(MOVED_ERROR);
  }

  const next = prepareForfeit({ stages, matches, placementSeedsByStage }, match, stage, forfeiting);
  if (!next.ok) return fail(next.error);

  const expected: AtomicScoreExpected & { actualStartedAt: string | null } = {
    id: match.id, tournamentId: detail.id, divisionId: stage.divisionId,
    stageId: match.stageId, matchKey: match.matchKey,
    teamAId: expectedTeamAId, teamBId: expectedTeamBId,
    scoreA: expectedScoreA, scoreB: expectedScoreB,
    endScores: expectedEndScores, status: expectedStatus, actualStartedAt: expectedStartedAt,
  };

  return commit({
    tournamentId: detail.id, expectedRevision: snapshotRevision, stages, matches, placementSeedsByStage,
  }, matchId, expected, next.value, forfeiting);
}

interface CommitContext {
  confirmationContext?: ConfirmationContext;
  tournamentId: string;
  expectedRevision: number;
  /** U2: the revision the operator confirmed in the board dialog, if any. */
  rankingConfirmed?: number | null;
  stages: readonly StageRecord[];
  placementSeedsByStage: ReturnType<typeof placementSeedsForStageData>;
  /** Every match of the tournament, as it stands before this save. */
  matches: readonly ScoredMatchRecord[];
}

/**
 * U2: a correction of a stored-`done` match whose stage has `advanceCount` and
 * whose advancement was submitted goes through correct_match_score_at_revision_v1.
 * Forfeits never do (a finished match cannot be forfeited).
 */
function revisionBoundSave(context: CommitContext, matchId: string, forfeitSide?: 'a' | 'b'): boolean {
  const ctx = context.confirmationContext;
  if (ctx === undefined || forfeitSide !== undefined) return false;
  const stored = context.matches.find((entry) => entry.id === matchId);
  const stage = context.stages.find((entry) => entry.id === stored?.stageId);
  return stored !== undefined && stored.status === 'done' && stage !== undefined
    && stage.config.advanceCount != null && advancementSubmitted(stage, ctx);
}

/**
 * Store the score, then move the teams it decides.
 *
 * The order matters and so does the rehearsal. The propagation is planned
 * against the rows *as they would be* once this score lands, before anything is
 * written, because the one case that must not be half-performed is a correction
 * that changes a winner whose next match has already been played: there the
 * right answer is to write nothing and name the matches in the way, not to save
 * the score and leave the bracket disagreeing with it.
 *
 * The fills themselves are ordinary: `planPropagation` re-derives every slot in
 * the tournament from the results, so running it after every save converges on
 * the same bracket whatever order the results arrive in.
 */
async function commit(
  context: CommitContext,
  matchId: string,
  expected: AtomicScoreExpected & { actualStartedAt: string | null },
  next: NextScore,
  forfeitSide?: 'a' | 'b',
): Promise<ScoreState> {
  const prospective = context.matches.map((entry) =>
    entry.id === matchId
      ? { ...entry, scoreA: next.scoreA, scoreB: next.scoreB, endScores: next.endScores, status: next.status }
      : entry,
  );

  const plan = planPropagation(context.stages, prospective, context.placementSeedsByStage);

  if (context.confirmationContext) {
    try {
      const verdict = await scoreConfirmationGuard(context.tournamentId, context.expectedRevision, matchId, prospective, context.confirmationContext, plan.blocked, { expected, next });
      if (verdict?.kind === 'error') return verdict.blocked ? { ...fail(verdict.message), blocked: verdict.blocked } : fail(verdict.message);
      if (verdict?.kind === 'confirm' && context.rankingConfirmed !== context.expectedRevision) {
        const { revision, groups, swaps, relabeled } = verdict;
        return { error: null, savedAt: null, confirm: { revision, groups, swaps, relabeled } };
      }
    } catch { return fail(GENERIC_ERROR); }
  }

  // U2: decided here from the same three conditions, not from the guard's
  // answer, so a save the guard let through is still bound to the revision
  // the dry run saw.
  const result = revisionBoundSave(context, matchId, forfeitSide)
    ? await correctMatchScoreAtRevision(context.tournamentId, context.expectedRevision, expected, next)
    : await commitForfeitScore(context.tournamentId, context.expectedRevision, expected, next, forfeitSide);

  if (!result.ok) {
    if (result.code === 'not_published') return fail(NOT_PUBLISHED_ERROR);
    if (result.code === 'court_disabled') return fail(COURT_DISABLED_ERROR, expected.status === 'done' && next.status === 'playing' ? result.code : undefined);
    if (result.code === 'unknown') return fail(UNKNOWN_SCORE_ERROR);
    if (result.code === 'advancement_tie') {
      const source = context.stages.find((stage) => stage.id === expected.stageId);
      const receiving = source === undefined ? undefined : context.stages.find((stage) =>
        stage.divisionId === source.divisionId && stage.stageOrder === source.stageOrder + 1);
      return fail(fullUnwindMessage(receiving?.format ?? null));
    }
    if (result.code === 'advancement_incomplete') {
      return fail(ADVANCEMENT_INCOMPLETE_ERROR);
    }
    if (result.code === 'blocked_dependency') {
      // SQL orders by `(stage_id, match_key)` and exposes at most eight refs.
      // Apply that exact closed-response boundary to the same-revision witness;
      // comparing the complete TS list would falsely reject every ninth blocker.
      const dbRefs = [...result.blocked].sort(compareBlockedRef);
      // The DB also derives submitted cross-stage advancement under its lock.
      // The local bracket witness covers same-stage feeds; receiving-stage refs
      // must name a recorded match in the same division after the source.
      const source = context.stages.find((stage) => stage.id === expected.stageId);
      const crossStageWitness = dbRefs.flatMap((ref) => {
        const stage = context.stages.find((entry) => entry.id === ref.stageId);
        const match = context.matches.find((entry) => entry.stageId === ref.stageId && entry.matchKey === ref.matchKey);
        if (source === undefined || stage === undefined || match === undefined
          || stage.divisionId !== source.divisionId || stage.stageOrder !== source.stageOrder + 1
          || (match.status === 'pending' && match.scoreA === null && match.scoreB === null
            && match.endScores === null && match.actualStartedAt == null)) return [];
        return [{ stageId: stage.id, matchId: match.id, matchKey: match.matchKey, stageName: stage.name, stageFormat: stage.format }];
      });
      const boundedWitness = [...plan.blocked, ...crossStageWitness]
        .sort(compareBlockedRef)
        .slice(0, BLOCKED_REF_LIMIT);
      if (parityRefs(dbRefs) !== parityRefs(boundedWitness)) {
        console.error('[scoring] DB/TS blocked dependency parity mismatch');
        return fail(MOVED_ERROR);
      }
      if (expected.status === 'done' && next.status === 'playing') return fail('後續場次已開始，無法復原，請用「更正」。', result.code);
      return fail(propagationBlockMessage(boundedWitness));
    }
    if (result.code === 'stale_revision' || result.code === 'stale_target') return fail(MOVED_ERROR);
    if (result.code === 'no_change') return fail(NO_SCORE_CHANGE_ERROR);
    if (result.code === 'unsupported_graph') return fail(SCORE_GRAPH_ERROR);
    return fail(GENERIC_ERROR);
  }

  // Everything downstream of a score: the standings, the bracket's advancement
  // and the schedule's status column.
  revalidateScoring(context.tournamentId);

  await sweepAfterWrite(context.tournamentId);
  return {
    error: null, savedAt: Date.now(), scoreRevision: result.revision,
    ...(expected.status === 'done' && next.status === 'playing' ? { reopenRevision: result.revision } : {}),
  };
}
