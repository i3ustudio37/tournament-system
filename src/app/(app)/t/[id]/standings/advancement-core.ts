import { createHash } from 'node:crypto';
import { reseatWithdrawnSnapshot, type SeatReuseResult } from '@/lib/stages/reseat-withdrawn';
import type { SeatReusePreview } from '@/lib/board/advancement-preview';
import { listManualRankings } from '@/lib/stages/manual-rankings';
import { listGroupConfirmations } from '@/lib/stages/group-confirmations';
import { confirmationRequirement } from '@/lib/stages/group-confirmation';
/**
 * The read → derive → plan half of sending qualifiers into the next stage,
 * shared by the three paths that write it: the plain advancement, a director
 * adjustment (#168) and its revert. Not a `'use server'` file: the Server
 * Actions in `./actions` and `./override-actions` import it.
 *
 * Every path goes through `loadAdvanceContext`, which does what each action did
 * on its own before: `requireUser()`, the tournament re-read for this owner, the
 * division checked against it, and the schedule revision read before and after
 * the snapshot so a concurrent write is a refusal rather than a stale plan.
 */

import { revalidatePath } from 'next/cache';
import type { DrawRng } from '@/lib/engine';

import { parseDivisionId } from '@/lib/divisions/routing';
import {
  calculateAdvancementFillers,
  planNextStageDraw,
  type AdvancementCandidate,
  type AdvancementDrawSnapshot,
  type AdvancementOverride,
  type AdvancementPlan,
} from '@/lib/stages/advance';
import { buildAdvancementPayload } from '@/lib/stages/advancement-payload';
import { listAdvancementOverrides } from '@/lib/stages/advancement-overrides';
import { parseStageId } from '@/lib/stages/config';
import { cryptoRng } from '@/lib/stages/draw.server';
import { stageEntryRowsHaveExactScope } from '@/lib/stages/entry-scope';
import { sourceCountsInput } from '@/lib/stages/group-advance-counts';
import { matchWriteError } from '@/lib/stages/match-write-response';
import {
  placementSeedsForStageData,
  planStagePropagation,
  propagationBlockMessage,
} from '@/lib/stages/propagate';
import {
  listMatchesForDivision,
  listStageEntriesForDivision,
  listStagesForDivision,
  readCurrentAdvancementSnapshot,
  readWithdrawnAdvancementSnapshot,
  readScheduleRevision,
} from '@/lib/stages/repository';
import type { CandidateCompare } from '@/lib/stages/cross-group';
import type { TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import type { StageRecord } from '@/lib/stages/types';
import { requireUser } from '@/lib/supabase/auth';
import {
  getTournamentDetail,
  listDivisionTargets,
  listTeamsForDivision,
} from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

import { reverseOverrides } from './override-model';
import { sourceAdvancement } from './source-advancement';

export const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
export const GENERIC_ERROR = '無法儲存，請稍後再試。';

export interface AdvanceState {
  error: string | null;
  savedAt: number | null;
  /** How many teams were sent through, for the confirmation line. */
  advanced: number;
}

export function fail(error: string): AdvanceState {
  return { error, savedAt: null, advanced: 0 };
}

export interface AdvanceContext {
  userId: string;
  tournamentId: string;
  divisionId: string;
  source: StageRecord;
  target: StageRecord;
  teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  matches: Awaited<ReturnType<typeof listMatchesForDivision>>;
  entries: Awaited<ReturnType<typeof listStageEntriesForDivision>>;
  expectedRevision: number;
  plan: AdvancementPlan;
  sourceStandings: AdvancementCandidate[];
  sourceCompare: CandidateCompare | undefined;
  /** The source stage's adjustment records, oldest first. */
  overrides: AdvancementOverride[];
  /** The receiving stage's current draw, if one was saved. */
  savedAdvancementSnapshot: AdvancementDrawSnapshot | null;
  withdrawnAdvancementSnapshot: Awaited<ReturnType<typeof readWithdrawnAdvancementSnapshot>>;
  teamNames: Map<string, string>;
}

/** `formData` names the SOURCE stage (`stageId`), as the advancement form always has. */
export async function loadAdvanceContext(
  formData: FormData,
): Promise<{ ok: true; ctx: AdvanceContext } | { ok: false; error: string }> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));
  const stageId = parseStageId(formData.get('stageId'));

  if (tournamentId === null || divisionId === null) return { ok: false, error: NOT_FOUND_ERROR };
  if (stageId === null) return { ok: false, error: GENERIC_ERROR };

  const detail = await getTournamentDetail(tournamentId, user.id);

  if (detail === null) return { ok: false, error: NOT_FOUND_ERROR };

  // The division id is untrusted form data. Re-read its tournament membership
  // before any division-scoped derivation or write.
  const divisions = await listDivisionTargets(detail.id);
  const division = divisions.find((entry) => entry.id === divisionId);

  if (division === undefined) return { ok: false, error: NOT_FOUND_ERROR };

  let expectedRevision: number;
  let stages: Awaited<ReturnType<typeof listStagesForDivision>>;
  let teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  let matches: Awaited<ReturnType<typeof listMatchesForDivision>>;
  let entries: Awaited<ReturnType<typeof listStageEntriesForDivision>>;
  let tieResolutions: TieResolutionRecord[];
  let manualRankings: Awaited<ReturnType<typeof listManualRankings>>;
  try {
    expectedRevision = await readScheduleRevision(detail.id);
    [stages, teams, matches, entries, tieResolutions, manualRankings] = await Promise.all([
      listStagesForDivision(detail.id, division.id),
      listTeamsForDivision(detail.id, division.id),
      listMatchesForDivision(detail.id, division.id),
      listStageEntriesForDivision(detail.id, division.id),
      // #19: recorded play-offs order ties, so they are part of the snapshot.
      listTieResolutions(detail.id),
      listManualRankings(detail.id),
    ]);
    if (await readScheduleRevision(detail.id) !== expectedRevision) {
      return { ok: false, error: matchWriteError('stale_revision', 'advance') };
    }
  } catch (error) {
    console.error('[standings] advancement snapshot failed:', error);
    return { ok: false, error: GENERIC_ERROR };
  }

  const ordered = [...stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const index = ordered.findIndex((stage) => stage.id === stageId);

  if (index === -1) return { ok: false, error: '找不到這個賽制階段，請重新整理頁面。' };

  const source = ordered[index];
  const target = ordered[index + 1];

  if (target === undefined) {
    return { ok: false, error: `「${source.name}」後面沒有其他階段了，沒有隊伍要晉級。` };
  }

  const { plan, sourceStandings, sourceCompare } = sourceAdvancement(source, matches, entries, teams, tieResolutions, manualRankings);

  let withdrawnAdvancementSnapshot: AdvanceContext['withdrawnAdvancementSnapshot'] = null;
  let savedAdvancementSnapshot: AdvancementDrawSnapshot | null;
  let overrides: AdvancementOverride[];
  let groupConfirmations: Awaited<ReturnType<typeof listGroupConfirmations>>;
  try {
    // #168: the adjustment records are part of the same revision-guarded
    // snapshot; deriving the list without them would bring a removed team back.
    [savedAdvancementSnapshot, overrides, groupConfirmations] = await Promise.all([
      readCurrentAdvancementSnapshot(detail.id, target.id),
      listAdvancementOverrides(detail.id, [source.id]),
      listGroupConfirmations(detail.id),
    ]);
    if (savedAdvancementSnapshot === null) {
      withdrawnAdvancementSnapshot = await readWithdrawnAdvancementSnapshot(detail.id, target.id);
    }
    if (await readScheduleRevision(detail.id) !== expectedRevision) {
      return { ok: false, error: matchWriteError('stale_revision', 'advance') };
    }
  } catch (error) {
    console.error('[standings] current advancement snapshot failed:', error);
    return { ok: false, error: GENERIC_ERROR };
  }

  const confirmationError = confirmationRequirement(source, { stages, matches, entries, teams, tieResolutions, groupConfirmations, manualRankings });
  if (confirmationError) return { ok: false, error: confirmationError };

  return {
    ok: true,
    ctx: {
      userId: user.id,
      tournamentId: detail.id,
      divisionId: division.id,
      source,
      target,
      teams,
      matches,
      entries,
      expectedRevision,
      plan,
      sourceStandings,
      sourceCompare,
      overrides,
      savedAdvancementSnapshot,
      withdrawnAdvancementSnapshot,
      teamNames: new Map(teams.map((team) => [team.id, team.name])),
    },
  };
}

