'use server';

import { sweepAfterWrite } from '@/lib/teams/withdrawal-sweep';

/**
 * Stage configuration and schedule generation — every write this page performs.
 *
 * Each action calls `requireUser()` and then re-reads the tournament through
 * `getTournamentDetail(id, user.id)`. A Server Action is a public HTTP endpoint
 * reachable with any payload whatever the page around it renders, and
 * `src/proxy.ts` only refreshes the session — it decides nothing. The guard,
 * the explicit `tournament_id` filters inside the repository, and the RLS
 * policies are three independent layers, and each is written as though the
 * other two were absent.
 *
 * Nothing here trusts the config the browser sends *or* the config already in
 * the database. Both go through `src/lib/stages/config.ts` before they reach
 * the engine, because `stages.config` is a `jsonb` column with no constraint
 * and the tournament around a stage moves after it is written — teams are
 * deleted, stages are reordered, and a stage that was last stops being last.
 */

import { revalidatePath } from 'next/cache';
import { readCycleCountField } from './stage-cycle-field';

import { readEventSchedule, readSchedulePolicy } from '@/lib/divisions/repository';
import {
  divisionBracketPath,
  divisionStagesPath,
  divisionStandingsPath,
  parseDivisionId,
} from '@/lib/divisions/routing';
import {
  isSnapshotProducedBySwaps,
  type DrawSnapshot,
  type StageConfig,
  type StageFormat,
  type Team,
} from '@/lib/engine';
import {
  carryPairingRules,
  rankingKeysFor,
  parseStageId,
  keepUnsetLegacySwissRule,
  withNewSwissRanking,
  validateStageInput,
  validateStageConfig,
  type StageContext,
} from '@/lib/stages/config';
import { drawRequestedSnapshot, generateTournamentSchedule, type DivisionUnplacedDiagnostic } from '@/lib/stages/generate';
import {
  planDivisionBatch,
  RETAINED_NO_YIELD_NOTE,
  STALE_DRAW_REDRAWN_WARNING,
} from '@/lib/stages/division-batch';
import { parseBatchMode } from '@/lib/stages/generation-status';
import { assignScheduleV2Numbers, type ScheduleEditMatch } from '@/lib/stages/locked-placement';
import { assessManualSchedule, describeActiveCourtOverlap, findRetainedCourtOverlap, matchRef, type ScheduleConfirmation } from '@/lib/stages/schedule';
import { projectedMatch, projectStageByes } from '@/lib/stages/locked-placement';
import { toRetainedMatches } from '@/lib/stages/retained-matches';
import {
  buildStagePlanPreview,
  findLegacyTwoTeamDoubleEliminationStageIds,
  parseStagePlanDraft,
  type StagePlanErrorField,
  type StagePlanItem,
  type StagePlanDraft,
} from '@/lib/stages/stage-plan';
import {
  changeStageStructureAtomically,
  clearStageDrawAtomically,
  deleteStage,
  insertStage,
  listCurrentDrawSnapshots,
  listCurrentDrawRecords,
  drawSnapshotsEqual,
  listScoredMatches,
  listMatchesForDivision,
  listStageEntriesForDivision,
  listStages,
  listStagesForDivision,
  moveStage,
  persistDivisionSchedulesAtomically,
  persistSwissRoundAtomically,
  persistTournamentScheduleAtomically,
  previewStageStructureChange as previewStageStructureChangeInRepository,
  readScheduleRevision,
  readDrawSnapshot,
  redrawStageAtomically,
  replaceDivisionStagePlanAtomically,
  saveStageDrawAtomically,
  STAGE_DRAW_DETAIL_MAX_LENGTH,
  stageDrawFailureMessage,
  STAGE_GRAPH_LOCKED_ERROR,
  type StageStructurePreviewResult,
  updateStage,
  withdrawSwissRoundAtomically,
  type RedrawStageFailureCode,
} from '@/lib/stages/repository';
import { EVENT_STARTED_MESSAGE } from '@/lib/stages/stage-structure-messages';
import {
  decideEditStageDraw,
  drawStageSnapshot,
  isStageSetupDrawable,
  planStageOrderDrawClear,
  STAGE_DRAW_CLEAR_NOTICE,
} from '@/lib/stages/setup-draw';
import {
  hasRecordedStageResult,
  isStageAvailableForManualAdjustment,
} from '@/lib/stages/manual-adjustment';
import { isSwissReservation, planSwissNextRound, SWISS_WITHDRAWAL_READ_ERROR, swissStageField, swissWithdrawMessage } from '@/lib/stages/swiss';
import { parseExpectedRevision } from '@/lib/board/live-buffer';
import { stageHasScores, STAGE_HAS_SCORES_ERROR } from '@/lib/stages/stage-has-scores';
import type { StageRecord } from '@/lib/stages/types';
import { requireUser } from '@/lib/supabase/auth';
import {
  getTournamentDetail,
  listDivisionTargets,
  listTeams,
  listTeamsForDivision,
  type DivisionRosterTarget,
  type TournamentDetail,
} from '@/lib/teams/repository';
import { publicPath } from '@/lib/tournaments/format';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { TOURNAMENT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';
import { cryptoRng } from '@/lib/stages/draw.server';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存，請稍後再試。';

const NO_DIVISION_ERROR = '無法讀取這場賽事的組別，請重新整理頁面後再試。';
const SCHEDULE_DRIFT_ERROR = '賽程資源剛被其他分頁更新，請重新整理後再產生。';
const DOWNSTREAM_STAGE_INCOMPATIBLE_ERROR =
  '後面階段的設定與新的晉級隊伍數不相容，請先調整後面階段。';

function downstreamStageIncompatibleError(name: string, reason: string): string {
  return `後面階段「${name}」與新的晉級設定不相容：${reason}`;
}

export interface StageWriteState {
  error: string | null;
  savedAt: number | null;
  /** Returned after a structure change so the UI can report the committed clear count. */
  clearedMatchCount?: number;
  /** The write would clear the current draw; resubmit with `confirmClearDraw=1` to proceed. */
  drawClearRequired?: boolean;
  /** The write cleared the current draw first. */
  clearedDraw?: boolean;
}

export interface StageStructureWriteState extends StageWriteState {
  /** Distinguishes the event-wide safety rejection from other write errors. */
  eventStarted?: boolean;
}

export interface StagePlanWriteState extends StageWriteState {
  /** Stage ids whose draw the applied plan cleared (M2). */
  clearedDrawStageIds?: string[];
  errorClientKey: string | null;
  errorField: StagePlanErrorField | null;
  /** Revision-consistent server state returned only after a stale write. */
  conflict?: {
    revision: number;
    rosterCount: number;
    locked: boolean;
    stages: StagePlanItem[];
  } | null;
}

export interface GenerateState {
  error: string | null;
  savedAt: number | null;
  /** Things worth reading that did not stop the write. */
  warnings: string[];
  /** How many matches the last successful generation wrote. */
  matchCount: number;
}

/** What `generateDivisionSchedules` returns; a `GenerateState` plus what the page needs next. */
export interface GenerateDivisionsState extends GenerateState {
  /** The divisions whose schedule was written (empty on failure). */
  generatedDivisionIds: string[];
  /** Match numbers of other divisions were recomputed; printed schedules are stale. */
  renumbered: boolean;
  /** When the matches did not fit: which rounds of which division, nothing was written. */
  unplaced: DivisionUnplacedDiagnostic[];
}

export interface AdjustStageWriteState extends Partial<ScheduleConfirmation> {
  error: string | null;
  savedAt: number | null;
  matchCount: number;
  activeCourtOverlap?: true;
  scheduleBlocked?: true;
}

export interface SwissRoundWriteState extends StageWriteState, Partial<ScheduleConfirmation> {}

function readStageForm(formData: FormData) {
  return {
    name: formData.get('name'),
    format: formData.get('format'),
    pointsToWin: formData.get('pointsToWin'),
    groupCount: formData.get('groupCount'),
    ...readCycleCountField(formData),
    groupMethod: formData.has('groupMethod') ? formData.get('groupMethod') ?? undefined : undefined,
    sameUnit: formData.has('sameUnit') ? formData.get('sameUnit') ?? undefined : undefined,
    pairingRule: formData.has('pairingRule') ? formData.get('pairingRule') ?? undefined : undefined,
    byeRule: formData.has('byeRule') ? formData.get('byeRule') ?? undefined : undefined,
    // #19: absent when the form did not show the choice.
    tiebreakRule: formData.has('tiebreakRule') ? formData.get('tiebreakRule') ?? undefined : undefined,
    crossGroupRule: formData.has('crossGroupRule') ? formData.get('crossGroupRule') ?? undefined : undefined,
    finalRankingRule: formData.has('finalRankingRule') ? formData.get('finalRankingRule') ?? undefined : undefined,
    roundCount: formData.get('roundCount'),
    grandFinal: formData.get('grandFinal'),
    placementScope: formData.get('placementScope'),
    // 'legacy' marks an existing double-elimination stage without placementRule;
    // it is validated as unset and removed again by keepLegacyElimination.
    placementRule: formData.get('placementRule') === 'legacy' ? '' : formData.get('placementRule') ?? undefined,
    tieMode: formData.get('tieMode') ?? undefined,
    advanceCount: formData.get('advanceCount'),
    // One value per group, only present for 「各組分別設定」 (#18).
    groupAdvanceCounts: formData.has('groupAdvanceCounts')
      ? formData.getAll('groupAdvanceCounts')
      : undefined,
    allowDraws: formData.has('allowDraws') ? formData.get('allowDraws') === 'true' : undefined,
    extraEnds: formData.has('extraEnds') ? formData.get('extraEnds') : undefined,
    timeMode: formData.get('timeMode'),
    minutes: formData.get('minutes'),
    endsLimit: formData.get('endsLimit'),
    minutesPerEnd: formData.get('minutesPerEnd'),
    bufferMinutes: formData.get('bufferMinutes'),
  };
}

/**
 * Keep an existing stage's missing S8b keys missing (spec §8).
 *
 * validateStageInput fills in placementRule "band" and tieMode "playoff" for
 * new stages. For a stored stage that never had them, writing the defaults
 * would change the structure signature (locked once matches exist) and would
 * move a legacy double-elimination bracket onto the band rule.
 */
function keepLegacyElimination(
  formData: FormData,
  current: StageRecord | undefined,
  config: StageConfig,
): StageConfig {
  const next: StageConfig = { ...config };
  if (config.format === 'double_elim' && formData.get('placementRule') === 'legacy') {
    delete next.placementRule;
  }
  if (
    current !== undefined &&
    current.config.format === config.format &&
    current.config.tieMode === undefined &&
    config.tieMode === 'playoff'
  ) {
    delete next.tieMode;
  }
  return next;
}

/** Preserve omitted S9a round-robin keys and values during ordinary stage edits. */
function keepExistingGroupDrawSettings(
  formData: FormData,
  current: StageRecord | undefined,
  config: StageConfig,
): StageConfig {
  const next: StageConfig = { ...config };
  if (
    current === undefined || current.config.format !== 'round_robin' ||
    config.format !== 'round_robin'
  ) return next;

  if (!formData.has('groupMethod')) {
    if (current.config.groupMethod === undefined) delete next.groupMethod;
    else next.groupMethod = current.config.groupMethod;
  }
  if (!formData.has('sameUnit')) {
    if (current.config.sameUnit === undefined) delete next.sameUnit;
    else next.sameUnit = current.config.sameUnit;
  }
  return next;
}

/** Editing a stored stage must not silently opt a legacy config into S9b. */
function keepExistingPairingRule(
  current: StageRecord | undefined,
  config: StageConfig,
): StageConfig {
  if (current === undefined) return config;
  const next: StageConfig = { ...config };
  if (current.config.pairingRule === undefined) delete next.pairingRule;
  else next.pairingRule = current.config.pairingRule;
  if (current.config.byeRule === undefined) delete next.byeRule;
  else next.byeRule = current.config.byeRule;
  return next;
}

/** Keep legacy omissions while allowing edits to keys already present on the stage. */
function keepOmittedPairingRules(
  formData: FormData,
  current: StageRecord,
  config: StageConfig,
): StageConfig {
  const next: StageConfig = { ...config };
  const carried = carryPairingRules(current.config, config.format);
  if (current.config.pairingRule === undefined) delete next.pairingRule;
  else if (!formData.has('pairingRule')) next.pairingRule = carried.pairingRule;
  if (current.config.byeRule === undefined || (!formData.has('byeRule') && carried.byeRule === undefined)) {
    delete next.byeRule;
  } else if (!formData.has('byeRule')) next.byeRule = carried.byeRule;
  return next;
}

/** Fill omitted pairing fields from the stored stage, minus keys the submitted format rejects. */
function withStoredPairingRules<T extends { format: unknown; pairingRule?: unknown; byeRule?: unknown }>(
  raw: T,
  formData: FormData,
  current: StageRecord,
): T {
  const carried = carryPairingRules(current.config, raw.format as StageFormat);
  const next = { ...raw };
  if (current.config.pairingRule === undefined || !formData.has('pairingRule')) {
    next.pairingRule = carried.pairingRule;
  }
  if (current.config.byeRule === undefined || !formData.has('byeRule')) {
    next.byeRule = carried.byeRule;
  }
  return next;
}

/** Hidden ranking fields retain stored rules; missing legacy keys stay missing. */
function withStoredRankingRules(
  raw: ReturnType<typeof readStageForm>,
  formData: FormData,
  current: StageRecord,
  isLastStage: boolean,
): ReturnType<typeof readStageForm> {
  const applies = rankingKeysFor(raw.format as StageFormat, isLastStage);
  const next = { ...raw };
  for (const key of ['tiebreakRule', 'crossGroupRule', 'finalRankingRule'] as const) {
    if (applies[key] && !formData.has(key)) next[key] = current.config[key];
  }
  return next;
}

/** Fields of a stage whose change can invalidate the stages after it. */
function advancementShapeChanged(previous: StageConfig, next: StageConfig): boolean {
  return previous.format !== next.format ||
    previous.advanceCount !== next.advanceCount ||
    JSON.stringify(previous.groupAdvanceCounts ?? null) !== JSON.stringify(next.groupAdvanceCounts ?? null) ||
    previous.groupCount !== next.groupCount ||
    previous.placementScope !== next.placementScope;
}

/**
 * Re-validate every later stage against the edited stage's new advancement.
 *
 * The database pairing guard checks the next stage on every write, so an
 * advance count that leaves a draw bracket with more byes than group winners
 * would otherwise surface only as a generic save failure.
 */
function downstreamStageError(
  index: number,
  config: StageConfig,
  stages: readonly StageRecord[],
  rosterSize: number,
): string | null {
  let sourceConfig = config;
  let sourceEntrantCount = entrantCountAt(index, stages, rosterSize);
  let entrantCount = config.advanceCount ?? null;
  for (let downstreamIndex = index + 1; downstreamIndex < stages.length; downstreamIndex += 1) {
    const stage = stages[downstreamIndex];
    const downstream = validateStageConfig(stage.name, stage.config, {
      entrantCount,
      isLastStage: downstreamIndex === stages.length - 1,
      sourceConfig,
      sourceEntrantCount,
    });
    if (!downstream.ok) return downstreamStageIncompatibleError(stage.name, downstream.error);
    sourceConfig = stage.config;
    sourceEntrantCount = entrantCount;
    entrantCount = downstream.value.config.advanceCount ?? null;
  }
  return null;
}

/** Keep each existing stage's S9b marker from the trusted stored plan. */
function keepStagePlanPairingRules(
  draft: StagePlanDraft,
  currentStages: readonly StageRecord[],
): StagePlanDraft {
  const byId = new Map(currentStages.map((stage) => [stage.id, stage]));
  return {
    ...draft,
    stages: draft.stages.map((item) => {
      if (item.existingStageId === null) return { ...item, config: withNewSwissRanking(item.config) };
      const current = byId.get(item.existingStageId);
      if (current === undefined) return item;
      return {
        ...item,
        config: keepUnsetLegacySwissRule(current.config, keepExistingPairingRule(current, item.config)),
      };
    }),
  };
}

/**
 * How many teams enter the stage at `index`.
 *
 * The first stage takes the roster; every later one takes however many the
 * stage before it says advance. `null` when that has not been decided yet, in
 * which case the count-dependent rules simply do not fire here — generation
 * re-checks them when the number is known, and refuses.
 */
function entrantCountAt(
  index: number,
  stages: readonly StageRecord[],
  rosterSize: number,
): number | null {
  return index === 0 ? rosterSize : (stages[index - 1]?.config.advanceCount ?? null);
}

type AuthorisedDivision = {
  ok: true;
  userId: string;
  detail: TournamentDetail;
  division: DivisionRosterTarget;
  divisions: DivisionRosterTarget[];
};

/** Re-derive the complete owner/tournament/division relationship from trusted rows. */
async function authorise(
  formData: FormData,
): Promise<AuthorisedDivision | { ok: false; error: string }> {
  return authoriseIds(formData.get('tournamentId'), formData.get('divisionId'));
}

/** Authorise explicit server-action ids with the same trusted-row checks as forms. */
async function authoriseIds(
  rawTournamentId: unknown,
  rawDivisionId: unknown,
): Promise<AuthorisedDivision | { ok: false; error: string }> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(rawTournamentId);
  const divisionId = parseDivisionId(rawDivisionId);

  if (tournamentId === null || divisionId === null) {
    return { ok: false, error: NOT_FOUND_ERROR };
  }

  let detail: TournamentDetail | null;
  try {
    detail = await getTournamentDetail(tournamentId, user.id);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }

  if (detail === null) return { ok: false, error: NOT_FOUND_ERROR };

  const divisions = await listDivisionTargets(detail.id);
  const division = divisions.find((entry) => entry.id === divisionId);

  if (division === undefined) return { ok: false, error: NOT_FOUND_ERROR };

  return { ok: true, userId: user.id, detail, division, divisions };
}

