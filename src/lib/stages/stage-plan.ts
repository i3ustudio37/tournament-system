/**
 * Pure Stage Plan validation and preview.
 *
 * The client uses this model for immediate feedback, and the server re-runs the
 * same function before persistence.  Match counts come from the real engine
 * generators; this module never carries a second set of bracket formulas.
 */

import {
  CROSS_GROUP_RULES,
  FINAL_RANKING_RULES,
  tiebreakRuleAllowed,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  generateSwissRound1,
  isWalkover,
  occupancyMinutes,
  type GeneratedBracket,
  type StageConfig,
} from '@/lib/engine';
import { isRoundRobinCycleCount, ROUND_ROBIN_CYCLES_ENABLED } from '@/lib/engine/round-robin-cycles';
import { parseTiebreakOrder, readSwissByeScores } from '@/lib/engine/tiebreak-order';

import {
  bracketFieldSizeForAdvancement,
  defaultStageConfig,
  defaultPairingRule,
  acceptsNewPairing,
  sourceAdvancesEveryGroupDoubleElimEntrant,
  DOUBLE_ELIM_PLACEMENT_SCOPES,
  GRAND_FINAL_MODES,
  PLACEMENT_SCOPES,
  STAGE_FORMATS,
  TIE_MODES,
  TIME_MODES,
  validateStageConfig,
  validateStagePlanConfig,
  newStageTiebreakRule,
  type FieldName,
  type StageContext,
} from './config';
import { describeMatchKey } from './labels';
import { placeholderEntrants } from './types';

export interface StagePlanDraft {
  divisionId: string;
  expectedRevision: number;
  stages: readonly StagePlanItem[];
}

export interface StagePlanItem {
  clientKey: string;
  existingStageId: string | null;
  name: string;
  config: StageConfig;
}

export type StagePlanErrorField = FieldName | 'stages' | 'clientKey';

export interface StagePlanError {
  clientKey: string | null;
  field: StagePlanErrorField;
  message: string;
  errorSource?: 'previousAdvanceCount';
}

export interface StagePlanPreviewStage {
  clientKey: string;
  existingStageId: string | null;
  name: string;
  config: StageConfig;
  entrantCount: number | null;
  advanceCount: number | null;
  matchCount: number | null;
  playableMatchCount: number | null;
  /** Total court occupancy across every generated match. */
  courtMinutes: number | null;
  placementMatches: { key: string; label: string }[];
  totalRounds: number | null;
}

export interface StagePlanPreviewTransition {
  fromClientKey: string;
  toClientKey: string;
  advanceCount: number | null;
}

export interface StagePlanPreview {
  valid: boolean;
  errors: StagePlanError[];
  stages: StagePlanPreviewStage[];
  transitions: StagePlanPreviewTransition[];
}

export type StagePlanPreset =
  | 'qualifying-final'
  | 'qualifying-semifinal-final'
  | 'custom';

const INVALID_DRAFT_ERROR = '階段規劃資料不正確，請重新整理後再試一次。';
const OVERSIZED_DRAFT_ERROR = '階段規劃資料過大，請減少階段數量後再試一次。';
const MAX_DRAFT_BYTES = 65_536;
export const STAGE_PLAN_MAX_STAGE_COUNT = 16;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  const allowed = new Set([...required, ...optional]);
  return required.every((key) => key in value) && Object.keys(value).every((key) => allowed.has(key));
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function parseTimeConfig(value: unknown): StageConfig['time'] | null {
  if (!isRecord(value) || !TIME_MODES.includes(value.mode as StageConfig['time']['mode'])) {
    return null;
  }
  if (!isInteger(value.bufferMinutes)) return null;

  if (value.mode === 'ends') {
    if (
      !hasExactKeys(value, ['mode', 'endsLimit', 'minutesPerEnd', 'bufferMinutes']) ||
      !isInteger(value.endsLimit) ||
      !isInteger(value.minutesPerEnd)
    ) {
      return null;
    }
    return {
      mode: 'ends',
      endsLimit: value.endsLimit,
      minutesPerEnd: value.minutesPerEnd,
      bufferMinutes: value.bufferMinutes,
    };
  }

  const validKeys = value.mode === 'timed'
    ? hasOnlyKeys(value, ['mode', 'minutes', 'bufferMinutes'], ['extraEnds'])
    : hasExactKeys(value, ['mode', 'minutes', 'bufferMinutes']);
  if (!validKeys || !isInteger(value.minutes) ||
      (value.extraEnds !== undefined && ![0, 1, 2].includes(value.extraEnds as number))) {
    return null;
  }
  return {
    mode: value.mode as 'timed' | 'open',
    minutes: value.minutes,
    bufferMinutes: value.bufferMinutes,
    ...(value.extraEnds === undefined ? {} : { extraEnds: value.extraEnds as 0 | 1 | 2 }),
  };
}