/** The `pick` fields of the form: the director's choice for the open places. */
export function formPicks(formData: FormData): string[] {
  return formData
    .getAll('pick')
    .flatMap((value) => (typeof value === 'string' && value.length > 0 ? [value] : []));
}

/**
 * The picks for a re-send. Once the receiving stage holds the list, it is the
 * truth: undo the adjustment records on it and keep the contenders. Before
 * that, the form's own picks.
 */
export function picksForResend(ctx: AdvanceContext, fromForm: readonly string[]): string[] {
  const advanced = ctx.entries
    .filter((entry) => entry.stageId === ctx.target.id)
    .map((entry) => entry.teamId);
  if (advanced.length === 0) return [...fromForm];

  const reversed = reverseOverrides(
    advanced,
    ctx.overrides,
    [...ctx.plan.qualified, ...ctx.plan.contenders].map((candidate) => candidate.teamId),
  );
  const contenders = new Set(ctx.plan.contenders.map((candidate) => candidate.teamId));
  return reversed.filter((teamId) => contenders.has(teamId));
}

export type SeatReusePlan = SeatReuseResult & { seatPlanKey: string };

/** Shared by submit and both previews; `list` already includes #168 adjustments and picks. */
export function planSeatReuse(
  ctx: AdvanceContext,
  list: { qualifiers: readonly AdvancementCandidate[] },
): SeatReusePlan {
  const withdrawn = ctx.withdrawnAdvancementSnapshot;
  let result: SeatReuseResult = { kind: 'none' };
  if (ctx.savedAdvancementSnapshot === null && withdrawn) {
    const groupCount = ctx.source.config.groupCount ?? 1;
    let expectedFillers: AdvancementDrawSnapshot['fillers'] | 'needs-random' = [];
    let fillerFailure = false;
    if (ctx.target.config.byeRule === 'fill-best-next') {
      let random = false;
      try {
        expectedFillers = calculateAdvancementFillers(ctx.sourceStandings, list.qualifiers,
          groupCount, () => { random = true; return 0.5; }, ctx.sourceCompare,
          ctx.overrides.map((record) => record.teamId));
        if (random) expectedFillers = 'needs-random';
      } catch {
        fillerFailure = true;
      }
    }
    result = reseatWithdrawnSnapshot({ withdrawn: withdrawn.snapshot, qualifiers: list.qualifiers,
      expectedFillers, pairingRule: ctx.target.config.pairingRule,
      byeRule: ctx.target.config.byeRule, groupCount });
    if (fillerFailure && result.kind !== 'none') result = { kind: 'blocked', reason: 'filler' };
  }
  const seatPlanKey = createHash('sha256').update(JSON.stringify([
    result.kind, result.kind === 'blocked' ? result.reason : null,
    result.kind === 'reuse' ? [...result.swaps].sort((a, b) => a.seed - b.seed)
      .map((swap) => `${swap.outTeamId}:${swap.inTeamId}`) : [],
    withdrawn?.version ?? null,
  ])).digest('hex');
  return { ...result, seatPlanKey };
}

