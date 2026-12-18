'use server';

import { listManualRankings } from '@/lib/stages/manual-rankings';

import { sweepAfterWrite } from '@/lib/teams/withdrawal-sweep';

/**
 * Sending the qualifiers into the next stage — the only write this page performs.
 *
 * Like every other Server Action in this app it calls `requireUser()`, re-reads
 * the tournament through `getTournamentDetail(id, user.id)`, and confirms the
 * selected division belongs to that tournament before reading its rows. The
 * repository asks about ownership again, and RLS a third time. A Server Action
 * is a public HTTP endpoint reachable with any payload whatever the page renders.
 *
 * The next stage's matches already exist with their keys, courts and times.
 * Configured advancement pairing fills those rows and persists its draw snapshot
 * in the same RPC transaction.
 *
 * **It does not award a contested place.** Where `advanceCount` does not divide
 * between the groups, or where a tie survives every tiebreaker, the remaining
 * places arrive here as a list of team ids the director selected — and every one
 * of them is checked against the contenders `planAdvancement` computed, because
 * a payload can say anything.
 */

import { parseDivisionId } from '@/lib/divisions/routing';
import {
  applyAdvancementOverrides,
  planNextStageDraw,
  resolveAdvancement,
} from '@/lib/stages/advance';
import { buildAdvancementPayload } from '@/lib/stages/advancement-payload';
import { listAdvancementOverrides } from '@/lib/stages/advancement-overrides';
import { parseStageId } from '@/lib/stages/config';
import { cryptoRng } from '@/lib/stages/draw.server';
import { sourceCountsInput } from '@/lib/stages/group-advance-counts';
import { stageEntryRowsHaveExactScope } from '@/lib/stages/entry-scope';
import { matchWriteError } from '@/lib/stages/match-write-response';
import {
  applyAdvancementAtomically,
  listMatchesForDivision,
  listStageEntriesForDivision,
  listStagesForDivision,
  readCurrentAdvancementSnapshot,
  readScheduleRevision,
  redrawAdvancementAtomically,
  withdrawAdvancementAtomically,
  type WithdrawAdvancementFailureCode,
  type RedrawStageFailureCode,
} from '@/lib/stages/repository';
import type { TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import { requireUser } from '@/lib/supabase/auth';
import {
  getTournamentDetail,
  listDivisionTargets,
  listTeamsForDivision,
} from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

import {
  GENERIC_ERROR,
  NOT_FOUND_ERROR,
  fail,
  formPicks,
  loadAdvanceContext,
  planAdvancementWrite,
  planSeatReuse,
  seatReusePreview,
  revalidateAdvancement,
  type AdvanceState,
} from './advancement-core';
import { reverseOverrides } from './override-model';
import { sourceAdvancement } from './source-advancement';

export type { AdvanceState } from './advancement-core';

/**
 * #168: removed teams are never on the list. Once the director's adjustments
 * (recorded by `./override-actions`) exist, every send applies them on top of
 * the results, so a score fix cannot bring a disqualified team back.
 */
export async function advanceToNextStage(
  _previousState: AdvanceState,
  formData: FormData,
): Promise<AdvanceState> {
  const loaded = await loadAdvanceContext(formData);

  if (!loaded.ok) return fail(loaded.error);

  const { ctx } = loaded;
  const resolved = resolveAdvancement(ctx.plan, formPicks(formData));

  if (!resolved.ok) return fail(resolved.error);

  const applied = applyAdvancementOverrides(resolved, ctx.overrides, ctx.teamNames);

  if (applied.blockedReason !== null) return fail(applied.blockedReason);

  const seats = planSeatReuse(ctx, applied);
  const seatMode = formData.get('seatMode');
  const seatPlanKey = formData.get('seatPlanKey');
  if (seats.kind === 'none'
    ? seatMode !== null
    : seatPlanKey !== seats.seatPlanKey ||
      (seatMode !== 'redraw' && !(seatMode === 'reuse' && seats.kind === 'reuse'))) {
    return fail(matchWriteError('stale_revision', 'advance'));
  }
  const write = planAdvancementWrite(ctx, applied, {
    overridePairs: ctx.overrides.map((record) => ({ from: record.teamId, to: record.replacementTeamId })),
    removedTeamIds: ctx.overrides.map((record) => record.teamId),
  }, undefined, seats.kind === 'reuse' && seatMode === 'reuse' ? seats.snapshot : ctx.savedAdvancementSnapshot);

  if (!write.ok) return fail(write.error);

  const result = await applyAdvancementAtomically(
    write.targetScope,
    ctx.userId,
    ctx.expectedRevision,
    write.payload.entries,
    write.payload.fills,
    write.snapshot,
  );

  if (!result.ok) return fail(matchWriteError(result.code, 'advance'));

  revalidateAdvancement(ctx.tournamentId, ctx.divisionId);

  await sweepAfterWrite(ctx.tournamentId);
  return { error: null, savedAt: Date.now(), advanced: applied.order.length };
}

/** Read-only confirmation using the same picks and adjustment records as submit. */
export async function previewSeatReuse(formData: FormData) {
  const loaded = await loadAdvanceContext(formData);
  const failure = (error: string) => ({ error, kind: 'none' as const,
    reason: null, swaps: [], seatPlanKey: null });
  if (!loaded.ok) return failure(loaded.error);
  const { ctx } = loaded;
  const resolved = resolveAdvancement(ctx.plan, formPicks(formData));
  if (!resolved.ok) return failure(resolved.error);
  const applied = applyAdvancementOverrides(resolved, ctx.overrides, ctx.teamNames);
  if (applied.blockedReason !== null) return failure(applied.blockedReason);
  return seatReusePreview(ctx, planSeatReuse(ctx, applied));
}

function withdrawalFailure(code: WithdrawAdvancementFailureCode): string {
  switch (code) {
    case 'not_found': return NOT_FOUND_ERROR;
    case 'stale_revision': return matchWriteError(code, 'advance');
    case 'not_submitted': return '這個階段尚未送出晉級名單，無法撤回。';
    case 'already_started': return '後續階段已有比賽開打，無法撤回晉級。';
    default: return GENERIC_ERROR;
  }
}

/** The CAS token is the hidden field from the rendered standings snapshot. */
export async function withdrawAdvancement(
  _previousState: AdvanceState,
  formData: FormData,
): Promise<AdvanceState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));
  const stageId = parseStageId(formData.get('stageId'));
  if (tournamentId === null || divisionId === null || stageId === null) return fail(NOT_FOUND_ERROR);
  const rawRevision = formData.get('schedule_revision');
  if (typeof rawRevision !== 'string' || !/^\d+$/.test(rawRevision)) return fail(GENERIC_ERROR);
  const expectedRevision = Number(rawRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision >= Number.MAX_SAFE_INTEGER) {
    return fail(GENERIC_ERROR);
  }
  const detail = await getTournamentDetail(tournamentId, user.id);
  if (detail === null) return fail(NOT_FOUND_ERROR);
  const divisions = await listDivisionTargets(detail.id);
  if (!divisions.some((division) => division.id === divisionId)) return fail(NOT_FOUND_ERROR);
  try {
    const stages = await listStagesForDivision(detail.id, divisionId);
    if (!stages.some((stage) => stage.id === stageId)) return fail(NOT_FOUND_ERROR);
    const result = await withdrawAdvancementAtomically(
      { tournamentId, divisionId, stageId }, user.id, expectedRevision,
    );
    if (!result.ok) return fail(withdrawalFailure(result.code));
  } catch (error) {
    console.error('[standings] advancement withdrawal failed:', error);
    return fail(GENERIC_ERROR);
  }
  revalidateAdvancement(tournamentId, divisionId);
  return { error: null, savedAt: Date.now(), advanced: 0 };
}