function parseConfig(value: unknown): StageConfig | null {
  if (!isRecord(value) || !STAGE_FORMATS.includes(value.format as StageConfig['format'])) {
    return null;
  }
  if (!isInteger(value.pointsToWin) || !(value.advanceCount === null || isInteger(value.advanceCount))) {
    return null;
  }
  const { forfeitWinScore, forfeitLoseScore } = value;
  if (forfeitWinScore !== undefined && (
    !isInteger(forfeitWinScore) || forfeitWinScore < 1 || forfeitWinScore > value.pointsToWin
  )) return null;
  if (forfeitLoseScore !== undefined && (
    !isInteger(forfeitLoseScore) || forfeitLoseScore < 0 || forfeitLoseScore >= (forfeitWinScore ?? value.pointsToWin)
  )) return null;

  const time = parseTimeConfig(value.time);
  if (time === null) return null;
  if (value.allowDraws !== undefined && (value.format !== 'round_robin' ||
      typeof value.allowDraws !== 'boolean' || (value.allowDraws && time.mode === 'open'))) return null;
  if (
    value.pairingRule !== undefined && value.pairingRule !== 'avoid-v1' &&
    value.pairingRule !== 'crossover-v1' && value.pairingRule !== 'draw-v1'
  ) return null;
  if (value.byeRule !== undefined && value.byeRule !== 'draw' && value.byeRule !== 'fill-best-next') return null;
  const pairingRule: Pick<StageConfig, 'pairingRule'> = value.pairingRule === undefined
    ? {}
    : { pairingRule: value.pairingRule as StageConfig['pairingRule'] };
  const byeRule: Pick<StageConfig, 'byeRule'> = value.byeRule === undefined
    ? {}
    : { byeRule: value.byeRule as StageConfig['byeRule'] };

  // Optional per-group advance counts (rr / gde only). Elements are checked
  // here as integers; sum, length and group-size rules belong to the validator.
  if (
    value.groupAdvanceCounts !== undefined &&
    (!Array.isArray(value.groupAdvanceCounts) ||
      value.groupAdvanceCounts.length > 32 ||
      !value.groupAdvanceCounts.every(isInteger))
  ) return null;
  const groupAdvanceCounts: Pick<StageConfig, 'groupAdvanceCounts'> = value.groupAdvanceCounts === undefined
    ? {}
    : { groupAdvanceCounts: [...(value.groupAdvanceCounts as number[])] };

  // #19 ranking keys. Which formats may carry which is enforced by the key
  // lists below; the last-stage rule belongs to the validator.
  if (
    // Round robin: the three named rules; Swiss: diff-v1 or a swiss-v1 string (#67).
    (value.tiebreakRule !== undefined &&
      !(
        (value.format === 'round_robin' || value.format === 'swiss') &&
        tiebreakRuleAllowed(value.format, value.tiebreakRule)
      )) ||
    (value.crossGroupRule !== undefined && !CROSS_GROUP_RULES.includes(value.crossGroupRule as never)) ||
    (value.finalRankingRule !== undefined && !FINAL_RANKING_RULES.includes(value.finalRankingRule as never))
  ) return null;
  const ranking = (keys: readonly ('tiebreakRule' | 'crossGroupRule' | 'finalRankingRule')[]) =>
    Object.fromEntries(
      keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]),
    ) as Pick<StageConfig, 'tiebreakRule' | 'crossGroupRule' | 'finalRankingRule'>;

  const common = ['format', 'pointsToWin', 'time', 'advanceCount'] as const;
  const optional = ['forfeitWinScore', 'forfeitLoseScore'] as const;
  const scoring = {
    pointsToWin: value.pointsToWin,
    ...(forfeitWinScore === undefined ? {} : { forfeitWinScore }),
    ...(forfeitLoseScore === undefined ? {} : { forfeitLoseScore }),
    time,
  };
  switch (value.format) {
    case 'round_robin': {
      const { cycleCount } = value;
      if (
        !hasOnlyKeys(
          value,
          [...common, 'groupCount'],
          [
            ...optional, 'groupMethod', 'sameUnit', 'pairingRule', 'groupAdvanceCounts', 'allowDraws', 'cycleCount',
            'tiebreakRule', 'crossGroupRule', 'finalRankingRule',
          ],
        ) ||
        (cycleCount !== undefined &&
          (!isRoundRobinCycleCount(cycleCount) || (!ROUND_ROBIN_CYCLES_ENABLED && cycleCount > 1))) ||
        !isInteger(value.groupCount) ||
        (value.groupMethod !== undefined && value.groupMethod !== 'random' && value.groupMethod !== 'seed') ||
        (value.sameUnit !== undefined && value.sameUnit !== 'separate' && value.sameUnit !== 'allow')
      ) {
        return null;
      }
      return {
        format: 'round_robin',
        ...(value.allowDraws === undefined ? {} : { allowDraws: value.allowDraws as boolean }),
        ...(cycleCount === undefined ? {} : { cycleCount }),
        ...scoring,
        advanceCount: value.advanceCount,
        groupCount: value.groupCount,
        ...pairingRule,
        ...groupAdvanceCounts,
        ...(value.groupMethod === undefined ? {} : { groupMethod: value.groupMethod }),
        ...(value.sameUnit === undefined ? {} : { sameUnit: value.sameUnit }),
        ...ranking(['tiebreakRule', 'crossGroupRule', 'finalRankingRule']),
      };
    }
    case 'swiss': {
      const byeScores = readSwissByeScores(scoring.pointsToWin, value);
      if (
        !hasOnlyKeys(value, [...common, 'roundCount'], [
          ...optional, 'pairingRule', 'tiebreakRule', 'finalRankingRule', 'byeWinScore', 'byeLoseScore',
        ]) ||
        !isInteger(value.roundCount) ||
        value.byeWinScore !== byeScores.byeWinScore || value.byeLoseScore !== byeScores.byeLoseScore ||
        ((value.byeWinScore !== undefined || value.byeLoseScore !== undefined) &&
          parseTiebreakOrder(value.tiebreakRule)?.kind !== 'swiss-v3')
      ) {
        return null;
      }
      return {
        format: 'swiss',
        ...scoring,
        ...byeScores,
        advanceCount: value.advanceCount,
        roundCount: value.roundCount,
        ...pairingRule,
        ...ranking(['tiebreakRule', 'finalRankingRule']),
      };
    }
    case 'single_elim':
      if (
        !hasOnlyKeys(
          value,
          [...common, 'placementScope'],
          [...optional, 'tieMode', 'pairingRule', 'byeRule', 'finalRankingRule'],
        ) ||
        !PLACEMENT_SCOPES.includes(value.placementScope as never) ||
        (value.tieMode !== undefined && !TIE_MODES.includes(value.tieMode as never))
      ) {
        return null;
      }
      return {
        format: 'single_elim',
        ...scoring,
        advanceCount: value.advanceCount,
        placementScope: value.placementScope as StageConfig['placementScope'],
        ...pairingRule,
        ...byeRule,
        ...(value.tieMode === undefined ? {} : { tieMode: value.tieMode as StageConfig['tieMode'] }),
        ...ranking(['finalRankingRule']),
      };
    case 'double_elim':
      if (
        !hasOnlyKeys(
          value,
          [...common, 'grandFinal', 'placementScope'],
          [...optional, 'placementRule', 'tieMode', 'pairingRule', 'byeRule', 'finalRankingRule'],
        ) ||
        !GRAND_FINAL_MODES.includes(value.grandFinal as never) ||
        (value.placementRule !== undefined && value.placementRule !== 'band') ||
        (value.tieMode !== undefined && !TIE_MODES.includes(value.tieMode as never)) ||
        (value.tieMode === 'tie' && value.placementRule !== 'band') ||
        !(value.placementRule === 'band' ? PLACEMENT_SCOPES : DOUBLE_ELIM_PLACEMENT_SCOPES)
          .includes(value.placementScope as never)
      ) {
        return null;
      }
      return {
        format: 'double_elim',
        ...scoring,
        advanceCount: value.advanceCount,
        grandFinal: value.grandFinal as 'none' | 'single' | 'reset',
        placementScope: value.placementScope as StageConfig['placementScope'],
        ...pairingRule,
        ...byeRule,
        ...(value.placementRule === undefined ? {} : { placementRule: 'band' as const }),
        ...(value.tieMode === undefined ? {} : { tieMode: value.tieMode as StageConfig['tieMode'] }),
        ...ranking(['finalRankingRule']),
      };
    case 'group_double_elim':
      if (
        !hasOnlyKeys(
          value,
          [
            ...common,
            'groupCount',
            'groupMethod',
            'sameUnit',
            'placementRule',
            'tieMode',
            'placementScope',
          ],
          [...optional, 'pairingRule', 'groupAdvanceCounts', 'crossGroupRule'],
        ) ||
        !isInteger(value.groupCount) ||
        (value.groupMethod !== 'random' && value.groupMethod !== 'seed') ||
        (value.sameUnit !== 'separate' && value.sameUnit !== 'allow') ||
        value.placementRule !== 'band' ||
        !TIE_MODES.includes(value.tieMode as never) ||
        !PLACEMENT_SCOPES.includes(value.placementScope as never)
      ) {
        return null;
      }
      return {
        format: 'group_double_elim',
        ...scoring,
        advanceCount: value.advanceCount,
        groupCount: value.groupCount,
        groupMethod: value.groupMethod,
        sameUnit: value.sameUnit,
        placementRule: 'band',
        tieMode: value.tieMode as StageConfig['tieMode'],
        placementScope: value.placementScope as StageConfig['placementScope'],
        ...pairingRule,
        ...groupAdvanceCounts,
        ...ranking(['crossGroupRule']),
      };
    default:
      return null;
  }
}