/** Only names and the opaque confirmation key cross the Server Action boundary. */
export function seatReusePreview(ctx: AdvanceContext, result: SeatReusePlan): SeatReusePreview {
  const swaps: SeatReusePreview['swaps'] = [];
  if (result.kind === 'reuse') {
    for (const swap of result.swaps) {
      const outTeam = ctx.teamNames.get(swap.outTeamId);
      const inTeam = ctx.teamNames.get(swap.inTeamId);
      if (!outTeam || !inTeam) return { error: GENERIC_ERROR, kind: 'none', reason: null, swaps: [], seatPlanKey: null };
      swaps.push({ outTeam, inTeam });
    }
  }
  return { error: null, kind: result.kind,
    reason: result.kind === 'blocked' ? result.reason : null, swaps, seatPlanKey: result.seatPlanKey };
}

export type AdvancementWritePlan =
  | {
    ok: true;
    targetScope: { tournamentId: string; divisionId: string; stageId: string };
    payload: ReturnType<typeof buildAdvancementPayload>;
    snapshot: AdvancementDrawSnapshot | null;
  }
  | { ok: false; error: string };

/**
 * Draw (or rewrite the saved draw), check the planned rows against this
 * division, follow any walkover a filled first round decides, and shape the RPC
 * payload. Nothing is written here.
 */
