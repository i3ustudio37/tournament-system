'use server';

import { sweepAfterWrite } from '@/lib/teams/withdrawal-sweep';

/**
 * 主辦方調整 (#168 S1): remove a team from the advancement list and seat a
 * replacement, or take that back.
 *
 * An adjustment is a re-send of the advancement: the list is derived from the
 * results, the records are applied on top, and the RPC checks timing and the
 * list itself before it writes the records. Like every Server Action here it
 * starts with `requireUser()` and re-reads the tournament for that owner
 * (`loadAdvanceContext`). Everything in the form is untrusted: the team must be
 * on the derived list, and the replacement one of the legal candidates, however
 * the form was posted.
 *
 * The reason is stored by the RPC (owner-only audit table) and never logged.
 */

import {
  ADVANCEMENT_OVERRIDE_KINDS,
  ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH,
  type AdvancementOverrideKind,
} from '@/lib/stages/advancement-override-records';
import {
  overrideAdvancementAtomically,
  revertAdvancementOverrideAtomically,
} from '@/lib/stages/advancement-overrides';
import {
  applyAdvancementOverrides,
  replacementCandidates,
  resolveAdvancement,
  type AdvancementOverride,
} from '@/lib/stages/advance';
import { matchWriteError, type MatchWriteFailureCode } from '@/lib/stages/match-write-response';

import {
  fail,
  formPicks,
  loadAdvanceContext,
  picksForResend,
  planAdvancementWrite,
  revalidateAdvancement,
  type AdvanceState,
} from './advancement-core';
import { OVERRIDE_STARTED_ERROR, receivingStageStarted } from './override-model';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REASON_ERROR = `請填寫調整原因（1–${ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH} 字）。`;