export type ParseStagePlanDraftResult =
  | { ok: true; value: StagePlanDraft }
  | { ok: false; error: string };

/** Parse the untrusted JSON transported by the planner's Server Action form. */
export function parseStagePlanDraft(raw: unknown): ParseStagePlanDraftResult {
  if (typeof raw !== 'string') return { ok: false, error: INVALID_DRAFT_ERROR };
  if (new TextEncoder().encode(raw).length > MAX_DRAFT_BYTES) {
    return { ok: false, error: OVERSIZED_DRAFT_ERROR };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { ok: false, error: INVALID_DRAFT_ERROR };
  }

  if (
    !isRecord(decoded) ||
    !hasExactKeys(decoded, ['divisionId', 'expectedRevision', 'stages']) ||
    !isUuid(decoded.divisionId) ||
    !isInteger(decoded.expectedRevision) ||
    decoded.expectedRevision < 0 ||
    !Array.isArray(decoded.stages) ||
    decoded.stages.length < 1 ||
    decoded.stages.length > STAGE_PLAN_MAX_STAGE_COUNT
  ) {
    return { ok: false, error: INVALID_DRAFT_ERROR };
  }

  const stages: StagePlanItem[] = [];
  for (const value of decoded.stages) {
    if (
      !isRecord(value) ||
      !hasExactKeys(value, ['clientKey', 'existingStageId', 'name', 'config']) ||
      typeof value.clientKey !== 'string' ||
      value.clientKey.length < 1 ||
      value.clientKey.length > 128 ||
      !(value.existingStageId === null || isUuid(value.existingStageId)) ||
      typeof value.name !== 'string'
    ) {
      return { ok: false, error: INVALID_DRAFT_ERROR };
    }
    const isNewStage = value.existingStageId === null;
    const configValue =
      isNewStage &&
      isRecord(value.config) &&
      value.config.format === 'double_elim' &&
      value.config.placementRule === undefined
        ? { ...value.config, placementRule: 'band' }
        : value.config;
    const config = parseConfig(configValue);
    if (config === null) return { ok: false, error: INVALID_DRAFT_ERROR };
    if (isNewStage) {
      const sourceConfig = stages.at(-1)?.config;
      const context = {
        entrantCount: sourceConfig?.advanceCount ?? null,
        isLastStage: false,
        sourceConfig,
      };
      if (
        acceptsNewPairing(config.format, context) &&
        (config.pairingRule === undefined || config.pairingRule === 'avoid-v1')
      ) {
        config.pairingRule = defaultPairingRule(config.format, context);
      } else {
        config.pairingRule ??= 'avoid-v1';
      }
      if (config.format === 'round_robin') {
        config.groupMethod ??= 'random';
        config.sameUnit ??= 'separate';
      }
      if (config.format === 'swiss') config.tiebreakRule ??= newStageTiebreakRule('swiss');
      if (config.format === 'double_elim') config.placementRule ??= 'band';
      if (config.format === 'single_elim' || config.format === 'double_elim') {
        config.tieMode ??= 'playoff';
      }
    }
    stages.push({
      clientKey: value.clientKey,
      existingStageId: value.existingStageId,
      name: value.name,
      config,
    });
  }

  return {
    ok: true,
    value: {
      divisionId: decoded.divisionId,
      expectedRevision: decoded.expectedRevision,
      stages,
    },
  };
}