export function planAdvancementWrite(
  ctx: AdvanceContext,
  list: { order: readonly string[]; qualifiers: readonly AdvancementCandidate[] },
  adjustments: {
    overridePairs: ReadonlyArray<{ from: string; to: string }>;
    removedTeamIds: readonly string[];
  },
  rng: DrawRng = cryptoRng(),
  savedAdvancementSnapshot: AdvancementDrawSnapshot | null = ctx.savedAdvancementSnapshot,
): AdvancementWritePlan {
  const { source, target, matches, teams } = ctx;

  const draw = planNextStageDraw({
    tournamentId: ctx.tournamentId,
    stage: target,
    matches,
    order: list.order,
    qualifiers: list.qualifiers,
    sourceGroupCount: source.config.groupCount ?? 1,
    ...sourceCountsInput(source),
    sourceStandings: ctx.sourceStandings,
    sourceCompare: ctx.sourceCompare,
    rng,
    savedAdvancementSnapshot,
    overridePairs: adjustments.overridePairs,
    removedTeamIds: adjustments.removedTeamIds,
    teamNames: ctx.teamNames,
  });

  if (!draw.ok) return { ok: false, error: draw.error };

  const targetScope = {
    tournamentId: ctx.tournamentId,
    divisionId: ctx.divisionId,
    stageId: target.id,
  };

  // A planning regression must stop before the RPC replaces the target entries.
  if (!stageEntryRowsHaveExactScope(targetScope, draw.value.entryRows)) {
    return { ok: false, error: GENERIC_ERROR };
  }

  /*
   * A first round that contains a walkover is decided the moment it is filled —
   * nobody plays it — so the same propagation that follows a score has to follow
   * this. Otherwise a qualifier who drew a bye sits in a bracket that has already
   * moved on without them.
   */
  const applied = new Map(draw.value.fills.map((fill) => [fill.matchId, fill]));
  const nextMatches = matches.map((match) => {
    const fill = applied.get(match.id);

    return fill === undefined
      ? match
      : { ...match, teamAId: fill.teamAId, teamBId: fill.teamBId };
  });

  const targetPlacementSeeds = placementSeedsForStageData(
    draw.value.entryRows.map((entry) => ({
      stageId: target.id,
      teamId: entry.team_id,
      seedInStage: entry.seed_in_stage ?? null,
    })),
    teams,
  ).get(target.id) ?? [];
  const propagation = planStagePropagation(target, nextMatches, targetPlacementSeeds);

  if (propagation.blocked.length > 0) {
    return { ok: false, error: propagationBlockMessage(propagation.blocked) };
  }

  return {
    ok: true,
    targetScope,
    payload: buildAdvancementPayload(draw.value.entryRows, draw.value.fills, propagation.updates),
    snapshot: draw.value.advancementSnapshot ?? null,
  };
}

export function revalidateAdvancement(tournamentId: string, divisionId: string): void {
  for (const path of ['standings', 'bracket', 'stages']) {
    revalidatePath(`/t/${tournamentId}/d/${divisionId}/${path}`);
    revalidatePath(`/t/${tournamentId}/${path}`);
  }

  for (const path of ['schedule']) {
    revalidatePath(`/t/${tournamentId}/${path}`);
  }
}