async function safelyAuthoriseIds(
  tournamentId: unknown,
  divisionId: unknown,
): Promise<AuthorisedDivision | { ok: false; error: string }> {
  try {
    return await authoriseIds(tournamentId, divisionId);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
}

/** Generate is tournament-wide and therefore authorises no browser division id. */
async function authoriseTournamentForGeneration(
  formData: FormData,
): Promise<{ ok: true; detail: TournamentDetail } | { ok: false; error: string }> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return { ok: false, error: NOT_FOUND_ERROR };

  let detail: TournamentDetail | null;
  try {
    detail = await getTournamentDetail(tournamentId, user.id);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  return detail === null ? { ok: false, error: NOT_FOUND_ERROR } : { ok: true, detail };
}

/** Validate and atomically replace one division's complete linear Stage Plan. */
export async function applyStagePlan(
  _previousState: StagePlanWriteState,
  formData: FormData,
): Promise<StagePlanWriteState> {
  const auth = await authorise(formData);

  if (!auth.ok) {
    return {
      error: auth.error,
      errorClientKey: null,
      errorField: null,
      savedAt: null,
    };
  }

  const parsed = parseStagePlanDraft(formData.get('plan'));
  if (!parsed.ok || parsed.value.divisionId !== auth.division.id) {
    return {
      error: parsed.ok ? GENERIC_ERROR : parsed.error,
      errorClientKey: null,
      errorField: null,
      savedAt: null,
    };
  }

  let rosterSize: number;
  let storedPlan: StagePlanItem[];
  let storedStages: StageRecord[];
  try {
    const [teams, stages] = await Promise.all([
      listTeamsForDivision(auth.detail.id, auth.division.id),
      listStagesForDivision(auth.detail.id, auth.division.id),
    ]);
    rosterSize = teams.length;
    storedStages = stages;
    storedPlan = stages.map((stage) => ({
      clientKey: stage.id,
      existingStageId: stage.id,
      name: stage.name,
      config: stage.config,
    }));
  } catch {
    return {
      error: GENERIC_ERROR,
      errorClientKey: null,
      errorField: null,
      savedAt: null,
    };
  }

  const draft = keepStagePlanPairingRules(parsed.value, storedStages);
  const preview = buildStagePlanPreview(draft, rosterSize, {
    legacyTwoTeamDoubleEliminationStageIds:
      findLegacyTwoTeamDoubleEliminationStageIds(storedPlan, rosterSize),
  });
  const firstError = preview.errors[0];
  if (!preview.valid || firstError !== undefined) {
    return {
      error: firstError?.message ?? GENERIC_ERROR,
      errorClientKey: firstError?.clientKey ?? null,
      errorField: firstError?.field ?? null,
      savedAt: null,
    };
  }

  const result = await replaceDivisionStagePlanAtomically(auth.detail.id, draft);
  if (!result.ok) {
    let conflict: StagePlanWriteState['conflict'] = null;
    if (result.code === 'stale_revision') {
      try {
        const revisionBefore = await readScheduleRevision(auth.detail.id);
        const [latestStages, latestTeams, latestMatches] = await Promise.all([
          listStagesForDivision(auth.detail.id, auth.division.id),
          listTeamsForDivision(auth.detail.id, auth.division.id),
          listMatchesForDivision(auth.detail.id, auth.division.id),
        ]);
        const revisionAfter = await readScheduleRevision(auth.detail.id);

        if (revisionBefore === revisionAfter) {
          conflict = {
            revision: revisionAfter,
            rosterCount: latestTeams.length,
            locked: latestMatches.length > 0,
            stages: latestStages.map((stage) => ({
              clientKey: stage.id,
              existingStageId: stage.id,
              name: stage.name,
              config: stage.config,
            })),
          };
        }
      } catch {
        conflict = null;
      }
    }
    return {
      error:
        result.code === 'stale_revision' && conflict === null
          ? '無法比較，因為最新階段規劃仍在修改。請重新整理後再比較。草稿尚未寫入。'
          : result.error,
      errorClientKey: null,
      errorField: null,
      savedAt: null,
      conflict,
    };
  }

  revalidateDivisionStages(auth.detail.id, auth.division.id);
  return {
    error: null,
    errorClientKey: null,
    errorField: null,
    savedAt: Date.now(),
    ...(result.clearedDrawStageIds === undefined
      ? {}
      : { clearedDrawStageIds: result.clearedDrawStageIds }),
  };
}

/** Append a stage after the last one. */
export async function addStage(
  _previousState: StageWriteState,
  formData: FormData,
): Promise<StageWriteState> {
  const auth = await authorise(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const [stages, teams] = await Promise.all([
    listStagesForDivision(auth.detail.id, auth.division.id),
    listTeamsForDivision(auth.detail.id, auth.division.id),
  ]);

  const context: StageContext = {
    // The new stage goes on the end, so its entrants are whatever the current
    // last stage advances — or the roster, when there is no stage yet.
    entrantCount: entrantCountAt(stages.length, stages, teams.length),
    isLastStage: true,
    sourceConfig: stages.at(-1)?.config,
    sourceEntrantCount: stages.length > 0 ? entrantCountAt(stages.length - 1, stages, teams.length) : null,
  };

  const validated = validateStageInput(readStageForm(formData), context);

  if (!validated.ok) return { error: validated.error, savedAt: null };

  const result = await insertStage(
    auth.detail.id,
    auth.userId,
    auth.division.id,
    { ...validated.value, config: withNewSwissRanking(validated.value.config) },
    stages,
  );

  if (!result.ok) return { error: result.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);

  return { error: null, savedAt: Date.now() };
}

function matchesOriginalStage(form: FormData, stage: StageRecord, includeName = true): boolean {
  const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
  try {
    const config = form.get('expectedConfig');
    return (!includeName || form.get('expectedName') === stage.name)
      && form.get('expectedFormat') === stage.format && typeof config === 'string'
      && canonical(JSON.parse(config)) === canonical(stage.config);
  } catch {
    return false;
  }
}

/** Rewrite one stage's name, format and settings. */
export async function editStage(
  _previousState: StageWriteState,
  formData: FormData,
): Promise<StageWriteState> {
  const auth = await authorise(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const stageId = parseStageId(formData.get('stageId'));

  if (stageId === null) return { error: GENERIC_ERROR, savedAt: null };

  const expectedRevision = await readScheduleRevision(auth.detail.id);
  const [stages, teams, matches, drawSnapshots] = await Promise.all([
    listStagesForDivision(auth.detail.id, auth.division.id),
    listTeamsForDivision(auth.detail.id, auth.division.id),
    listMatchesForDivision(auth.detail.id, auth.division.id),
    listCurrentDrawSnapshots(auth.detail.id),
  ]);
  const index = stages.findIndex((stage) => stage.id === stageId);

  if (index === -1) return { error: '找不到這個賽制階段，請重新整理頁面。', savedAt: null };

  if (await readScheduleRevision(auth.detail.id) !== expectedRevision ||
      !matchesOriginalStage(formData, stages[index])) {
    return { error: CONCURRENT_EDIT_ERROR, savedAt: null };
  }

  const context: StageContext = {
    entrantCount: entrantCountAt(index, stages, teams.length),
    isLastStage: index === stages.length - 1,
    sourceConfig: stages[index - 1]?.config,
    sourceEntrantCount: index > 0 ? entrantCountAt(index - 1, stages, teams.length) : null,
  };
  const current = stages[index];
  const raw = withStoredRankingRules(
    withStoredPairingRules(readStageForm(formData), formData, current),
    formData,
    current,
    context.isLastStage,
  );
  const validatedInput = validateStageInput(raw, context, false);

  if (!validatedInput.ok) return { error: validatedInput.error, savedAt: null };

  const validated = {
    ...validatedInput,
    value: {
      ...validatedInput.value,
      config: keepUnsetLegacySwissRule(current.config, keepOmittedPairingRules(formData, current, keepExistingGroupDrawSettings(
        formData,
        current,
        keepLegacyElimination(formData, current, validatedInput.value.config),
      ))),
    },
  };
  const rechecked = validateStageConfig(validated.value.name, validated.value.config, context);
  if (!rechecked.ok) return { error: rechecked.error, savedAt: null };
  if (
    current.config.tiebreakRule !== validated.value.config.tiebreakRule &&
    stageHasScores(matches, stageId)
  ) {
    return { error: STAGE_HAS_SCORES_ERROR, savedAt: null };
  }
  if (advancementShapeChanged(current.config, validated.value.config)) {
    const downstreamError = downstreamStageError(index, validated.value.config, stages, teams.length);
    if (downstreamError !== null) return { error: downstreamError, savedAt: null };
  }
  // Mirrors the database's stage_graph_locked guard (M2): a draw is only ever
  // cleared when the write is then certain to pass it.
  const decision = decideEditStageDraw({
    stages,
    index,
    next: validated.value.config,
    matchStageIds: new Set(matches.map((match) => match.stageId)),
    drawnStageIds: new Set(stages.filter((stage) => drawSnapshots[stage.id] !== undefined).map((stage) => stage.id)),
  });

  if (decision.kind === 'locked') {
    return {
      error: STAGE_GRAPH_LOCKED_ERROR,
      savedAt: null,
    };
  }

  const target = { tournamentId: auth.detail.id, divisionId: auth.division.id, stageId };
  if (decision.kind === 'clear_first') {
    if (formData.get('confirmClearDraw') !== '1') {
      return { error: `${STAGE_DRAW_CLEAR_NOTICE}，確認後才會儲存。`, savedAt: null, drawClearRequired: true };
    }
    // 清除抽籤與寫入必須在同一個交易：改走整份階段規劃的 RPC，由資料庫清除
    // 受影響的抽籤再寫入；任何檢查失敗都整筆回滾，抽籤不會被白白清掉。
    const planned = await replaceDivisionStagePlanAtomically(auth.detail.id, {
      divisionId: auth.division.id,
      expectedRevision,
      stages: stages.map((stage, stageIndex) => ({
        clientKey: stage.id,
        existingStageId: stage.id,
        name: stageIndex === index ? validated.value.name : stage.name,
        config: stageIndex === index ? validated.value.config : stage.config,
      })),
    });
    if (!planned.ok) return { error: planned.error, savedAt: null };

    revalidateDivisionStages(auth.detail.id, auth.division.id);

    return {
      error: null,
      savedAt: Date.now(),
      ...(planned.clearedDrawStageIds?.includes(stageId) ? { clearedDraw: true } : {}),
    };
  }

  const result = await updateStage(target, auth.userId, validated.value, expectedRevision);

  if (!result.ok) return { error: result.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);

  return { error: null, savedAt: Date.now() };
}

export type StageStructurePreviewActionResult =
  | Extract<StageStructurePreviewResult, { ok: true }>
  | { ok: false; code: 'event_started'; startedCount: number; error: string }
  | { ok: false; error: string };

/** Return the bounded impact preview after re-deriving tournament ownership. */
export async function previewStageStructureChange(
  tournamentId: unknown,
  divisionId: unknown,
  stageId: unknown,
): Promise<StageStructurePreviewActionResult> {
  const auth = await safelyAuthoriseIds(tournamentId, divisionId);
  if (!auth.ok) return { ok: false, error: auth.error };

  const parsedStageId = parseStageId(stageId);
  if (parsedStageId === null) return { ok: false, error: GENERIC_ERROR };

  let stages: StageRecord[];
  try {
    stages = await listStagesForDivision(auth.detail.id, auth.division.id);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  if (!stages.some((stage) => stage.id === parsedStageId)) {
    return { ok: false, error: '找不到這個賽制階段，請重新整理頁面。' };
  }

  try {
    const preview = await previewStageStructureChangeInRepository(
      auth.detail.id,
      auth.division.id,
      parsedStageId,
    );
    if (preview.ok) return preview;
    if (preview.code === 'tournament_published') {
      return { ok: false, error: TOURNAMENT_PUBLISHED_ERROR };
    }
    return preview.code === 'event_started'
      ? { ...preview, error: EVENT_STARTED_MESSAGE }
      : { ok: false, error: GENERIC_ERROR };
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
}

/** Validate one new structure against the current advancement context, then write atomically. */
export async function changeStageStructure(
  tournamentId: unknown,
  divisionId: unknown,
  stageId: unknown,
  formData: FormData,
): Promise<StageStructureWriteState> {
  const auth = await safelyAuthoriseIds(tournamentId, divisionId);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const parsedStageId = parseStageId(stageId);
  if (parsedStageId === null) return { error: GENERIC_ERROR, savedAt: null };

  let expectedRevision: number;
  let stages: StageRecord[];
  let teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  try {
    // Capture the CAS token before reading any state used by validation.
    expectedRevision = await readScheduleRevision(auth.detail.id);
    [stages, teams] = await Promise.all([
      listStagesForDivision(auth.detail.id, auth.division.id),
      listTeamsForDivision(auth.detail.id, auth.division.id),
    ]);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  const index = stages.findIndex((stage) => stage.id === parsedStageId);
  if (index === -1) {
    return { error: '找不到這個賽制階段，請重新整理頁面。', savedAt: null };
  }

  if (await readScheduleRevision(auth.detail.id) !== expectedRevision ||
      !matchesOriginalStage(formData, stages[index], false)) {
    return { error: CONCURRENT_EDIT_ERROR, savedAt: null };
  }

  // This RPC only changes format/config; keep the trusted stage name out of the
  // structure payload even if a caller includes a different name in FormData.
  let validated: ReturnType<typeof validateStageInput>;
  try {
    validated = validateStageInput(
      withStoredRankingRules(
        withStoredPairingRules(
          { ...readStageForm(formData), name: stages[index].name },
          formData,
          stages[index],
        ),
        formData,
        stages[index],
        index === stages.length - 1,
      ),
      {
        entrantCount: entrantCountAt(index, stages, teams.length),
        isLastStage: index === stages.length - 1,
        sourceConfig: stages[index - 1]?.config,
        sourceEntrantCount: index > 0 ? entrantCountAt(index - 1, stages, teams.length) : null,
      },
      false,
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!validated.ok) return { error: validated.error, savedAt: null };
  validated = {
    ...validated,
    value: {
      ...validated.value,
      config: keepUnsetLegacySwissRule(stages[index].config, keepOmittedPairingRules(formData, stages[index], keepExistingGroupDrawSettings(
        formData,
        stages[index],
        keepLegacyElimination(formData, stages[index], validated.value.config),
      ))),
    },
  };
  const rechecked = validateStageConfig(validated.value.name, validated.value.config, {
    entrantCount: entrantCountAt(index, stages, teams.length),
    isLastStage: index === stages.length - 1,
    sourceConfig: stages[index - 1]?.config,
    sourceEntrantCount: index > 0 ? entrantCountAt(index - 1, stages, teams.length) : null,
  });
  if (!rechecked.ok) return { error: rechecked.error, savedAt: null };

  if (advancementShapeChanged(stages[index].config, validated.value.config)) {
    let downstreamError: string | null;
    try {
      downstreamError = downstreamStageError(index, validated.value.config, stages, teams.length);
    } catch {
      downstreamError = DOWNSTREAM_STAGE_INCOMPATIBLE_ERROR;
    }
    if (downstreamError !== null) return { error: downstreamError, savedAt: null };
  }

  let result: Awaited<ReturnType<typeof changeStageStructureAtomically>>;
  try {
    result = await changeStageStructureAtomically(
      auth.detail.id,
      auth.division.id,
      parsedStageId,
      expectedRevision,
      validated.value,
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) {
    if (result.code === 'tournament_published') {
      return { error: TOURNAMENT_PUBLISHED_ERROR, savedAt: null };
    }
    if (result.code === 'stale_revision') {
      return { error: '賽程已變更，請重新整理後再試。', savedAt: null };
    }
    if (result.code === 'blocked') {
      return {
        error: '受影響的階段已有比分或進行中的場次，無法修改賽制。',
        savedAt: null,
      };
    }
    if (result.code === 'event_started') {
      return { error: EVENT_STARTED_MESSAGE, savedAt: null, eventStarted: true };
    }
    return { error: GENERIC_ERROR, savedAt: null };
  }

  revalidateDivisionStages(auth.detail.id, auth.division.id);
  revalidatePath(publicPath(auth.detail.publicSlug));

  return {
    error: null,
    savedAt: Date.now(),
    clearedMatchCount: result.clearedMatchCount,
  };
}

/** Delete a stage, its matches and its entries. */
export async function removeStage(
  _previousState: StageWriteState,
  formData: FormData,
): Promise<StageWriteState> {
  const auth = await authorise(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const stageId = parseStageId(formData.get('stageId'));

  if (stageId === null) return { error: GENERIC_ERROR, savedAt: null };

  const expectedRevision = await readScheduleRevision(auth.detail.id);
  const [stages, matches, drawSnapshots] = await Promise.all([
    listStagesForDivision(auth.detail.id, auth.division.id),
    listMatchesForDivision(auth.detail.id, auth.division.id),
    listCurrentDrawSnapshots(auth.detail.id),
  ]);

  if (await readScheduleRevision(auth.detail.id) !== expectedRevision) {
    return { error: CONCURRENT_EDIT_ERROR, savedAt: null };
  }

  if (!stages.some((stage) => stage.id === stageId)) {
    return { error: '找不到這個賽制階段，請重新整理頁面。', savedAt: null };
  }

  const drawPlan = planStageOrderDrawClear({
    stages,
    divisionId: auth.division.id,
    divisionHasMatches: matches.length > 0,
    drawnStageIds: new Set(stages.filter((stage) => drawSnapshots[stage.id] !== undefined).map((stage) => stage.id)),
    operation: { kind: 'delete', stageId },
  });
  if (!drawPlan.ok) return { error: drawPlan.error, savedAt: null };
  if (drawPlan.clearStageId !== null && formData.get('confirmClearDraw') !== '1') {
    return { error: `${STAGE_DRAW_CLEAR_NOTICE}，確認後才會刪除。`, savedAt: null, drawClearRequired: true };
  }

  const result = await deleteStage(
    { tournamentId: auth.detail.id, divisionId: auth.division.id, stageId },
    auth.userId,
    stages,
    { expectedRevision, ...(drawPlan.clearStageId === null
      ? {} : { clearDraw: { stageId: drawPlan.clearStageId, expectedRevision } }) },
  );

  if (!result.ok) return { error: result.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);

  return { error: null, savedAt: Date.now() };
}

/** Move a stage one place earlier or later. */
export async function reorderStage(
  _previousState: StageWriteState,
  formData: FormData,
): Promise<StageWriteState> {
  const auth = await authorise(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const stageId = parseStageId(formData.get('stageId'));
  const direction = formData.get('direction') === 'up' ? 'up' : 'down';

  if (stageId === null) return { error: GENERIC_ERROR, savedAt: null };

  const expectedRevision = await readScheduleRevision(auth.detail.id);
  const [stages, matches, drawSnapshots] = await Promise.all([
    listStagesForDivision(auth.detail.id, auth.division.id),
    listMatchesForDivision(auth.detail.id, auth.division.id),
    listCurrentDrawSnapshots(auth.detail.id),
  ]);

  if (await readScheduleRevision(auth.detail.id) !== expectedRevision) {
    return { error: CONCURRENT_EDIT_ERROR, savedAt: null };
  }

  if (!stages.some((stage) => stage.id === stageId)) {
    return { error: '找不到這個賽制階段，請重新整理頁面。', savedAt: null };
  }

  const drawPlan = planStageOrderDrawClear({
    stages,
    divisionId: auth.division.id,
    divisionHasMatches: matches.length > 0,
    drawnStageIds: new Set(stages.filter((stage) => drawSnapshots[stage.id] !== undefined).map((stage) => stage.id)),
    operation: { kind: 'move', stageId, direction },
  });
  if (!drawPlan.ok) return { error: drawPlan.error, savedAt: null };
  if (drawPlan.clearStageId !== null && formData.get('confirmClearDraw') !== '1') {
    return { error: `${STAGE_DRAW_CLEAR_NOTICE}，確認後才會移動。`, savedAt: null, drawClearRequired: true };
  }

  const result = await moveStage(
    { tournamentId: auth.detail.id, divisionId: auth.division.id, stageId },
    auth.userId,
    direction,
    stages,
    { expectedRevision, ...(drawPlan.clearStageId === null
      ? {} : { clearDraw: { stageId: drawPlan.clearStageId, expectedRevision } }) },
  );

  if (!result.ok) return { error: result.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);

  return { error: null, savedAt: Date.now() };
}

/**
 * Draw every stage and place it on the courts.
 *
 * One pass over the whole tournament rather than one stage at a time: stage
 * order is what keeps the final from being scheduled against qualifying, and
 * `scheduleMatches` can only apply it if it is given every stage at once.
 */
export async function generateSchedule(
  _previousState: GenerateState,
  formData: FormData,
): Promise<GenerateState> {
  const auth = await authoriseTournamentForGeneration(formData);

  if (!auth.ok) {
    return { error: auth.error, savedAt: null, warnings: [], matchCount: 0 };
  }

  let revisionBefore: number;
  let revisionAfter: number;
  let stages: Awaited<ReturnType<typeof listStages>>;
  let teams: Awaited<ReturnType<typeof listTeams>>;
  let schedule: Awaited<ReturnType<typeof readEventSchedule>>;
  let drawSnapshots: Awaited<ReturnType<typeof listCurrentDrawSnapshots>>;
  let existingMatches: Awaited<ReturnType<typeof listScoredMatches>>;
  try {
    revisionBefore = await readScheduleRevision(auth.detail.id);
    let courtSharing: Awaited<ReturnType<typeof readSchedulePolicy>>;
    [stages, teams, schedule, drawSnapshots, existingMatches, courtSharing] = await Promise.all([
      listStages(auth.detail.id),
      listTeams(auth.detail.id),
      readEventSchedule(auth.detail.id),
      listCurrentDrawSnapshots(auth.detail.id),
      listScoredMatches(auth.detail.id),
      // 共用場地排法（#44）：改設定會 bump revision，所以和其他輸入同一個夾讀。
      readSchedulePolicy(auth.detail.id),
    ]);
    schedule = { ...schedule, courtSharing };
    revisionAfter = await readScheduleRevision(auth.detail.id);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null, warnings: [], matchCount: 0 };
  }

  if (revisionBefore !== revisionAfter) {
    return { error: SCHEDULE_DRIFT_ERROR, savedAt: null, warnings: [], matchCount: 0 };
  }

  const roster: Team[] = teams.map((team) => ({
    id: team.id,
    name: team.name,
    org: team.org,
    seed: team.seed,
  }));
  // 名單一次讀整場賽事，但一個組別只能排自己的隊伍——隊伍不跨組別。
  const teamDivisions = new Map(teams.map((team) => [team.id, team.divisionId]));

  // Every division is derived from the same revision-consistent trusted rows.
  const generationInput = {
    tournamentId: auth.detail.id,
    resources: schedule,
    divisions: schedule.divisions.map((entry) => ({
      division: entry,
      stages: stages.filter((stage) => stage.divisionId === entry.id),
      roster: roster.filter((team) => teamDivisions.get(team.id) === entry.id),
    })),
    drawSnapshots,
    existingMatches,
    scoredMatches: existingMatches
      .filter((match) => match.scoreA !== null || match.scoreB !== null
        || match.endScores !== null || match.status === 'done')
      .map(({ stageId, matchKey, matchNo }) => ({ stageId, matchKey, matchNo })),
  };

  let generated = generateTournamentSchedule(generationInput);
  // 賽制頁抽籤後名單又變動時，舊抽籤對不上名單，視同未抽籤並重抽。
  let redrawnStaleStages = 0;
  if (!generated.ok && 'needsDraw' in generated) {
    try {
      const snapshots: Record<string, DrawSnapshot> = { ...drawSnapshots };
      for (const request of generated.needsDraw) {
        if (drawSnapshots[request.stageId] !== undefined) redrawnStaleStages += 1;
        const rng = cryptoRng();
        snapshots[request.stageId] = drawRequestedSnapshot(request, rng);
      }
      generated = generateTournamentSchedule({ ...generationInput, drawSnapshots: snapshots });
    } catch {
      return { error: GENERIC_ERROR, savedAt: null, warnings: [], matchCount: 0 };
    }
  }

  if (!generated.ok) {
    return { error: generated.error, savedAt: null, warnings: [], matchCount: 0 };
  }

  const result = await persistTournamentScheduleAtomically(
    auth.detail.id,
    revisionAfter,
    generated.stages,
  );

  if (!result.ok) {
    return { error: result.error, savedAt: null, warnings: generated.warnings, matchCount: 0 };
  }

  revalidateGeneratedSchedule(auth.detail.id, schedule.divisions);

  return {
    error: null,
    savedAt: Date.now(),
    warnings: redrawnStaleStages > 0
      ? [...generated.warnings, STALE_DRAW_REDRAWN_WARNING]
      : generated.warnings,
    matchCount: generated.stages.reduce((total, entry) => total + entry.rows.length, 0),
  };
}

function divisionsFailure(error: string, warnings: string[] = []): GenerateDivisionsState {
  return {
    error,
    savedAt: null,
    warnings,
    matchCount: 0,
    generatedDivisionIds: [],
    renumbered: false,
    unplaced: [],
  };
}

/**
 * Generate some divisions of the tournament and leave the rest alone (#43).
 *
 * `mode` is the only thing the browser says: `'ready'` fills the divisions that
 * can be generated (including a partly generated one, which is redone whole),
 * `'all'` also redoes the generated ones. Which divisions those are is decided
 * here from the stored rows; the matches of every other division stay where they
 * are, hold their courts, and only have their match numbers recomputed by time.
 * Everything is checked again by `persist_division_schedules_v1`.
 */
export async function generateDivisionSchedules(
  _previousState: GenerateDivisionsState,
  formData: FormData,
): Promise<GenerateDivisionsState> {
  const auth = await authoriseTournamentForGeneration(formData);

  if (!auth.ok) return divisionsFailure(auth.error);

  const mode = parseBatchMode(formData.get('mode'));

  if (mode === null) return divisionsFailure(GENERIC_ERROR);

  let revisionBefore: number;
  let revisionAfter: number;
  let stages: Awaited<ReturnType<typeof listStages>>;
  let teams: Awaited<ReturnType<typeof listTeams>>;
  let schedule: Awaited<ReturnType<typeof readEventSchedule>>;
  let drawSnapshots: Awaited<ReturnType<typeof listCurrentDrawSnapshots>>;
  let existingMatches: Awaited<ReturnType<typeof listScoredMatches>>;
  try {
    revisionBefore = await readScheduleRevision(auth.detail.id);
    let courtSharing: Awaited<ReturnType<typeof readSchedulePolicy>>;
    [stages, teams, schedule, drawSnapshots, existingMatches, courtSharing] = await Promise.all([
      listStages(auth.detail.id),
      listTeams(auth.detail.id),
      readEventSchedule(auth.detail.id),
      listCurrentDrawSnapshots(auth.detail.id),
      listScoredMatches(auth.detail.id),
      // 共用場地排法（#44）：改設定會 bump revision，所以和其他輸入同一個夾讀。
      readSchedulePolicy(auth.detail.id),
    ]);
    schedule = { ...schedule, courtSharing };
    revisionAfter = await readScheduleRevision(auth.detail.id);
  } catch {
    return divisionsFailure(GENERIC_ERROR);
  }

  if (revisionBefore !== revisionAfter) return divisionsFailure(SCHEDULE_DRIFT_ERROR);

  let plan: ReturnType<typeof planDivisionBatch>;
  try {
    plan = planDivisionBatch({
      mode,
      tournamentId: auth.detail.id,
      schedule,
      teams,
      stages,
      matches: existingMatches,
      drawSnapshots,
      rng: cryptoRng,
    });
  } catch {
    return divisionsFailure(GENERIC_ERROR);
  }

  if (!plan.ok) {
    return {
      ...divisionsFailure(plan.error),
      unplaced: plan.diagnostics?.unplaced
        .map(({ divisionId, divisionName, unplaced, reasons, rounds }) =>
          ({ divisionId, divisionName, unplaced, reasons, rounds })) ?? [],
    };
  }

  const result = await persistDivisionSchedulesAtomically(
    auth.detail.id,
    revisionAfter,
    plan.targetDivisionIds,
    plan.generated,
    plan.renumber,
  );

  if (!result.ok) return divisionsFailure(result.error, plan.warnings);

  revalidateGeneratedSchedule(auth.detail.id, schedule.divisions);

  return {
    error: null,
    savedAt: Date.now(),
    warnings: plan.warnings,
    matchCount: plan.matchCount,
    generatedDivisionIds: plan.targetDivisionIds,
    renumbered: plan.retained.length > 0 || plan.renumber.length > 0,
    unplaced: [],
  };
}

const MANUAL_ADJUST_REASON_MAX_LENGTH = 195;
const MANUAL_ADJUST_RELOAD = '賽程已更新。請重新整理後再確認影響範圍。';
const MANUAL_ADJUST_ROLLED_BACK = '無法完成手動調整。籤位和賽程都未變更。';
const MANUAL_ADJUST_UNKNOWN = '無法確認手動調整的結果。請重新整理後查看籤位和賽程。';

function parseAdjustmentLocks(value: FormDataEntryValue | null): string[] | null {
  if (typeof value !== 'string' || value.length > 780_002) return null;
  try {
    const ids: unknown = JSON.parse(value);
    if (!Array.isArray(ids) || ids.length > 20_000) return null;
    const parsed = ids.map((id) => parseTournamentId(id)?.toLowerCase());
    if (parsed.some((id) => id === undefined) || new Set(parsed).size !== parsed.length) return null;
    return (parsed as string[]).sort();
  } catch {
    return null;
  }
}

function compareReplacementSchedule(
  generated: Extract<ReturnType<typeof generateTournamentSchedule>, { ok: true }>['stages'],
  matches: readonly ScheduleEditMatch[],
): boolean {
  const refs = new Map(matches.map((match) => [matchRef(match.stageId, match.matchKey), match]));
  if (matches.length !== generated.reduce((count, stage) => count + stage.rows.length, 0)) return false;
  return generated.every(({ stage, rows }) => rows.every((row) => {
    const match = refs.get(matchRef(stage.id, row.match_key));
    return match !== undefined && !match.scheduleLocked && !hasRecordedStageResult(match)
      && match.roundNo === row.round_no && match.groupNo === (row.group_no ?? null)
      && match.teamAId === (row.team_a_id ?? null) && match.teamBId === (row.team_b_id ?? null)
      && match.courtNo === (row.court_no ?? null) && match.matchNo === (row.match_no ?? null)
      && match.exactTime === (row.exact_time ?? false) && match.conditional === (row.conditional ?? false)
      && (match.scheduledAt === null ? row.scheduled_at == null
        : row.scheduled_at != null && Date.parse(match.scheduledAt) === Date.parse(row.scheduled_at));
  }));
}

export async function adjustStageAndSchedule(
  formData: FormData,
): Promise<AdjustStageWriteState> {
  const stageId = parseStageId(formData.get('stageId'));
  const rawReason = formData.get('reason');
  const description = typeof rawReason === 'string' ? rawReason.trim() : '';
  const reason = description || '手動調整分組與對戰';
  if (stageId === null) return { error: NOT_FOUND_ERROR, savedAt: null, matchCount: 0 };
  if (reason.length > MANUAL_ADJUST_REASON_MAX_LENGTH) {
    return {
      error: `說明最多 ${MANUAL_ADJUST_REASON_MAX_LENGTH} 字。`,
      savedAt: null,
      matchCount: 0,
    };
  }

  let candidate: DrawSnapshot | null = null;
  const rawSnapshot = formData.get('snapshot');
  if (typeof rawSnapshot === 'string') {
    try {
      candidate = readDrawSnapshot(JSON.parse(rawSnapshot));
    } catch {
      candidate = null;
    }
  }
  if (candidate === null || candidate.adjusted !== true) {
    return { error: '手動調整的分組或對戰資料無效，請重新整理後再試。', savedAt: null, matchCount: 0 };
  }

  const auth = await safelyAuthoriseIds(
    formData.get('tournamentId'),
    formData.get('divisionId'),
  );
  if (!auth.ok) return { error: auth.error, savedAt: null, matchCount: 0 };
  if (auth.detail.isPublic || auth.detail.publishedAt !== null) {
    return { error: TOURNAMENT_PUBLISHED_ERROR, savedAt: null, matchCount: 0 };
  }

  const { adjustStageScheduleAtomically, isScheduleRevision, listScheduleEditMatches, requireWarningConfirmation } =
    await import('@/lib/stages/schedule-edit-repository');
  const { listMatchCalls } = await import('@/lib/calls/repository');
  const rawRevision = formData.get('expectedRevision');
  const expectedRevision = typeof rawRevision === 'string' && /^\d+$/.test(rawRevision) ? Number(rawRevision) : null;
  const drawVersion = Number(formData.get('expectedDrawVersion'));
  const acknowledgedLocks = parseAdjustmentLocks(formData.get('acknowledgedLockedMatchIds'));
  if (!isScheduleRevision(expectedRevision) || !Number.isInteger(drawVersion) || drawVersion < 1
    || drawVersion > 2_147_483_647 || acknowledgedLocks === null) {
    return { error: MANUAL_ADJUST_RELOAD, savedAt: null, matchCount: 0 };
  }

  let submitted = false;
  try {
    if (await readScheduleRevision(auth.detail.id) !== expectedRevision) {
      return { error: MANUAL_ADJUST_RELOAD, savedAt: null, matchCount: 0 };
    }
    const [stages, teams, eventSchedule, existingMatches, courtSharing, drawRecords, calls] = await Promise.all([
      listStages(auth.detail.id), listTeams(auth.detail.id), readEventSchedule(auth.detail.id),
      listScheduleEditMatches(auth.detail.id), readSchedulePolicy(auth.detail.id), listCurrentDrawRecords(auth.detail.id), listMatchCalls(auth.detail.id),
    ]);
    if (await readScheduleRevision(auth.detail.id) !== expectedRevision ||
        drawRecords[stageId]?.drawVersion !== drawVersion) {
      return { error: MANUAL_ADJUST_RELOAD, savedAt: null, matchCount: 0 };
    }
    const schedule = { ...eventSchedule, courtSharing };

    const divisionStages = stages.filter((stage) => stage.divisionId === auth.division.id);
    const stageIndex = divisionStages.findIndex((stage) => stage.id === stageId);
    if (stageIndex < 0) return { error: NOT_FOUND_ERROR, savedAt: null, matchCount: 0 };
    const stage = divisionStages[stageIndex];
    const current = drawRecords[stage.id]?.snapshot;
    if (current === undefined || stage.stageOrder !== 1) {
      return { error: '這個階段沒有可調整的已知隊伍快照。', savedAt: null, matchCount: 0 };
    }
    const divisionTeamIds = teams
      .filter((team) => team.divisionId === auth.division.id)
      .map((team) => team.id);
    if (!isStageAvailableForManualAdjustment(
      stage,
      current,
      divisionTeamIds,
      existingMatches,
      auth.detail.isPublic,
    )) {
      return { error: '目前階段不符合手動調整條件，請重新整理後再試。', savedAt: null, matchCount: 0 };
    }
    if (!isSnapshotProducedBySwaps(current, candidate)) {
      return { error: '手動調整必須由目前快照交換位置產生，請重新整理後再試。', savedAt: null, matchCount: 0 };
    }
    const affectedStageIds = new Set(divisionStages.slice(stageIndex).map((entry) => entry.id));
    if (existingMatches.some((match) => affectedStageIds.has(match.stageId) && hasRecordedStageResult(match))) {
      return {
        error: redrawStageFailureMessage('affected_results'),
        savedAt: null,
        matchCount: 0,
      };
    }

    if (existingMatches.some((match) => match.status === 'playing')) {
      return { error: MANUAL_ADJUST_ROLLED_BACK, savedAt: null, matchCount: 0 };
    }
    const currentLocks = existingMatches
      .filter((match) => match.scheduleLocked && affectedStageIds.has(match.stageId))
      .map(({ id }) => id)
      .sort();
    if (currentLocks.length !== acknowledgedLocks.length
      || currentLocks.some((id, index) => id !== acknowledgedLocks[index])) {
      return { error: MANUAL_ADJUST_RELOAD, savedAt: null, matchCount: 0 };
    }

    const divisionEntry = schedule.divisions.find((division) => division.id === auth.division.id);
    if (divisionEntry === undefined) return { error: NOT_FOUND_ERROR, savedAt: null, matchCount: 0 };
    const retained = toRetainedMatches(
      existingMatches,
      stages,
      schedule.days[0]?.date ?? null,
      new Set([auth.division.id]),
    );
    const generationInput = {
      tournamentId: auth.detail.id,
      resources: schedule,
      divisions: [{
        division: divisionEntry,
        stages: divisionStages,
        roster: teams
          .filter((team) => team.divisionId === auth.division.id)
          .map((team) => ({ id: team.id, name: team.name, org: team.org, seed: team.seed })),
      }],
      targetDivisionIds: [auth.division.id],
      retainedMatches: retained,
      // The redraw invalidates every later draw in this division before replacement.
      drawSnapshots: { [stage.id]: candidate },
    };

    const generated = generateTournamentSchedule(generationInput);
    if (!generated.ok) {
      const unplaced = 'diagnostics' in generated && (generated.diagnostics?.unplaced.length ?? 0) > 0;
      return {
        error: 'error' in generated
          ? unplaced && retained.length > 0
            ? `${generated.error}${RETAINED_NO_YIELD_NOTE}`
            : generated.error
          : GENERIC_ERROR,
        savedAt: null,
        matchCount: 0,
      };
    }
    const targetSchedule = generated.stages.find((entry) => entry.stage.id === stage.id);
    if (targetSchedule?.drawSnapshot !== candidate) {
      return { error: '調整後的快照無法套用到這個階段，尚未寫入任何變更。', savedAt: null, matchCount: 0 };
    }

    const fixed = existingMatches.filter((match) => !affectedStageIds.has(match.stageId));
    if (!assignScheduleV2Numbers(generated.stages, fixed)) {
      return { error: MANUAL_ADJUST_ROLLED_BACK, savedAt: null, matchCount: 0 };
    }
    const oldByRef = new Map(existingMatches.map((match) => [matchRef(match.stageId, match.matchKey), match]));
    const refs = new Set<string>();
    const courtRefs = new Set<string>();
    const replacements = generated.stages.flatMap((entry) => {
      const byes = projectStageByes(entry, existingMatches);
      return entry.rows.map((row) => {
        const ref = matchRef(entry.stage.id, row.match_key);
        const old = oldByRef.get(ref);
        const next = { ...projectedMatch(entry, row, old, 'manual', byes), actualStartedAt: old?.actualStartedAt };
        const sameTime = old?.scheduledAt === next.scheduledAt
          || Date.parse(old?.scheduledAt ?? '') === Date.parse(next.scheduledAt ?? '');
        if (!old || old.courtNo !== next.courtNo || !sameTime) courtRefs.add(ref);
        if (courtRefs.has(ref) || old?.teamAId !== next.teamAId || old?.teamBId !== next.teamBId) refs.add(ref);
        return next;
      });
    });
    const context = {
      stages, matches: [...fixed, ...replacements], resources: schedule, divisions: schedule.divisions,
      eventDate: schedule.days[0]?.date ?? null, teamNames: new Map(teams.map(({ id, name }) => [id, name])),
    };
    const { warnings, hard } = assessManualSchedule(context, { refs, courtRefs, calledIds: new Set(calls.map(({ matchId }) => matchId)) });
    if (hard.length) return { error: hard[0].message, activeCourtOverlap: true, warnings, savedAt: null, matchCount: 0 };
    const retainedIds = new Set(retained.map(({ id }) => id));
    const retainedOverlap = findRetainedCourtOverlap(context, replacements, fixed.filter(({ id }) => retainedIds.has(id)));
    if (retainedOverlap !== null) {
      return { error: retainedOverlap, scheduleBlocked: true, savedAt: null, matchCount: 0 };
    }
    const operation = { stageId, drawVersion, acknowledgedLocks, reason,
      stages: generated.stages.map(({ stage, rows, entryRows, drawSnapshot }) => [stage.id, rows, entryRows, drawSnapshot]) };
    const confirmation = requireWarningConfirmation(auth.detail.id, expectedRevision, operation, warnings, formData.get('warningKey'));
    if (confirmation) return { ...confirmation, error: null, savedAt: null, matchCount: 0 };
    submitted = true;
    const result = await adjustStageScheduleAtomically({
      id: auth.detail.id, divisionId: auth.division.id, stageId: stage.id, revision: expectedRevision,
      drawVersion, reason: `手動調整：${reason}`, snapshot: candidate,
      acknowledgedLocks, generated: generated.stages,
    });
    let matchCount: number;
    if (result.ok) {
      matchCount = result.matchCount;
    } else if (result.code === 'unknown') {
      const observedRevision = await readScheduleRevision(auth.detail.id);
      if (observedRevision !== expectedRevision + 1) {
        return { error: MANUAL_ADJUST_UNKNOWN, savedAt: null, matchCount: 0 };
      }
      const [drawsAfter, matchesAfter, entriesAfter] = await Promise.all([
        listCurrentDrawRecords(auth.detail.id), listScheduleEditMatches(auth.detail.id),
        listStageEntriesForDivision(auth.detail.id, auth.division.id),
      ]);
      const observed = drawsAfter[stage.id];
      const replacement = matchesAfter.filter((match) => affectedStageIds.has(match.stageId));
      const entryKey = (entry: { stageId: string; teamId: string; groupNo: number | null; seedInStage: number | null }) =>
        JSON.stringify([entry.stageId, entry.teamId, entry.groupNo, entry.seedInStage]);
      const expectedEntries = generated.stages.flatMap(({ entryRows }) =>
        entryRows.map((row) => entryKey({ stageId: row.stage_id, teamId: row.team_id,
          groupNo: row.group_no ?? null, seedInStage: row.seed_in_stage ?? null }))).sort();
      const actualEntries = entriesAfter.map(entryKey).sort();
      if (await readScheduleRevision(auth.detail.id) !== observedRevision ||
          observed?.drawVersion !== drawVersion + 1 || !drawSnapshotsEqual(observed.snapshot, candidate) ||
          generated.stages.some(({ stage: currentStage, drawSnapshot }) => currentStage.id !== stage.id &&
            (drawSnapshot === undefined ? drawsAfter[currentStage.id] !== undefined
              : drawsAfter[currentStage.id] === undefined ||
                !drawSnapshotsEqual(drawsAfter[currentStage.id].snapshot, drawSnapshot))) ||
          !compareReplacementSchedule(generated.stages, replacement) ||
          expectedEntries.length !== actualEntries.length ||
          expectedEntries.some((entry, index) => entry !== actualEntries[index])) {
        return { error: MANUAL_ADJUST_UNKNOWN, savedAt: null, matchCount: 0 };
      }
      matchCount = replacement.length;
    } else {
      const error = result.code === 'court_overlap_active' ? describeActiveCourtOverlap(result.activeOverlap, context)
        : result.code === 'stale_revision' || result.code === 'lock_impact_changed'
        ? MANUAL_ADJUST_RELOAD
        : result.code === 'tournament_published' ? TOURNAMENT_PUBLISHED_ERROR
          : result.code === 'not_found' || result.code === 'not_owner' ? NOT_FOUND_ERROR
            : MANUAL_ADJUST_ROLLED_BACK;
      return { error, savedAt: null, matchCount: 0,
        ...(result.code === 'court_overlap_active' && { activeCourtOverlap: true as const }) };
    }

    // The write is already confirmed, even if cache invalidation fails.
    try { revalidateGeneratedSchedule(auth.detail.id, auth.divisions); } catch {}
    return { error: null, savedAt: Date.now(), matchCount };
  } catch {
    return { error: submitted ? MANUAL_ADJUST_UNKNOWN : MANUAL_ADJUST_RELOAD, savedAt: null, matchCount: 0 };
  }
}

const DRAW_REASON_MAX_LENGTH = 200;

function redrawStageFailureMessage(code: RedrawStageFailureCode): string {
  switch (code) {
    case 'not_found':
      return NOT_FOUND_ERROR;
    case 'stale_revision':
      return SCHEDULE_DRIFT_ERROR;
    case 'tournament_published':
      return TOURNAMENT_PUBLISHED_ERROR;
    case 'invalid_reason':
      return `請填寫重新抽籤原因（1–${DRAW_REASON_MAX_LENGTH} 字）。`;
    case 'affected_results':
      return '無法重新抽籤，因為受影響階段已有比分、進行中或已結束的比賽。';
    case 'draw_not_found':
      return '這個階段尚未有可重新抽籤的快照。';
    case 'version_exhausted':
      return '抽籤版本已達上限，請聯絡管理員。';
    case 'invalid_payload':
    case 'invalid_transaction_state':
    case 'unknown':
      return GENERIC_ERROR;
  }
}

/** Owner-only redraw for a stage whose entrants are already known. */
export async function redrawStage(formData: FormData): Promise<StageWriteState> {
  const stageId = parseStageId(formData.get('stageId'));
  const rawReason = formData.get('reason');
  const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (stageId === null) return { error: NOT_FOUND_ERROR, savedAt: null };
  if (reason.length < 1 || reason.length > DRAW_REASON_MAX_LENGTH) {
    return { error: redrawStageFailureMessage('invalid_reason'), savedAt: null };
  }

  const auth = await safelyAuthoriseIds(
    formData.get('tournamentId'),
    formData.get('divisionId'),
  );
  if (!auth.ok) return { error: auth.error, savedAt: null };

  let expectedRevision: number;
  let stages: Awaited<ReturnType<typeof listStagesForDivision>>;
  let teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  let snapshots: Awaited<ReturnType<typeof listCurrentDrawSnapshots>>;
  try {
    // The CAS token is captured before loading any data used for the redraw.
    expectedRevision = await readScheduleRevision(auth.detail.id);
    [stages, teams, snapshots] = await Promise.all([
      listStagesForDivision(auth.detail.id, auth.division.id),
      listTeamsForDivision(auth.detail.id, auth.division.id),
      listCurrentDrawSnapshots(auth.detail.id),
    ]);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  const stageIndex = stages.findIndex((stage) => stage.id === stageId);
  if (stageIndex < 0) return { error: NOT_FOUND_ERROR, savedAt: null };
  if (stageIndex !== 0) {
    return { error: '只有進場隊伍已確定的階段可以重新抽籤。', savedAt: null };
  }

  const stage = stages[stageIndex];
  if (snapshots[stage.id] === undefined) {
    return { error: redrawStageFailureMessage('draw_not_found'), savedAt: null };
  }
  if (stage.format !== 'round_robin' && stage.format !== 'single_elim' &&
      stage.format !== 'double_elim' && stage.format !== 'group_double_elim' &&
      !(stage.format === 'swiss' && stage.stageOrder === 1)) {
    return { error: '這個賽制沒有可重新抽籤的快照。', savedAt: null };
  }

  const entrantCount = teams.length;
  const checked = validateStageConfig(stage.name, stage.config, {
    entrantCount,
    isLastStage: stageIndex === stages.length - 1,
  });
  if (!checked.ok) return { error: `階段設定有問題：${checked.error}`, savedAt: null };

  const entrants: Team[] = teams.map((team) => ({
    id: team.id,
    name: team.name,
    org: team.org,
    seed: team.seed,
  }));

  let snapshot: DrawSnapshot | null;
  try {
    snapshot = drawStageSnapshot(stage, entrants, cryptoRng());
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (snapshot === null) {
    return { error: '這個階段沒有啟用可保存的分組抽籤。', savedAt: null };
  }

  const result = await redrawStageAtomically(
    auth.detail.id,
    stage.id,
    expectedRevision,
    reason,
    snapshot,
  );
  if (!result.ok) return { error: redrawStageFailureMessage(result.code), savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);
  await sweepAfterWrite(auth.detail.id);
  return { error: null, savedAt: Date.now() };
}

const CONCURRENT_EDIT_ERROR = '資料已被其他畫面更新，請重新整理。';

const SETUP_DRAW_NOT_FIRST_ERROR = '只有第 1 階段可以在產生賽程前抽籤。';

interface SetupDrawContext {
  auth: AuthorisedDivision;
  expectedRevision: number;
  stage: StageRecord;
  isLastStage: boolean;
  teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  snapshots: Awaited<ReturnType<typeof listCurrentDrawSnapshots>>;
}

/**
 * Everything a setup-draw write needs, read after capturing the CAS token. The
 * stage is looked up inside the division, must be its first stage and the
 * division must have no match yet (the database checks all of this again).
 */
async function loadSetupDrawContext(
  formData: FormData,
): Promise<SetupDrawContext | { error: string }> {
  const stageId = parseStageId(formData.get('stageId'));
  if (stageId === null) return { error: NOT_FOUND_ERROR };

  const auth = await safelyAuthoriseIds(
    formData.get('tournamentId'),
    formData.get('divisionId'),
  );
  if (!auth.ok) return { error: auth.error };

  try {
    const expectedRevision = await readScheduleRevision(auth.detail.id);
    const [stages, teams, snapshots, matches] = await Promise.all([
      listStagesForDivision(auth.detail.id, auth.division.id),
      listTeamsForDivision(auth.detail.id, auth.division.id),
      listCurrentDrawSnapshots(auth.detail.id),
      listMatchesForDivision(auth.detail.id, auth.division.id),
    ]);
    const index = stages.findIndex((stage) => stage.id === stageId);
    if (index < 0) return { error: NOT_FOUND_ERROR };
    if (index !== 0) return { error: SETUP_DRAW_NOT_FIRST_ERROR };
    if (matches.length > 0) return { error: stageDrawFailureMessage('existing_matches') };
    return {
      auth,
      expectedRevision,
      stage: stages[index],
      isLastStage: stages.length === 1,
      teams,
      snapshots,
    };
  } catch {
    return { error: GENERIC_ERROR };
  }
}

/**
 * Draw (or redraw) stage 1 on the stage page, before any match exists. The
 * snapshot is built by the same function as the post-schedule redraw and the
 * schedule later reuses it as is. Writes nothing but the draw.
 */
export async function drawStageAtSetup(formData: FormData): Promise<StageWriteState> {
  const loaded = await loadSetupDrawContext(formData);
  if ('error' in loaded) return { error: loaded.error, savedAt: null };
  const { auth, expectedRevision, stage, isLastStage, teams, snapshots } = loaded;

  if (!isStageSetupDrawable(stage)) {
    return { error: stageDrawFailureMessage('stage_not_drawable'), savedAt: null };
  }
  const checked = validateStageConfig(stage.name, stage.config, {
    entrantCount: teams.length,
    isLastStage,
  });
  if (!checked.ok) return { error: `階段設定有問題：${checked.error}`, savedAt: null };

  let snapshot: DrawSnapshot | null;
  try {
    snapshot = drawStageSnapshot(stage, teams.map((team) => ({
      id: team.id,
      name: team.name,
      org: team.org,
      seed: team.seed,
    })), cryptoRng());
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (snapshot === null) return { error: stageDrawFailureMessage('stage_not_drawable'), savedAt: null };

  const result = await saveStageDrawAtomically(
    { tournamentId: auth.detail.id, divisionId: auth.division.id, stageId: stage.id },
    expectedRevision,
    snapshots[stage.id] === undefined ? 'draw' : 'redraw',
    null,
    snapshot,
  );
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);
  return { error: null, savedAt: Date.now() };
}

/**
 * Hand-adjust stage 1's setup draw by swapping teams. Unlike
 * `adjustStageAndSchedule` there is no schedule to rebuild.
 */
export async function adjustStageDrawAtSetup(formData: FormData): Promise<AdjustStageWriteState> {
  const fail = (error: string): AdjustStageWriteState => ({ error, savedAt: null, matchCount: 0 });

  const rawReason = formData.get('reason');
  // The database wants a single line; fold any line break the textarea allowed.
  const detail = typeof rawReason === 'string'
    ? rawReason.replace(/\p{Cc}+/gu, ' ').trim()
    : '';
  if (detail.length > STAGE_DRAW_DETAIL_MAX_LENGTH) {
    return fail(`說明最多 ${STAGE_DRAW_DETAIL_MAX_LENGTH} 字。`);
  }

  let candidate: DrawSnapshot | null = null;
  const rawSnapshot = formData.get('snapshot');
  if (typeof rawSnapshot === 'string') {
    try {
      candidate = readDrawSnapshot(JSON.parse(rawSnapshot));
    } catch {
      candidate = null;
    }
  }
  if (candidate === null || candidate.adjusted !== true) {
    return fail('手動調整的分組或對戰資料無效，請重新整理後再試。');
  }

  const loaded = await loadSetupDrawContext(formData);
  if ('error' in loaded) return fail(loaded.error);
  const { auth, expectedRevision, stage, teams, snapshots } = loaded;

  const current = snapshots[stage.id];
  if (current === undefined) return fail(stageDrawFailureMessage('draw_not_found'));
  try {
    const records = await listCurrentDrawRecords(auth.detail.id);
    if (await readScheduleRevision(auth.detail.id) !== expectedRevision ||
        String(records[stage.id]?.drawVersion) !== formData.get('expectedDrawVersion')) {
      return fail(CONCURRENT_EDIT_ERROR);
    }
  } catch {
    return fail(GENERIC_ERROR);
  }
  if (!isStageAvailableForManualAdjustment(
    stage,
    current,
    teams.map((team) => team.id),
    [],
    auth.detail.isPublic || auth.detail.publishedAt !== null,
  )) {
    return fail('目前階段不符合手動調整條件，請重新整理後再試。');
  }
  if (!isSnapshotProducedBySwaps(current, candidate)) {
    return fail('手動調整必須由目前快照交換位置產生，請重新整理後再試。');
  }

  const result = await saveStageDrawAtomically(
    { tournamentId: auth.detail.id, divisionId: auth.division.id, stageId: stage.id },
    expectedRevision,
    'adjust',
    detail === '' ? null : detail,
    candidate,
  );
  if (!result.ok) return fail(result.error);

  revalidateDivisionStages(auth.detail.id, auth.division.id);
  return { error: null, savedAt: Date.now(), matchCount: 0 };
}

/** Cancel stage 1's setup draw; the schedule will draw again when generated. */
export async function clearStageDraw(formData: FormData): Promise<StageWriteState> {
  const loaded = await loadSetupDrawContext(formData);
  if ('error' in loaded) return { error: loaded.error, savedAt: null };
  const { auth, expectedRevision, stage, snapshots } = loaded;

  if (snapshots[stage.id] === undefined) {
    return { error: stageDrawFailureMessage('draw_not_found'), savedAt: null };
  }

  const result = await clearStageDrawAtomically(
    { tournamentId: auth.detail.id, divisionId: auth.division.id, stageId: stage.id },
    expectedRevision,
  );
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);
  return { error: null, savedAt: Date.now() };
}

/**
 * Draw the next round of a Swiss stage.
 *
 * Swiss is the one format whose later rounds cannot exist up front: they pair by
 * current standing, so the draw is a function of results that have not been
 * entered yet. Everything that decides whether this is allowed — and everything
 * that decides where the new round sits on the clock — is in
 * `planSwissNextRound`; this only re-checks ownership, gathers the inputs and
 * writes.
 */
export async function drawSwissRound(
  _previousState: StageWriteState,
  formData: FormData,
): Promise<SwissRoundWriteState> {
  const auth = await authorise(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const stageId = parseStageId(formData.get('stageId'));

  if (stageId === null) return { error: GENERIC_ERROR, savedAt: null };

  let expectedRevision: number;
  let stages: Awaited<ReturnType<typeof listStages>>;
  let teams: Awaited<ReturnType<typeof listTeamsForDivision>>;
  let matches: Awaited<ReturnType<typeof listScoredMatches>>;
  let entries: Awaited<ReturnType<typeof listStageEntriesForDivision>>;
  let schedule: Awaited<ReturnType<typeof readEventSchedule>>;
  let withdrawals: { teamId: string }[] | null;

  try {
    // This CAS token must precede every input read used to plan the pairing.
    expectedRevision = await readScheduleRevision(auth.detail.id);
    let courtSharing: Awaited<ReturnType<typeof readSchedulePolicy>>;
    [stages, teams, matches, entries, schedule, courtSharing, withdrawals] = await Promise.all([
      // Pairing still belongs to this division, but court occupancy belongs to
      // the tournament. The planner needs every stage and match so it can apply
      // each existing match's own duration and avoid sibling-division bookings.
      listStages(auth.detail.id),
      listTeamsForDivision(auth.detail.id, auth.division.id),
      listScoredMatches(auth.detail.id),
      listStageEntriesForDivision(auth.detail.id, auth.division.id),
      readEventSchedule(auth.detail.id),
      // 共用場地排法（#44）：在 CAS token 之後讀。
      readSchedulePolicy(auth.detail.id),
      import('@/lib/teams/withdrawal')
        .then(({ listTeamWithdrawals }) => listTeamWithdrawals(auth.detail.id))
        .catch(() => null),
    ]);
    schedule = { ...schedule, courtSharing };
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  if (withdrawals === null) return { error: SWISS_WITHDRAWAL_READ_ERROR, savedAt: null };

  const stage = stages.find((entry) => entry.id === stageId);

  if (stage === undefined) {
    return { error: '找不到這個賽制階段，請重新整理頁面。', savedAt: null };
  }

  const division = schedule.divisions.find((entry) => entry.id === auth.division.id);

  if (division === undefined) return { error: NO_DIVISION_ERROR, savedAt: null };

  const planned = planSwissNextRound({
    tournamentId: auth.detail.id,
    stage,
    stages,
    matches,
    teams: swissStageField(stage.id, entries, matches, teams),
    withdrawnTeamIds: new Set(withdrawals.map(({ teamId }) => teamId)),
    division,
    resources: schedule,
  });

  if (!planned.ok) return { error: planned.error, savedAt: null };

  if (auth.detail.publishedAt != null) {
    const rows = new Map(planned.value.rows.map((row) => [row.match_key, row]));
    const refs = new Set<string>();
    const projected = matches.map((match) => {
      const row = match.stageId === stage.id ? rows.get(match.matchKey) : undefined;
      if (!row || row.match_no == null || !isSwissReservation(match)) return match;
      refs.add(matchRef(match.stageId, match.matchKey));
      return { ...match, teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null };
    });
    if (refs.size) {
      const warningRevision = formData.get('warningRevision');
      let currentRevision: number;
      try {
        currentRevision = await readScheduleRevision(auth.detail.id);
      } catch {
        return { error: GENERIC_ERROR, savedAt: null };
      }
      if (currentRevision !== expectedRevision
        || (warningRevision !== null && warningRevision !== String(expectedRevision))) {
        return { error: '賽程已更新，請重新整理後再抽下一輪。', savedAt: null };
      }
      const { warnings } = assessManualSchedule({
        stages, matches: projected, resources: schedule, divisions: schedule.divisions,
        eventDate: schedule.days[0]?.date ?? null, teamNames: new Map(teams.map(({ id, name }) => [id, name])),
      }, { refs, teamBufferOnly: true });
      const { requireWarningConfirmation } = await import('@/lib/stages/schedule-edit-repository');
      const confirmation = requireWarningConfirmation(auth.detail.id, expectedRevision, [stageId, planned.value.rows], warnings, formData.get('warningKey'));
      if (confirmation) return { ...confirmation, error: null, savedAt: null };
    }
  }

  const written = await persistSwissRoundAtomically(
    auth.detail.id,
    auth.division.id,
    stage.id,
    expectedRevision,
    planned.value.rows,
  );

  if (!written.ok) return { error: written.error, savedAt: null };

  revalidateDivisionStages(auth.detail.id, auth.division.id);

  await sweepAfterWrite(auth.detail.id);
  return { error: null, savedAt: Date.now() };
}

/** Withdraw exactly the round and revision the organizer confirmed. */
export async function withdrawSwissRound(_previous: StageWriteState, formData: FormData): Promise<StageWriteState> {
  const auth = await authorise(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const stageId = parseStageId(formData.get('stageId'));
  const revision = parseExpectedRevision(formData.get('schedule_revision'));
  const round = parseExpectedRevision(formData.get('round'));
  if (stageId === null) return { error: swissWithdrawMessage('not_found'), savedAt: null };
  if (round === null || round < 2 || round > 2147483647) return { error: swissWithdrawMessage('not_latest_round'), savedAt: null };
  if (revision === null) return { error: swissWithdrawMessage('stale_revision'), savedAt: null };
  if (revision >= Number.MAX_SAFE_INTEGER) return { error: swissWithdrawMessage('version_exhausted'), savedAt: null };

  const tournamentId = auth.detail.id;
  const divisionId = auth.division.id;
  try {
    const result = await withdrawSwissRoundAtomically(tournamentId, divisionId, stageId, round, revision);
    if (!result.ok) return { error: result.error, savedAt: null };
  } catch {
    return { error: swissWithdrawMessage('unknown'), savedAt: null };
  }

  revalidateDivisionStages(tournamentId, divisionId);
  revalidatePath(`/board/${tournamentId}`);
  revalidatePath(divisionBracketPath(tournamentId, divisionId));
  revalidatePath(divisionStandingsPath(tournamentId, divisionId));
  return { error: null, savedAt: Date.now() };
}

/** Selected stage view plus the broad routes whose output depends on stages. */
function revalidateDivisionStages(id: string, divisionId: string): void {
  revalidatePath(`/t/${id}/d/${divisionId}/stages`);
  revalidatePath(`/t/${id}/stages`);
  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  revalidatePath(`/t/${id}/schedule`);
  revalidatePath(`/t/${id}/bracket`);
  revalidatePath(`/t/${id}/standings`);
  revalidatePath(`/t/${id}/summary`);
}

/** Event-wide generation can re-time every known division. */
function revalidateGeneratedSchedule(
  id: string,
  divisions: readonly { id: string }[],
): void {
  for (const division of divisions) {
    revalidatePath(divisionStagesPath(id, division.id));
    revalidatePath(divisionBracketPath(id, division.id));
    revalidatePath(divisionStandingsPath(id, division.id));
  }

  revalidatePath(`/t/${id}/stages`);
  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  revalidatePath(`/t/${id}/schedule`);
  revalidatePath(`/t/${id}/bracket`);
  revalidatePath(`/t/${id}/standings`);
  revalidatePath(`/t/${id}/summary`);
}