function generateBracket(config: StageConfig, entrantCount: number): GeneratedBracket {
  const entrants = placeholderEntrants(entrantCount);

  switch (config.format) {
    case 'round_robin':
      return generateRoundRobin(entrants, config);
    case 'swiss':
      return generateSwissRound1(entrants, config);
    case 'single_elim':
      return generateSingleElimination(entrants, config);
    case 'double_elim':
      return generateDoubleElimination(entrants, config);
    case 'group_double_elim':
      return generateGroupDoubleElimination(entrants, config);
  }
}

function usableAdvanceCount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 2
    ? value
    : null;
}

/**
 * Identify only the stored stages that genuinely depend on the historical
 * two-team double-elimination exception. The returned ids are derived from a
 * trusted server snapshot; an incoming draft cannot opt itself into legacy
 * validation merely by carrying an existing id.
 */
export function findLegacyTwoTeamDoubleEliminationStageIds(
  stages: readonly StagePlanItem[],
  rosterCount: number | null,
): ReadonlySet<string> {
  const stageIds = new Set<string>();
  let entrantCount = rosterCount;

  for (const stage of stages) {
    if (
      entrantCount === 2 &&
      stage.existingStageId !== null &&
      stage.config.format === 'double_elim'
    ) {
      stageIds.add(stage.existingStageId);
    }
    entrantCount = usableAdvanceCount(stage.config.advanceCount);
  }

  return stageIds;
}