function redrawFailure(code: RedrawStageFailureCode): string {
  switch (code) {
    case 'not_found': return NOT_FOUND_ERROR;
    case 'stale_revision': return matchWriteError('stale_revision', 'advance');
    case 'tournament_published': return '無法重新抽籤，因為賽事已發布。';
    case 'invalid_reason': return '請填寫重新抽籤原因（1–200 字）。';
    case 'affected_results': return '無法重新抽籤，因為接收階段已有進行中或已完成的比賽。';
    case 'draw_not_found': return '這個階段尚未有可重新抽籤的晉級快照。';
    case 'version_exhausted': return '抽籤版本已達上限，請聯絡管理員。';
    default: return GENERIC_ERROR;
  }
}

/** Published advancement redraw; only the receiving stage's first round changes. */
export async function redrawAdvancement(
  _previousState: AdvanceState,
  formData: FormData,
): Promise<AdvanceState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));
  const stageId = parseStageId(formData.get('stageId'));
  const rawReason = formData.get('reason');
  const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (tournamentId === null || divisionId === null || stageId === null) return fail(NOT_FOUND_ERROR);
  if (reason.length < 1 || reason.length > 200) return fail(redrawFailure('invalid_reason'));
  const detail = await getTournamentDetail(tournamentId, user.id);
  if (detail === null) return fail(NOT_FOUND_ERROR);
  const divisions = await listDivisionTargets(detail.id);
  const division = divisions.find((entry) => entry.id === divisionId);
  if (division === undefined) return fail(NOT_FOUND_ERROR);

  let expectedRevision: number;
  let stages: Awaited<ReturnType<typeof listStagesForDivision>>;
  let teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  let matches: Awaited<ReturnType<typeof listMatchesForDivision>>;
  let entries: Awaited<ReturnType<typeof listStageEntriesForDivision>>;
  try {
    expectedRevision = await readScheduleRevision(detail.id);
    [stages, teams, matches, entries] = await Promise.all([
      listStagesForDivision(detail.id, division.id),
      listTeamsForDivision(detail.id, division.id),
      listMatchesForDivision(detail.id, division.id),
      listStageEntriesForDivision(detail.id, division.id),
    ]);
    if (await readScheduleRevision(detail.id) !== expectedRevision) {
      return fail(redrawFailure('stale_revision'));
    }
  } catch (error) {
    console.error('[standings] advancement redraw snapshot failed:', error);
    return fail(GENERIC_ERROR);
  }

  const ordered = [...stages].sort((a, b) => a.stageOrder - b.stageOrder);
  const targetIndex = ordered.findIndex((stage) => stage.id === stageId);
  if (targetIndex < 0) return fail(NOT_FOUND_ERROR);
  if (targetIndex === 0) return fail(redrawFailure('tournament_published'));
  const source = ordered[targetIndex - 1];
  const target = ordered[targetIndex];
  let savedSnapshot: Awaited<ReturnType<typeof readCurrentAdvancementSnapshot>>;
  let tieResolutions: TieResolutionRecord[];
  let manualRankings: Awaited<ReturnType<typeof listManualRankings>>;
  let overrides: Awaited<ReturnType<typeof listAdvancementOverrides>>;
  try {
    [savedSnapshot, tieResolutions, manualRankings, overrides] = await Promise.all([
      readCurrentAdvancementSnapshot(detail.id, target.id),
      listTieResolutions(detail.id, [source.id]),
      listManualRankings(detail.id),
      // #168: the saved draw already has the replacements in it.
      listAdvancementOverrides(detail.id, [source.id]),
    ]);
    if (await readScheduleRevision(detail.id) !== expectedRevision) {
      return fail(redrawFailure('stale_revision'));
    }
  } catch (error) {
    console.error('[standings] current advancement snapshot failed:', error);
    return fail(GENERIC_ERROR);
  }
  if (savedSnapshot === null) return fail(redrawFailure('draw_not_found'));
  if (target.config.pairingRule !== 'draw-v1' ||
      (source.format !== 'round_robin' && source.format !== 'group_double_elim') ||
      (target.format !== 'single_elim' && target.format !== 'double_elim')) {
    return fail(GENERIC_ERROR);
  }
  if (matches.some((match) => match.stageId === target.id &&
      (match.status !== 'pending' || match.scoreA !== null || match.scoreB !== null))) {
    return fail(redrawFailure('affected_results'));
  }

  const { plan, sourceStandings, sourceCompare } = sourceAdvancement(source, matches, entries, teams, tieResolutions, manualRankings);
  const teamNames = new Map(teams.map((team) => [team.id, team.name]));
  const autoIds = new Set(plan.qualified.map((candidate) => candidate.teamId));
  // The saved draw holds the replacements: put the removed teams back before
  // asking which places the director picked, then apply the records again.
  const picks = reverseOverrides(
    savedSnapshot.qualified.map((candidate) => candidate.teamId),
    overrides,
    [...plan.qualified, ...plan.contenders].map((candidate) => candidate.teamId),
  ).filter((teamId) => !autoIds.has(teamId));
  const resolved = resolveAdvancement(plan, picks);
  if (!resolved.ok) return fail(resolved.error);
  const applied = applyAdvancementOverrides(resolved, overrides, teamNames);
  if (applied.blockedReason !== null) return fail(applied.blockedReason);
  const currentQualified = new Map(savedSnapshot.qualified.map((candidate) =>
    [candidate.teamId, `${candidate.group}:${candidate.rank}`]));
  if (applied.qualifiers.length !== currentQualified.size || applied.qualifiers.some((candidate) =>
    currentQualified.get(candidate.teamId) !== `${candidate.group}:${candidate.rank}`)) {
    return fail('來源晉級名單或名次已變更，請先重新執行晉級。');
  }

  const draw = planNextStageDraw({
    tournamentId: detail.id,
    stage: target,
    matches,
    order: applied.order,
    qualifiers: applied.qualifiers,
    sourceGroupCount: source.config.groupCount ?? 1,
    ...sourceCountsInput(source),
    sourceStandings,
    sourceCompare,
    rng: cryptoRng(),
    removedTeamIds: overrides.map((record) => record.teamId),
    teamNames,
  });
  if (!draw.ok) return fail(draw.error);
  const snapshot = draw.value.advancementSnapshot;
  const targetScope = { tournamentId: detail.id, divisionId: division.id, stageId: target.id };
  if (snapshot === undefined || !stageEntryRowsHaveExactScope(targetScope, draw.value.entryRows)) {
    return fail(GENERIC_ERROR);
  }
  const firstRoundByKey = new Map(matches.filter((match) => match.stageId === target.id)
    .map((match) => [match.matchKey, match]));
  const firstRoundFills = snapshot.firstRound.map((slot) => {
    const match = firstRoundByKey.get(slot.matchKey);
    return match === undefined ? null : {
      match_id: match.id, team_a_id: slot.teamAId, team_b_id: slot.teamBId,
    };
  });
  if (firstRoundFills.length === 0 || firstRoundFills.some((fill) => fill === null)) {
    return fail(GENERIC_ERROR);
  }
  const payload = buildAdvancementPayload(draw.value.entryRows, [], []);
  const result = await redrawAdvancementAtomically(
    targetScope, user.id, expectedRevision, reason, payload.entries,
    firstRoundFills.filter((fill) => fill !== null), snapshot,
  );
  if (!result.ok) return fail(redrawFailure(result.code));
  revalidateAdvancement(detail.id, division.id);
  await sweepAfterWrite(detail.id);
  return { error: null, savedAt: Date.now(), advanced: snapshot.qualified.length };
}