function parseUuid(value: FormDataEntryValue | null): string | null {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

function parseKind(value: FormDataEntryValue | null): AdvancementOverrideKind | null {
  return (ADVANCEMENT_OVERRIDE_KINDS as readonly unknown[]).includes(value)
    ? (value as AdvancementOverrideKind)
    : null;
}

function parseReason(value: FormDataEntryValue | null): string | null {
  const reason = typeof value === 'string' ? value.trim() : '';

  return reason.length >= 1 && reason.length <= ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH ? reason : null;
}

/** The RPC checks timing again; its code gets the same words as the early check. */
function overrideWriteError(code: MatchWriteFailureCode): string {
  return code === 'blocked_dependency' ? OVERRIDE_STARTED_ERROR : matchWriteError(code, 'advance');
}

/**
 * Remove `teamId` from the list and seat `replacementTeamId` instead. When the
 * team already has a record this chooses another replacement for it.
 */
export async function recordAdvancementOverride(
  _previousState: AdvanceState,
  formData: FormData,
): Promise<AdvanceState> {
  const teamId = parseUuid(formData.get('teamId'));
  const replacementTeamId = parseUuid(formData.get('replacementTeamId'));
  const kind = parseKind(formData.get('kind'));
  const reason = parseReason(formData.get('reason'));

  const loaded = await loadAdvanceContext(formData);

  if (!loaded.ok) return fail(loaded.error);
  if (teamId === null || replacementTeamId === null) return fail('請選擇要調整的隊伍與替補隊伍。');
  if (kind === null) return fail('請選擇取消資格或棄賽。');
  if (reason === null) return fail(REASON_ERROR);

  const { ctx } = loaded;

  if (receivingStageStarted(ctx.matches, ctx.target.id)) return fail(OVERRIDE_STARTED_ERROR);

  const resolved = resolveAdvancement(ctx.plan, picksForResend(ctx, formPicks(formData)));

  if (!resolved.ok) return fail(resolved.error);

  // This team's own record, if any, is the one being replaced: look at the
  // list as it stands without it.
  const own = ctx.overrides.find((record) => record.teamId === teamId);
  const others = ctx.overrides.filter((record) => record.teamId !== teamId);
  const base = applyAdvancementOverrides(resolved, others, ctx.teamNames);

  if (!base.qualifiers.some((candidate) => candidate.teamId === teamId)) {
    return fail('無法調整，因為這支隊伍目前不在晉級名單上。請重新整理頁面。');
  }

  const legal = replacementCandidates({
    sourceStandings: ctx.sourceStandings,
    qualifiers: base.qualifiers,
    removedTeamId: teamId,
    overrides: others,
    fillerTeamIds: ctx.savedAdvancementSnapshot?.fillers.map((filler) => filler.teamId) ?? [],
    sameGroupOnly: (ctx.source.config.groupCount ?? 1) >= 2 &&
      (ctx.target.config.pairingRule === 'crossover-v1' || ctx.target.config.pairingRule === 'draw-v1'),
  });

  if (!legal.some((candidate) => candidate.teamId === replacementTeamId)) {
    return fail('這支隊伍不得作為替補。替補必須是本階段未晉級、尚未被調整的隊伍（分組晉級時須同組）。');
  }

  const record: AdvancementOverride = {
    stageId: ctx.source.id,
    teamId,
    kind,
    replacementTeamId,
    createdAt: new Date().toISOString(),
  };
  const all = [...others, record];
  const applied = applyAdvancementOverrides(resolved, all, ctx.teamNames);

  if (applied.blockedReason !== null) return fail(applied.blockedReason);

  // The record being replaced stays in the pairs: the saved draw holds ITS
  // replacement, and only the chain old → removed → new links the two.
  const write = planAdvancementWrite(ctx, applied, {
    overridePairs: [...(own === undefined ? [] : [own]), ...all]
      .map((entry) => ({ from: entry.teamId, to: entry.replacementTeamId })),
    removedTeamIds: all.map((entry) => entry.teamId),
  });

  if (!write.ok) return fail(write.error);

  const result = await overrideAdvancementAtomically({
    tournamentId: ctx.tournamentId,
    targetStageId: ctx.target.id,
    expectedRevision: ctx.expectedRevision,
    teamId,
    kind,
    replacementTeamId,
    reason,
    entries: write.payload.entries,
    fills: write.payload.fills,
    advancementSnapshot: write.snapshot,
  });

  if (!result.ok) return fail(overrideWriteError(result.code));

  revalidateAdvancement(ctx.tournamentId, ctx.divisionId);

  await sweepAfterWrite(ctx.tournamentId);
  return { error: null, savedAt: Date.now(), advanced: applied.order.length };
}

/** Take an adjustment back: the removed team returns to the list on its results. */
export async function revertAdvancementOverride(
  _previousState: AdvanceState,
  formData: FormData,
): Promise<AdvanceState> {
  const teamId = parseUuid(formData.get('teamId'));
  const reason = parseReason(formData.get('reason'));

  const loaded = await loadAdvanceContext(formData);

  if (!loaded.ok) return fail(loaded.error);
  if (teamId === null) return fail('請選擇要撤銷調整的隊伍。');
  if (reason === null) return fail(REASON_ERROR);

  const { ctx } = loaded;

  if (receivingStageStarted(ctx.matches, ctx.target.id)) return fail(OVERRIDE_STARTED_ERROR);

  const own = ctx.overrides.find((record) => record.teamId === teamId);

  if (own === undefined) return fail('找不到這筆調整紀錄，請重新整理頁面。');

  // Undo with every record, the one being reverted included: the list the
  // receiving stage holds was written with all of them applied.
  const resolved = resolveAdvancement(ctx.plan, picksForResend(ctx, formPicks(formData)));

  if (!resolved.ok) return fail(resolved.error);

  const others = ctx.overrides.filter((record) => record.teamId !== teamId);
  const applied = applyAdvancementOverrides(resolved, others, ctx.teamNames);

  if (applied.blockedReason !== null) return fail(applied.blockedReason);

  // The reverted pair stays in the pairs so the saved draw can swap back.
  const write = planAdvancementWrite(ctx, applied, {
    overridePairs: ctx.overrides.map((entry) => ({ from: entry.teamId, to: entry.replacementTeamId })),
    removedTeamIds: others.map((entry) => entry.teamId),
  });

  if (!write.ok) return fail(write.error);

  const result = await revertAdvancementOverrideAtomically({
    tournamentId: ctx.tournamentId,
    targetStageId: ctx.target.id,
    expectedRevision: ctx.expectedRevision,
    teamId,
    reason,
    entries: write.payload.entries,
    fills: write.payload.fills,
    advancementSnapshot: write.snapshot,
  });

  if (!result.ok) return fail(overrideWriteError(result.code));

  revalidateAdvancement(ctx.tournamentId, ctx.divisionId);

  await sweepAfterWrite(ctx.tournamentId);
  return { error: null, savedAt: Date.now(), advanced: applied.order.length };
}