/** Validate one linear plan and derive the exact preview shown above the cards. */
export function buildStagePlanPreview(
  draft: StagePlanDraft,
  rosterCount: number | null,
  options: {
    legacyTwoTeamDoubleEliminationStageIds?: ReadonlySet<string>;
  } = {},
): StagePlanPreview {
  const errors: StagePlanError[] = [];
  const stages: StagePlanPreviewStage[] = [];
  const transitions: StagePlanPreviewTransition[] = [];

  if (draft.stages.length === 0) {
    errors.push({
      clientKey: null,
      field: 'stages',
      message: '階段規劃至少需要一個階段。',
    });
  }

  if (draft.stages.length > STAGE_PLAN_MAX_STAGE_COUNT) {
    errors.push({
      clientKey: null,
      field: 'stages',
      message: `階段規劃最多只能有 ${STAGE_PLAN_MAX_STAGE_COUNT} 個階段。`,
    });
  }

  if (rosterCount === null) {
    errors.push({
      clientKey: null,
      field: 'stages',
      message: '組別隊伍數尚未確定，可以編輯草稿，但目前不能套用階段規劃。',
    });
  }

  const keyCounts = new Map<string, number>();
  for (const stage of draft.stages) {
    keyCounts.set(stage.clientKey, (keyCounts.get(stage.clientKey) ?? 0) + 1);
  }

  let entrantCount = rosterCount;

  draft.stages.forEach((stage, index) => {
    const isLastStage = index === draft.stages.length - 1;
    let stageValid = true;

    if (stage.clientKey.trim().length === 0) {
      errors.push({
        clientKey: stage.clientKey,
        field: 'clientKey',
        message: '階段草稿識別碼不可空白。',
      });
      stageValid = false;
    } else if ((keyCounts.get(stage.clientKey) ?? 0) > 1) {
      errors.push({
        clientKey: stage.clientKey,
        field: 'clientKey',
        message: '階段草稿識別碼不可重複。',
      });
      stageValid = false;
    }

    const context = {
      entrantCount,
      isLastStage,
      sourceConfig: draft.stages[index - 1]?.config,
      sourceEntrantCount: stages[index - 1]?.entrantCount,
    };
    const candidateConfig = candidatePairing(stage, context);
    const checked =
      stage.existingStageId !== null &&
      options.legacyTwoTeamDoubleEliminationStageIds?.has(stage.existingStageId)
        ? validateStageConfig(stage.name, candidateConfig, context)
        : validateStagePlanConfig(
            stage.name,
            candidateConfig,
            context,
            stage.existingStageId === null,
          );

    if (!checked.ok) {
      errors.push({
        clientKey: stage.clientKey,
        field: checked.field,
        message: checked.error,
        ...(checked.errorSource === undefined ? {} : { errorSource: checked.errorSource }),
      });
      stageValid = false;
    }

    let matchCount: number | null = null;
    let playableMatchCount: number | null = null;
    let courtMinutes: number | null = null;
    let placementMatches: { key: string; label: string }[] = [];
    let totalRounds: number | null = null;
    const normalizedConfig = checked.ok ? checked.value.config : candidateConfig;
    const scheduledEntrantCount = entrantCount === null
      ? null
      : bracketFieldSizeForAdvancement(entrantCount, normalizedConfig.byeRule);

    if (stageValid && scheduledEntrantCount !== null && scheduledEntrantCount >= 2) {
      const bracket = generateBracket(normalizedConfig, scheduledEntrantCount);
      matchCount = bracket.matches.length;
      playableMatchCount = bracket.matches.filter((match) => !isWalkover(match)).length;
      courtMinutes = playableMatchCount * occupancyMinutes(normalizedConfig.time);
      totalRounds = bracket.totalRounds;
      placementMatches = bracket.matches
        .filter((match) => match.side === 'placement')
        .map((match) => ({ key: match.key, label: describeMatchKey(match.key) }));
    }

    const advanceCount = normalizedConfig.advanceCount ?? null;

    stages.push({
      clientKey: stage.clientKey,
      existingStageId: stage.existingStageId,
      name: stage.name,
      config: normalizedConfig,
      entrantCount: scheduledEntrantCount,
      advanceCount,
      matchCount,
      playableMatchCount,
      courtMinutes,
      placementMatches,
      totalRounds,
    });

    const next = draft.stages[index + 1];
    if (next !== undefined) {
      transitions.push({
        fromClientKey: stage.clientKey,
        toClientKey: next.clientKey,
        advanceCount,
      });
    }

    entrantCount = isLastStage ? null : usableAdvanceCount(advanceCount);
  });

  return { valid: errors.length === 0, errors, stages, transitions };
}

/**
 * Pairing rule a draft stage is validated with. The draft parser has no roster
 * count, so it cannot know that a new stage follows a group double elimination
 * that advances every entrant (avoid-v1 only); that is corrected here.
 */
function candidatePairing(
  stage: StagePlanDraft['stages'][number],
  context: StageContext,
): StageConfig {
  if (stage.existingStageId !== null) return stage.config;
  if (
    sourceAdvancesEveryGroupDoubleElimEntrant(context) &&
    (stage.config.pairingRule === 'crossover-v1' || stage.config.pairingRule === 'draw-v1')
  ) {
    const next: StageConfig = { ...stage.config, pairingRule: 'avoid-v1' };
    delete next.byeRule;
    return next;
  }
  if (stage.config.pairingRule === 'avoid-v1' && acceptsNewPairing(stage.config.format, context)) {
    return { ...stage.config, pairingRule: defaultPairingRule(stage.config.format, context) };
  }
  return stage.config;
}

function withAdvance(config: StageConfig, advanceCount: number | null): StageConfig {
  return { ...config, advanceCount };
}

function twoStageAdvance(rosterCount: number | null): number {
  if (rosterCount === null) return 4;
  return Math.max(2, Math.min(8, rosterCount - 1, Math.ceil(rosterCount / 2)));
}

function threeStageFirstAdvance(rosterCount: number | null): number {
  if (rosterCount === null) return 8;
  return Math.max(3, Math.min(8, rosterCount - 1, Math.ceil(rosterCount / 2)));
}

/** Common linear starting points. They remain ordinary editable drafts. */
export function createStagePlanPreset(
  preset: StagePlanPreset,
  divisionId: string,
  expectedRevision: number,
  rosterCount: number | null,
): StagePlanDraft {
  if (preset === 'custom') return { divisionId, expectedRevision, stages: [] };

  const final: StagePlanItem = {
    clientKey: 'preset-final',
    existingStageId: null,
    name: '決賽',
    config: withAdvance(defaultStageConfig('single_elim'), null),
  };

  if (preset === 'qualifying-final') {
    return {
      divisionId,
      expectedRevision,
      stages: [
        {
          clientKey: 'preset-qualifying',
          existingStageId: null,
          name: '預賽',
          config: withAdvance(
            defaultStageConfig('round_robin'),
            twoStageAdvance(rosterCount),
          ),
        },
        final,
      ],
    };
  }

  return {
    divisionId,
    expectedRevision,
    stages: [
      {
        clientKey: 'preset-qualifying',
        existingStageId: null,
        name: '預賽',
        config: withAdvance(
          defaultStageConfig('round_robin'),
          threeStageFirstAdvance(rosterCount),
        ),
      },
      {
        clientKey: 'preset-semifinal',
        existingStageId: null,
        name: '複賽',
        config: withAdvance(defaultStageConfig('round_robin'), 2),
      },
      final,
    ],
  };
}
