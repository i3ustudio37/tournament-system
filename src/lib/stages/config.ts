/**
 * Stage configuration — validation and jsonb round-tripping.
 *
 * The boundary, not a convenience. A Server Action is a public HTTP endpoint
 * reachable with any payload whatever the form renders, and `stages.config` is
 * a `jsonb` column the database will accept absolutely anything into — the
 * migration says in as many words that its shape is validated by the
 * application. So this is the only thing standing between a hand-rolled request
 * and a round-robin stage with zero groups, which the engine would happily
 * accept (`Math.max(1, …)`) and silently reinterpret as one group.
 *
 * Every failure names the field it is about. A director looking at eight inputs
 * cannot act on "設定不正確".
 *
 * Pure and Supabase-free, so `./config.test.ts` exercises it directly.
 */

import type {
  ByeRule,
  CrossGroupRule,
  FinalRankingRule,
  GrandFinalMode,
  GroupMethod,
  PairingRule,
  PlacementScope,
  SameUnitRule,
  StageConfig,
  StageFormat,
  TiebreakRule,
  TieMode,
  TimeConfig,
  TimeMode,
} from '@/lib/engine';
import {
  CROSS_GROUP_RULES,
  FINAL_RANKING_RULES,
  TIEBREAK_RULES,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  LEGACY_TIEBREAK_RULE,
  NEW_SWISS_TIEBREAK_RULE,
  tiebreakRuleAllowed,
} from '@/lib/engine';
import {
  isRoundRobinCycleCount,
  MAX_ROUND_ROBIN_CYCLES,
  ROUND_ROBIN_CYCLES_ENABLED,
} from '@/lib/engine/round-robin-cycles';
import { formatSwissRule, parseSwissRule, swissRuleWithV2Scoring } from '@/lib/engine/swiss-ranking';
import {
  defaultSwissByeLoseScore,
  NEW_RR_ORDER_RULE,
  NEW_SWISS_ORDER_RULE,
  parseTiebreakOrder,
  readSwissByeScores,
} from '@/lib/engine/tiebreak-order';
import type { Json } from '@/lib/supabase/database.types';
import { parseClockText } from '@/lib/clock-text';

import {
  GROUP_ADVANCE_COUNT_MAX,
  GROUP_ADVANCE_COUNT_MIN,
  MALFORMED_SOURCE_COUNTS_MESSAGE,
  UNEQUAL_COUNTS_PAIRING_MESSAGE,
  drawnGroupsMismatchMessage,
  groupAdvanceCountsFitError,
  groupAdvanceCountsLimitError,
  groupAdvanceCountsState,
  groupCountAllowsAdvanceCounts,
} from './group-advance-counts';

export const STAGE_NAME_MAX_LENGTH = 80;

/**
 * Bounds. Generous for the domain — they exist to stop nonsense reaching the
 * engine and the printed programme, not to second-guess a director.
 */
export const LIMITS = {
  points: { min: 1, max: 99 },
  groups: { min: 1, max: 32 },
  rounds: { min: 1, max: 32 },
  minutes: { min: 1, max: 600 },
  ends: { min: 1, max: 21 },
  minutesPerEnd: { min: 1, max: 60 },
  buffer: { min: 0, max: 120 },
  advance: { min: 2, max: 200 },  // 全階段總數；下一階段至少 2 隊（C-10，main 決定）
  courts: { min: 1, max: 64 },
  breakMinutes: { min: 5, max: 240 },
} as const;

/** The label each message uses, so the sentence matches the input's own label. */
export const FIELD_LABELS = {
  name: '階段名稱',
  format: '賽制',
  pointsToWin: '目標分數',
  forfeitWinScore: '棄權勝方分數',
  forfeitLoseScore: '棄權方分數',
  byeWinScore: '輪空得分',
  byeLoseScore: '輪空失分',
  groupCount: '分組數量',
  groupMethod: '分組方式',
  sameUnit: '同單位分組',
  pairingRule: '晉級配對規則',
  byeRule: '輪空或補位規則',
  roundCount: '輪數',
  cycleCount: '循環次數',
  grandFinal: '冠軍賽',
  placementRule: '雙敗名次規則',
  tieMode: '同輪淘汰的名次',
  placementScope: '名次範圍',
  advanceCount: '晉級隊伍數',
  groupAdvanceCounts: '各組晉級數',
  tiebreakRule: '組內比序',
  crossGroupRule: '跨組比較',
  finalRankingRule: '最終名次',
  allowDraws: '允許平手',
  extraEnds: '時間到再打',
  timeMode: '計時方式',
  minutes: '單場時間',
  endsLimit: '局數上限',
  minutesPerEnd: '每局預估時間',
  bufferMinutes: '場間緩衝',
  courtCount: '場地數量',
  dayStart: '開賽時間',
  breakStart: '休息開始時間',
  breakMinutes: '休息長度',
} as const;

export type FieldName = keyof typeof FIELD_LABELS;

export const STAGE_FORMATS: readonly StageFormat[] = [
  'round_robin',
  'swiss',
  'single_elim',
  'double_elim',
  'group_double_elim',
];

export const TIME_MODES: readonly TimeMode[] = ['timed', 'ends', 'open'];

export const GRAND_FINAL_MODES: readonly GrandFinalMode[] = ['none', 'single', 'reset'];
export const TIE_MODES: readonly TieMode[] = ['playoff', 'tie'];
export const PLACEMENT_SCOPES = [1, 2, 3, 4, 5, 6, 7, 8] as const satisfies
  readonly PlacementScope[];
export const DOUBLE_ELIM_PLACEMENT_SCOPES = [2, 4, 8] as const satisfies
  readonly PlacementScope[];

/** What a validated stage form yields: exactly the three columns plus config. */
export interface StageInput {
  name: string;
  format: StageFormat;
  config: StageConfig;
}

export type StageInputResult =
  | { ok: true; value: StageInput }
  | { ok: false; field: FieldName; error: string; errorSource?: 'previousAdvanceCount' };

/**
 * What the rules need to know about the tournament around this stage.
 *
 * `entrantCount` is the roster size for the first stage and the previous
 * stage's `advanceCount` for any later one; `null` when it cannot be known yet,
 * in which case the field-count rules simply do not fire — they are re-checked
 * at generation time, when it always is known.
 */
export interface StageContext {
  entrantCount: number | null;
  /** True when nothing runs after this stage, so nobody advances out of it. */
  isLastStage: boolean;
  /** Immediately preceding stage, when this stage receives advancements. */
  sourceConfig?: StageConfig;
  /** Entrants in the preceding stage, for checking the next available group rank. */
  sourceEntrantCount?: number | null;
}

/**
 * A group double-elimination source that advances every one of its entrants
 * only has placement bands beyond `placementScope`, so its groups have no
 * unique per-group ranks for crossover or draw pairing to use.
 */
export function sourceAdvancesEveryGroupDoubleElimEntrant(context: StageContext): boolean {
  const source = context.sourceConfig;
  return (
    source !== undefined &&
    source.format === 'group_double_elim' &&
    source.advanceCount != null &&
    context.sourceEntrantCount != null &&
    source.advanceCount === context.sourceEntrantCount
  );
}

function groupedSource(context: StageContext): { groups: number; perGroup: number } | null {
  const source = context.sourceConfig;
  if (source === undefined || source.advanceCount == null) return null;
  if (sourceAdvancesEveryGroupDoubleElimEntrant(context)) return null;
  // Unequal (or malformed) per-group counts: only seeding by finishing order
  // (avoid-v1) is available, so there is no grouped pairing to configure.
  const countsState = groupAdvanceCountsState(source);
  if (countsState === 'unequal' || countsState === 'malformed') return null;
  const groups = source.groupCount;
  if (
    groups === undefined || groups < 2 ||
    (source.format !== 'round_robin' && source.format !== 'group_double_elim') ||
    source.advanceCount < 1
  ) return null;
  return { groups, perGroup: Math.floor(source.advanceCount / groups) };
}

export function acceptsNewPairing(format: StageFormat, context: StageContext): boolean {
  return (format === 'single_elim' || format === 'double_elim') && groupedSource(context) !== null;
}

export function defaultPairingRule(format: StageFormat, context: StageContext): PairingRule {
  if (!acceptsNewPairing(format, context)) return 'avoid-v1';
  return context.entrantCount !== null && !isPowerOfTwo(context.entrantCount)
    ? 'draw-v1'
    : 'crossover-v1';
}

/**
 * The stored pairing keys a stage keeps when its format changes.
 *
 * Crossover, draw and bye rules exist only for elimination targets; carrying
 * them onto a Swiss or round-robin stage would fail validation (and the
 * database pairing guard). The stage keeps its S9b marker as "avoid-v1" so the
 * edit does not turn it back into a legacy config.
 */
export function carryPairingRules(
  stored: Pick<StageConfig, 'pairingRule' | 'byeRule'>,
  format: StageFormat,
): Pick<StageConfig, 'pairingRule' | 'byeRule'> {
  if (format === 'single_elim' || format === 'double_elim') {
    return { pairingRule: stored.pairingRule, byeRule: stored.byeRule };
  }
  return { pairingRule: stored.pairingRule === undefined ? undefined : 'avoid-v1', byeRule: undefined };
}

export function isPowerOfTwo(value: number): boolean {
  return value >= 2 && Number.isInteger(Math.log2(value));
}

function nextPowerOfTwo(value: number): number {
  let size = 1;
  while (size < value) size *= 2;
  return size;
}

/** Full scheduled field when a target stage will fill its bracket from next ranks. */
export function bracketFieldSizeForAdvancement(advanceCount: number, byeRule?: ByeRule): number {
  return byeRule === 'fill-best-next' ? nextPowerOfTwo(advanceCount) : advanceCount;
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A whole number, or `null` for anything else — including `"3.5"` and `""`. */
function readInt(value: unknown): number | null {
  const text = readText(value).trim();

  if (!/^-?\d+$/.test(text)) return null;

  const parsed = Number(text);

  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function rangeError(field: FieldName, min: number, max: number): string {
  return `「${FIELD_LABELS[field]}」必須是 ${min} 到 ${max} 之間的整數。`;
}

function requireRange(
  value: unknown,
  field: FieldName,
  bounds: { min: number; max: number },
): { ok: true; value: number } | { ok: false; field: FieldName; error: string } {
  const parsed = readInt(value);

  if (parsed === null || parsed < bounds.min || parsed > bounds.max) {
    return { ok: false, field, error: rangeError(field, bounds.min, bounds.max) };
  }

  return { ok: true, value: parsed };
}

/**
 * Typed clock text as minutes from midnight, or `null`.
 *
 * The match adjust dialog accepts `0800`, `800` or `08:00`; a hand-rolled
 * request can submit anything, so it is parsed rather than trusted.
 */
export function parseClock(raw: unknown): number | null {
  return parseClockText(readText(raw));
}

/** Minutes from midnight as `HH:MM`, for putting a stored value back in a form. */
export function formatClock(minuteOfDay: number): string {
  const wrapped = ((minuteOfDay % 1440) + 1440) % 1440;
  const hours = Math.floor(wrapped / 60);
  const minutes = wrapped % 60;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * A stage id, or `null`.
 *
 * Ids come back through hidden form fields, which whoever holds the page can
 * edit. RLS and the explicit `tournament_id` filter are what stop one
 * tournament's stage from being reached through another's page; this only keeps
 * a malformed value from arriving as a Postgres syntax error rather than a
 * message.
 */
export function parseStageId(raw: unknown): string | null {
  const value = readText(raw).trim();

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function validateTime(raw: {
  extraEnds?: unknown;
  timeMode: unknown;
  minutes: unknown;
  endsLimit: unknown;
  minutesPerEnd: unknown;
  bufferMinutes: unknown;
}): { ok: true; value: TimeConfig } | { ok: false; field: FieldName; error: string } {
  const mode = readText(raw.timeMode) as TimeMode;

  if (!TIME_MODES.includes(mode)) {
    return { ok: false, field: 'timeMode', error: `請選擇「${FIELD_LABELS.timeMode}」。` };
  }

  if (raw.extraEnds !== undefined && mode !== 'timed') {
    return { ok: false, field: 'extraEnds', error: '只有限時賽可設定時間到再打。' };
  }
  const extraEnds = raw.extraEnds === undefined ? undefined : requireRange(raw.extraEnds, 'extraEnds', { min: 0, max: 2 });
  if (extraEnds && !extraEnds.ok) return extraEnds;

  const buffer = requireRange(raw.bufferMinutes, 'bufferMinutes', LIMITS.buffer);

  if (!buffer.ok) return buffer;

  if (mode === 'ends') {
    const endsLimit = requireRange(raw.endsLimit, 'endsLimit', LIMITS.ends);

    if (!endsLimit.ok) return endsLimit;

    const minutesPerEnd = requireRange(raw.minutesPerEnd, 'minutesPerEnd', LIMITS.minutesPerEnd);

    if (!minutesPerEnd.ok) return minutesPerEnd;

    return {
      ok: true,
      value: {
        mode,
        endsLimit: endsLimit.value,
        minutesPerEnd: minutesPerEnd.value,
        bufferMinutes: buffer.value,
      },
    };
  }

  const minutes = requireRange(raw.minutes, 'minutes', LIMITS.minutes);

  if (!minutes.ok) return minutes;

  return {
    ok: true,
    value: { mode, minutes: minutes.value, bufferMinutes: buffer.value,
      ...(extraEnds?.ok ? { extraEnds: extraEnds.value as 0 | 1 | 2 } : {}),
    },
  };
}

/**
 * Narrow a stage form payload to something insertable.
 *
 * Format-specific fields are read only for the format they belong to, so a
 * `groupCount` left over in the payload from a previous selection cannot end up
 * in the config of a Swiss stage.
 */
type RawStageInput = {
  allowDraws?: unknown;
  cycleCount?: unknown;
  extraEnds?: unknown;
  name: unknown;
  /** Per-group advance counts: an array of numbers or numeric strings. Absent means an even split. */
  groupAdvanceCounts?: unknown;
  format: unknown;
  pointsToWin: unknown;
  forfeitWinScore?: unknown;
  forfeitLoseScore?: unknown;
  byeWinScore?: unknown;
  byeLoseScore?: unknown;
  groupCount: unknown;
  groupMethod?: unknown;
  sameUnit?: unknown;
  pairingRule?: unknown;
  byeRule?: unknown;
  tiebreakRule?: unknown;
  crossGroupRule?: unknown;
  finalRankingRule?: unknown;
  roundCount: unknown;
  grandFinal: unknown;
  placementRule?: unknown;
  tieMode?: unknown;
  placementScope?: unknown;
  advanceCount: unknown;
  timeMode: unknown;
  minutes: unknown;
  endsLimit: unknown;
  minutesPerEnd: unknown;
  bufferMinutes: unknown;
};

function validateStageInputWithCompatibility(
  raw: RawStageInput,
  context: StageContext,
  allowLegacyTwoTeamDoubleElimination: boolean,
  defaultNewStageSettings: boolean,
  allowUnknownSource = false,
): StageInputResult {
  const name = readText(raw.name).trim();

  if (name.length === 0) {
    return { ok: false, field: 'name', error: `請輸入「${FIELD_LABELS.name}」。` };
  }

  if (name.length > STAGE_NAME_MAX_LENGTH) {
    return {
      ok: false,
      field: 'name',
      error: `「${FIELD_LABELS.name}」不可超過 ${STAGE_NAME_MAX_LENGTH} 個字元。`,
    };
  }

  const format = readText(raw.format) as StageFormat;

  if (!STAGE_FORMATS.includes(format)) {
    return { ok: false, field: 'format', error: `請選擇「${FIELD_LABELS.format}」。` };
  }

  const { cycleCount } = raw;
  if ('cycleCount' in raw) {
    // Unlike leftover format fields, reject this key. The form sends it only for round robin.
    if (format !== 'round_robin') {
      return { ok: false, field: 'cycleCount', error: '「循環次數」只適用於循環賽。' };
    }
    if (!isRoundRobinCycleCount(cycleCount)) {
      return { ok: false, field: 'cycleCount', error: rangeError('cycleCount', 1, MAX_ROUND_ROBIN_CYCLES) };
    }
    if (!ROUND_ROBIN_CYCLES_ENABLED && cycleCount > 1) {
      return { ok: false, field: 'cycleCount', error: '「循環次數」目前只能設定為 1。' };
    }
  }

  const sourceCountsState = groupAdvanceCountsState(context.sourceConfig);
  const entrantErrorSource = context.sourceConfig?.advanceCount != null
    && context.sourceConfig.advanceCount === context.entrantCount
    ? { errorSource: 'previousAdvanceCount' as const }
    : {};
  if (sourceCountsState === 'malformed') {
    return { ok: false, field: 'pairingRule', error: MALFORMED_SOURCE_COUNTS_MESSAGE };
  }

  if (format === 'group_double_elim' && context.isLastStage) {
    return {
      ok: false,
      field: 'format',
      error: '分組雙敗淘汰不能是最後一個階段，請在後面加上決賽階段。',
    };
  }

  const points = requireRange(raw.pointsToWin, 'pointsToWin', LIMITS.points);

  if (!points.ok) return points;

  const { forfeitWinScore, forfeitLoseScore } = raw;
  if (forfeitWinScore !== undefined && (
    typeof forfeitWinScore !== 'number' || !Number.isSafeInteger(forfeitWinScore) ||
    forfeitWinScore < 1 || forfeitWinScore > points.value
  )) {
    return { ok: false, field: 'forfeitWinScore', error: rangeError('forfeitWinScore', 1, points.value) };
  }
  const maxForfeitLoseScore = (forfeitWinScore ?? points.value) - 1;
  if (forfeitLoseScore !== undefined && (
    typeof forfeitLoseScore !== 'number' || !Number.isSafeInteger(forfeitLoseScore) ||
    forfeitLoseScore < 0 || forfeitLoseScore > maxForfeitLoseScore
  )) {
    return { ok: false, field: 'forfeitLoseScore', error: rangeError('forfeitLoseScore', 0, maxForfeitLoseScore) };
  }

  const time = validateTime(raw);

  if (!time.ok) return time;

  const config: StageConfig = {
    format,
    pointsToWin: points.value,
    time: time.value,
  };
  if (forfeitWinScore !== undefined && forfeitWinScore !== points.value) config.forfeitWinScore = forfeitWinScore;
  if (forfeitLoseScore !== undefined && forfeitLoseScore > 0) config.forfeitLoseScore = forfeitLoseScore;
  if (typeof cycleCount === 'number' && cycleCount > 1) config.cycleCount = cycleCount;

  if (raw.allowDraws !== undefined) {
    if (format !== 'round_robin' || typeof raw.allowDraws !== 'boolean' ||
        (raw.allowDraws && time.value.mode === 'open')) {
      return { ok: false, field: 'allowDraws', error: '只有限時或限局循環賽可允許平手。' };
    }
    config.allowDraws = raw.allowDraws;
  }

  if (raw.pairingRule === undefined || raw.pairingRule === '') {
    if (defaultNewStageSettings) {
      config.pairingRule = defaultPairingRule(format, context);
    }
  } else if (
    raw.pairingRule === 'avoid-v1' ||
    raw.pairingRule === 'crossover-v1' ||
    raw.pairingRule === 'draw-v1'
  ) {
    config.pairingRule = raw.pairingRule as PairingRule;
  } else {
    return {
      ok: false,
      field: 'pairingRule',
      error: `請選擇「${FIELD_LABELS.pairingRule}」：「avoid-v1」。`,
    };
  }

  if (raw.byeRule !== undefined && raw.byeRule !== '') {
    if (raw.byeRule !== 'draw' && raw.byeRule !== 'fill-best-next') {
      return { ok: false, field: 'byeRule', error: `請選擇有效的「${FIELD_LABELS.byeRule}」。` };
    }
    config.byeRule = raw.byeRule as ByeRule;
  }

  const newPairing = config.pairingRule === 'crossover-v1' || config.pairingRule === 'draw-v1';
  const sourceDeferred = allowUnknownSource && context.sourceConfig === undefined;
  if (sourceCountsState === 'unequal' && (newPairing || config.byeRule !== undefined)) {
    return {
      ok: false,
      field: newPairing ? 'pairingRule' : 'byeRule',
      error: UNEQUAL_COUNTS_PAIRING_MESSAGE,
    };
  }
  const applicable = acceptsNewPairing(format, context) ||
    (sourceDeferred && (format === 'single_elim' || format === 'double_elim'));
  if ((newPairing || config.byeRule !== undefined) && !applicable) {
    return {
      ok: false,
      field: newPairing ? 'pairingRule' : 'byeRule',
      error: '交叉配對、抽籤與輪空補位只適用於分組來源晉級到單敗或雙敗階段。',
    };
  }
  if (config.byeRule !== undefined && !newPairing) {
    return { ok: false, field: 'byeRule', error: '輪空或補位規則需要交叉配對或抽籤配對。' };
  }
  if (
    config.pairingRule === 'crossover-v1' && context.entrantCount !== null &&
    !isPowerOfTwo(context.entrantCount)
  ) {
    return {
      ok: false,
      field: 'pairingRule',
      error: '固定交叉只適用於晉級總數為 2 的次方，請改選抽籤配對。',
    };
  }
  if (newPairing && context.entrantCount !== null) {
    if (isPowerOfTwo(context.entrantCount)) {
      if (config.byeRule !== undefined) {
        return { ok: false, field: 'byeRule', error: '晉級總數為 2 的次方，不可設定輪空或補位規則。' };
      }
    } else {
      if (config.byeRule === undefined) {
        return { ok: false, field: 'byeRule', error: '晉級總數不是 2 的次方，請選擇輪空或補位規則。' };
      }
      const source = groupedSource(context);
      const missing = 2 ** Math.ceil(Math.log2(context.entrantCount)) - context.entrantCount;
      if (source !== null && missing > source.groups) {
        return {
          ok: false,
          field: 'byeRule',
          error: config.byeRule === 'draw'
            ? '輪空數量超過分組冠軍數，請調整每組晉級數。'
            : '補位數量超過分組數，請調整每組晉級數。',
        };
      }
      if (config.byeRule === 'fill-best-next' && source !== null) {
        const previous = context.sourceConfig!;
        const nextRank = source.perGroup + 1;
        const rankAvailable = previous.format === 'group_double_elim'
          ? (previous.placementScope ?? 2) >= nextRank
          : context.sourceEntrantCount !== null &&
            context.sourceEntrantCount !== undefined &&
            Math.floor(context.sourceEntrantCount / source.groups) >= nextRank;
        if (!rankAvailable) {
          return {
            ok: false,
            field: 'byeRule',
            error: `來源階段無法決定每組第 ${nextRank} 名，不能使用最佳下一名補位。`,
          };
        }
      }
    }
  }

  const effectiveEntrantCount = context.entrantCount === null
    ? null
    : bracketFieldSizeForAdvancement(context.entrantCount, config.byeRule);

  if (format === 'round_robin' || format === 'group_double_elim') {
    const groups = requireRange(
      raw.groupCount,
      'groupCount',
      format === 'group_double_elim' ? { ...LIMITS.groups, min: 2 } : LIMITS.groups,
    );

    if (!groups.ok) return groups;

    // Every group needs two teams to play anything at all. Ten teams in six
    // groups is four groups of two and two groups of one, and the one-team
    // groups produce no matches — a schedule that looks generated and is not.
    if (effectiveEntrantCount !== null && groups.value * 2 > effectiveEntrantCount) {
      return {
        ok: false,
        field: 'groupCount',
        ...entrantErrorSource,
        error:
          `「${FIELD_LABELS.groupCount}」最多 ${Math.floor(effectiveEntrantCount / 2)} 組：` +
          `${effectiveEntrantCount} 隊分成 ${groups.value} 組會有分組不足 2 隊。`,
      };
    }

    config.groupCount = groups.value;

    if (raw.groupMethod === undefined || raw.groupMethod === '') {
      if (format === 'group_double_elim') {
        return {
          ok: false,
          field: 'groupMethod',
          error: `請選擇「${FIELD_LABELS.groupMethod}」。`,
        };
      }
      if (defaultNewStageSettings) config.groupMethod = 'random';
    } else if (raw.groupMethod === 'random' || raw.groupMethod === 'seed') {
      config.groupMethod = raw.groupMethod as GroupMethod;
    } else {
      return { ok: false, field: 'groupMethod', error: `請選擇「${FIELD_LABELS.groupMethod}」。` };
    }

    if (raw.sameUnit === undefined || raw.sameUnit === '') {
      if (format === 'group_double_elim') {
        return {
          ok: false,
          field: 'sameUnit',
          error: `請選擇「${FIELD_LABELS.sameUnit}」。`,
        };
      }
      if (defaultNewStageSettings) config.sameUnit = 'separate';
    } else if (raw.sameUnit === 'separate' || raw.sameUnit === 'allow') {
      config.sameUnit = raw.sameUnit as SameUnitRule;
    } else {
      return { ok: false, field: 'sameUnit', error: `請選擇「${FIELD_LABELS.sameUnit}」。` };
    }
  }

  if (format === 'swiss') {
    const rounds = requireRange(raw.roundCount, 'roundCount', LIMITS.rounds);

    if (!rounds.ok) return rounds;

    // Odd fields rotate one bye per round, allowing n rounds without repeat opponents.
    if (effectiveEntrantCount !== null) {
      const maxRounds = Math.max(1, effectiveEntrantCount - (effectiveEntrantCount % 2 === 0 ? 1 : 0));

      if (rounds.value > maxRounds) {
        return {
          ok: false,
          field: 'roundCount',
          ...entrantErrorSource,
          error:
            `「${FIELD_LABELS.roundCount}」最多 ${maxRounds} 輪：` +
            `${effectiveEntrantCount} 隊無法在不重複對戰的前提下打 ${rounds.value} 輪。`,
        };
      }
    }

    config.roundCount = rounds.value;
  }

  if (format === 'double_elim') {
    const grandFinal = readText(raw.grandFinal) as GrandFinalMode;

    if (!GRAND_FINAL_MODES.includes(grandFinal)) {
      return { ok: false, field: 'grandFinal', error: `請選擇「${FIELD_LABELS.grandFinal}」。` };
    }

    config.grandFinal = grandFinal;

    if (raw.placementRule === undefined || raw.placementRule === '') {
      if (defaultNewStageSettings) config.placementRule = 'band';
    } else if (raw.placementRule === 'band') {
      config.placementRule = 'band';
    } else {
      return {
        ok: false,
        field: 'placementRule',
        error: `請選擇「${FIELD_LABELS.placementRule}」：「band」。`,
      };
    }

    if (
      effectiveEntrantCount === 2 &&
      !allowLegacyTwoTeamDoubleElimination
    ) {
      return {
        ok: false,
        field: 'format',
        ...entrantErrorSource,
        error: '雙敗淘汰至少需要 3 隊；2 隊請使用單敗淘汰。',
      };
    }
  }

  if (format === 'group_double_elim') {
    if (readText(raw.grandFinal).trim() !== '') {
      return {
        ok: false,
        field: 'grandFinal',
        error: '分組雙敗淘汰不使用「冠軍賽」設定。',
      };
    }

    if (raw.placementRule !== 'band') {
      return {
        ok: false,
        field: 'placementRule',
        error: `分組雙敗淘汰的「${FIELD_LABELS.placementRule}」固定為 band。`,
      };
    }

    config.placementRule = 'band';
  }

  if (
    format === 'single_elim' ||
    format === 'double_elim' ||
    format === 'group_double_elim'
  ) {
    if (raw.tieMode === undefined || raw.tieMode === '') {
      if (format === 'group_double_elim') {
        return { ok: false, field: 'tieMode', error: `請選擇「${FIELD_LABELS.tieMode}」。` };
      }
      if (defaultNewStageSettings) config.tieMode = 'playoff';
    } else if (TIE_MODES.includes(raw.tieMode as TieMode)) {
      config.tieMode = raw.tieMode as TieMode;
    } else {
      return { ok: false, field: 'tieMode', error: `請選擇「${FIELD_LABELS.tieMode}」。` };
    }

    if (
      format === 'double_elim' &&
      config.tieMode === 'tie' &&
      config.placementRule !== 'band'
    ) {
      return {
        ok: false,
        field: 'tieMode',
        error: '雙敗淘汰選擇並列時，必須同時使用 band 名次規則。',
      };
    }
  }

  if (
    format === 'single_elim' ||
    format === 'double_elim' ||
    format === 'group_double_elim'
  ) {
    const rawPlacementScope = readText(raw.placementScope).trim();
    const parsedPlacementScope =
      rawPlacementScope === '' && format !== 'group_double_elim'
        ? 2
        : readInt(raw.placementScope);
    const allowedScopes =
      format === 'single_elim' || config.placementRule === 'band'
        ? PLACEMENT_SCOPES
        : DOUBLE_ELIM_PLACEMENT_SCOPES;

    if (
      parsedPlacementScope === null ||
      !allowedScopes.includes(parsedPlacementScope as never)
    ) {
      return {
        ok: false,
        field: 'placementScope',
        error:
          format === 'single_elim'
            ? `「${FIELD_LABELS.placementScope}」請選擇前 1 至前 8 名。`
            : config.placementRule === 'band'
              ? `「${FIELD_LABELS.placementScope}」請選擇前 1 至前 8 名。`
              : `請選擇「${FIELD_LABELS.placementScope}」：前 2、前 4 或前 8 名。`,
      };
    }

    const placementScope = parsedPlacementScope as PlacementScope;

    if (
      format === 'group_double_elim' &&
      effectiveEntrantCount !== null &&
      placementScope > Math.floor(effectiveEntrantCount / (config.groupCount ?? 1))
    ) {
      const maxPerGroup = Math.floor(effectiveEntrantCount / (config.groupCount ?? 1));
      return {
        ok: false,
        field: 'placementScope',
        ...entrantErrorSource,
        error:
          `「${FIELD_LABELS.placementScope}」最多前 ${maxPerGroup} 名：` +
          `${effectiveEntrantCount} 隊分成 ${config.groupCount} 組，每組至少 ${maxPerGroup} 隊。`,
      };
    }

    if (effectiveEntrantCount !== null && placementScope > effectiveEntrantCount) {
      return {
        ok: false,
        field: 'placementScope',
        ...entrantErrorSource,
        error:
          `「${FIELD_LABELS.placementScope}」選擇前 ${placementScope} 名，` +
          `但本階段只有 ${effectiveEntrantCount} 隊。`,
      };
    }

    config.placementScope = placementScope;
  }

  const rawGroupCounts = raw.groupAdvanceCounts;
  if (rawGroupCounts !== undefined) {
    if (!groupCountAllowsAdvanceCounts(format, config.groupCount)) {
      return {
        ok: false,
        field: 'groupAdvanceCounts',
        error: `「${FIELD_LABELS.groupAdvanceCounts}」只適用於分成 2 組以上的循環賽或分組雙敗淘汰。`,
      };
    }
    if (context.isLastStage) {
      return {
        ok: false,
        field: 'groupAdvanceCounts',
        error: `最後一個階段沒有晉級隊伍，不能設定「${FIELD_LABELS.groupAdvanceCounts}」。`,
      };
    }
  }

  if (context.isLastStage) {
    // Nothing runs after this stage, so there is nowhere to advance to. Stored
    // as an explicit null rather than omitted, so a stage that stops being last
    // has a field to fill rather than a key to discover.
    config.advanceCount = null;
  } else {
    const advance = requireRange(raw.advanceCount, 'advanceCount', LIMITS.advance);

    if (!advance.ok) return advance;

    let groupCounts: number[] | undefined;
    if (rawGroupCounts !== undefined) {
      const parsedCounts = parseGroupAdvanceCounts(
        rawGroupCounts,
        config.groupCount ?? 0,
        advance.value,
      );
      if (!parsedCounts.ok) return parsedCounts;
      groupCounts = parsedCounts.value;
      if (effectiveEntrantCount !== null) {
        const limitError = groupAdvanceCountsLimitError({
          counts: groupCounts,
          entrantCount: effectiveEntrantCount,
          ...(format === 'group_double_elim' ? { placementScope: config.placementScope ?? 2 } : {}),
        });
        if (limitError !== null) {
          return { ok: false, field: 'groupAdvanceCounts', error: limitError, ...entrantErrorSource };
        }
      }
    }

    // Every format may send everyone on; the next stage decides the final
    // order. Elimination formats only rank their placement range, so the
    // order beyond it comes from the round each team went out in.
    const advancesEveryone =
      effectiveEntrantCount !== null && advance.value === effectiveEntrantCount;
    if (effectiveEntrantCount !== null && advance.value > effectiveEntrantCount) {
      return {
        ok: false,
        field: 'advanceCount',
        ...entrantErrorSource,
        error: `「${FIELD_LABELS.advanceCount}」不能多於本階段的 ${effectiveEntrantCount} 隊。`,
      };
    }
    if (format === 'double_elim' && advancesEveryone && config.placementRule !== 'band') {
      return {
        ok: false,
        field: 'advanceCount',
        error: '全部晉級需要使用分段名次規則。',
      };
    }

    if (
      format === 'group_double_elim' &&
      !advancesEveryone &&
      groupCounts === undefined &&
      advance.value % (config.groupCount ?? 1) !== 0
    ) {
      return {
        ok: false,
        field: 'advanceCount',
        error:
          `「${FIELD_LABELS.advanceCount}」是全階段總數，必須能被 ${config.groupCount} 組整除，` +
          '才能讓每組晉級相同隊數。',
      };
    }

    if (
      (format === 'single_elim' || format === 'double_elim') &&
      !advancesEveryone &&
      advance.value > (config.placementScope ?? 2)
    ) {
      return {
        ok: false,
        field: 'advanceCount',
        error:
          `「${FIELD_LABELS.advanceCount}」不可超過本階段明確決出的前 ` +
          `${config.placementScope ?? 2} 名。`,
      };
    }

    if (
      format === 'group_double_elim' &&
      !advancesEveryone &&
      groupCounts === undefined &&
      advance.value / (config.groupCount ?? 1) > (config.placementScope ?? 2)
    ) {
      return {
        ok: false,
        field: 'advanceCount',
        error:
          `每組晉級 ${advance.value / (config.groupCount ?? 1)} 隊，不可超過本階段明確決出的前 ` +
          `${config.placementScope ?? 2} 名。`,
      };
    }

    // Sending everyone on never cuts a tied band in two.
    if (
      config.tieMode === 'tie' &&
      effectiveEntrantCount !== null &&
      !advancesEveryone &&
      groupCounts !== undefined &&
      groupAdvanceCountsState({ ...config, advanceCount: advance.value, groupAdvanceCounts: groupCounts }) === 'unequal'
    ) {
      // Unequal counts: each distinct count is checked against both balanced
      // group sizes it could land in (the draw decides which group is larger).
      const groups = config.groupCount ?? 1;
      const smallest = Math.floor(effectiveEntrantCount / groups);
      const largest = smallest + (effectiveEntrantCount % groups > 0 ? 1 : 0);
      const scope = config.placementScope ?? 2;
      for (const count of new Set(groupCounts)) {
        // A count above placementScope is a whole group and cuts nothing; one or
        // two per group cannot split a band (none starts before rank 3).
        if (count <= 2 || count > scope) continue;
        for (const size of new Set([smallest, largest])) {
          if (count >= size) continue;
          const band = tiedBandAtCut('double_elim', size, config, count);
          if (band !== null) {
            return {
              ok: false,
              field: 'groupAdvanceCounts',
              error:
                `某組晉級 ${count} 隊會切在並列的第 ${band.startRank}–${band.endRank} 名中間，` +
                `請改成 ${band.startRank - 1} 或 ${band.endRank} 隊，或把名次改成加賽。`,
            };
          }
        }
      }
    } else if (config.tieMode === 'tie' && effectiveEntrantCount !== null && !advancesEveryone) {
      const groupAdvance =
        format === 'group_double_elim'
          ? (groupCounts?.[0] ?? advance.value / (config.groupCount ?? 1))
          : advance.value;
      const band = tiedBandAtCut(format, effectiveEntrantCount, config, groupAdvance);
      if (band !== null) {
        return {
          ok: false,
          field: 'advanceCount',
          error:
            format === 'group_double_elim'
              ? `每組晉級 ${groupAdvance} 隊會切在並列的第 ${band.startRank}–${band.endRank} 名中間，` +
                `請改成每組晉級 ${band.startRank - 1} 或 ${band.endRank} 隊，或把名次改成加賽。`
              : `晉級 ${advance.value} 隊會切在並列的第 ${band.startRank}–${band.endRank} 名中間，` +
                `請改成晉級 ${band.startRank - 1} 或 ${band.endRank} 隊，或把名次改成加賽。`,
        };
      }
    }

    config.advanceCount = advance.value;
    if (groupCounts !== undefined) config.groupAdvanceCounts = groupCounts;
  }

  const ranking = readRankingInput(raw, format, context, defaultNewStageSettings);
  if (!ranking.ok) return ranking;
  Object.assign(config, ranking.value);
  if (format === 'swiss' && parseTiebreakOrder(config.tiebreakRule)?.kind === 'swiss-v3') {
    const { byeWinScore, byeLoseScore } = raw;
    const scores = readSwissByeScores(points.value, raw);
    const win = scores.byeWinScore ?? points.value;
    if (byeWinScore !== undefined && scores.byeWinScore === undefined) {
      return { ok: false, field: 'byeWinScore', error: rangeError('byeWinScore', 1, points.value) };
    }
    if (byeLoseScore !== undefined && scores.byeLoseScore === undefined) {
      return { ok: false, field: 'byeLoseScore', error: rangeError('byeLoseScore', 0, win - 1) };
    }
    if (scores.byeWinScore !== undefined && win !== points.value) config.byeWinScore = win;
    if (scores.byeLoseScore !== undefined && scores.byeLoseScore !== defaultSwissByeLoseScore(points.value, win)) {
      config.byeLoseScore = scores.byeLoseScore;
    }
  }

  return { ok: true, value: { name, format, config } };
}

/** Which of the three ranking keys a stage of this format and place may carry. */
export function rankingKeysFor(
  format: StageFormat,
  isLastStage: boolean,
): { tiebreakRule: boolean; crossGroupRule: boolean; finalRankingRule: boolean } {
  return {
    tiebreakRule: format === 'round_robin' || format === 'swiss',
    crossGroupRule: format === 'round_robin' || format === 'group_double_elim',
    finalRankingRule: isLastStage,
  };
}

/** The ranking keys a brand-new stage starts with (plan §2.5). */
export const NEW_STAGE_USES_ORDER_RULE = true;
export const NEW_STAGE_RANKING = {
  tiebreakRule: NEW_STAGE_USES_ORDER_RULE ? NEW_RR_ORDER_RULE : 'h2h-ratio-v1',
  crossGroupRule: 'stats-v1',
  finalRankingRule: 'bands-v1',
} as const satisfies Required<Pick<StageConfig, 'tiebreakRule' | 'crossGroupRule' | 'finalRankingRule'>>;

/**
 * The ranking rule a brand-new stage of `format` starts with.
 */
export function newStageTiebreakRule(format: StageFormat): TiebreakRule | undefined {
  if (format === 'round_robin') return NEW_STAGE_RANKING.tiebreakRule;
  if (format === 'swiss') return NEW_STAGE_USES_ORDER_RULE ? NEW_SWISS_ORDER_RULE : NEW_SWISS_TIEBREAK_RULE;
  return undefined;
}

/**
 * Keep an existing Swiss stage's scoring version when editing its settings.
 * The legacy keyless form displays `diff-v1` and can save without adding a key.
 */
export function keepUnsetLegacySwissRule(stored: StageConfig | undefined, next: StageConfig): StageConfig {
  if (next.format !== 'swiss' || stored?.format !== 'swiss') return next;
  if (next.tiebreakRule === undefined && stored.tiebreakRule !== undefined) {
    return { ...next, tiebreakRule: stored.tiebreakRule };
  }
  if (next.tiebreakRule !== undefined && (
    parseTiebreakOrder(stored.tiebreakRule)?.kind === 'swiss-v3' ||
    parseTiebreakOrder(next.tiebreakRule)?.kind === 'swiss-v3'
  )) return next;
  if (next.tiebreakRule === LEGACY_TIEBREAK_RULE && stored.tiebreakRule === undefined) {
    const rest = { ...next };
    delete rest.tiebreakRule;
    return rest;
  }
  const storedRule = parseSwissRule(stored.tiebreakRule);
  const nextRule = parseSwissRule(next.tiebreakRule);
  if (storedRule?.version === nextRule?.version) return next;
  if (storedRule?.version === 2) {
    return { ...next, tiebreakRule: swissRuleWithV2Scoring(next.tiebreakRule) };
  }
  if (nextRule?.version === 2) {
    return { ...next, tiebreakRule: formatSwissRule({ ...nextRule, version: undefined }) };
  }
  return next;
}

/** Supply the Swiss default, or preserve the scoring behavior of a submitted rule. */
export function withNewSwissRanking(config: StageConfig): StageConfig {
  if (config.format !== 'swiss' || parseTiebreakOrder(config.tiebreakRule)?.kind === 'swiss-v3') return config;
  return {
    ...config,
    tiebreakRule: config.tiebreakRule === undefined
      ? newStageTiebreakRule('swiss')
      : swissRuleWithV2Scoring(config.tiebreakRule),
  };
}

/**
 * The ranking keys (#19). Like other format-specific fields, a key that does
 * not apply to this format or place is ignored rather than refused, so a value
 * left over from a previous selection never lands in the config. A missing
 * applicable key gets the new-stage default only for a new stage; a stored
 * stage without it keeps the legacy rule.
 */
function readRankingInput(
  raw: RawStageInput,
  format: StageFormat,
  context: StageContext,
  defaultNewStageSettings: boolean,
):
  | { ok: true; value: Pick<StageConfig, 'tiebreakRule' | 'crossGroupRule' | 'finalRankingRule'> }
  | { ok: false; field: FieldName; error: string } {
  const applies = rankingKeysFor(format, context.isLastStage);
  const value: Pick<StageConfig, 'tiebreakRule' | 'crossGroupRule' | 'finalRankingRule'> = {};

  const read = <K extends 'tiebreakRule' | 'crossGroupRule' | 'finalRankingRule'>(
    key: K,
    allowed: readonly string[],
  ): string | null => {
    if (!applies[key]) return null;
    const input = raw[key];
    if (input === undefined || input === '') {
      if (defaultNewStageSettings) {
        value[key] = (key === 'tiebreakRule' ? newStageTiebreakRule(format) : NEW_STAGE_RANKING[key]) as StageConfig[K];
      }
      return null;
    }
    const valid =
      key === 'tiebreakRule' ? tiebreakRuleAllowed(format, input) : typeof input === 'string' && allowed.includes(input);
    if (typeof input !== 'string' || !valid) {
      return `請選擇有效的「${FIELD_LABELS[key]}」。`;
    }
    value[key] = input as StageConfig[K];
    return null;
  };

  for (const [key, allowed] of [
    ['tiebreakRule', TIEBREAK_RULES],
    ['crossGroupRule', CROSS_GROUP_RULES],
    ['finalRankingRule', FINAL_RANKING_RULES],
  ] as const) {
    const error = read(key, allowed);
    if (error !== null) return { ok: false, field: key, error };
  }
  return { ok: true, value };
}

/** One element of a submitted count list: a safe integer, or a numeric string from a form. */
function readCountElement(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null;
  if (typeof value === 'string') return readInt(value);
  return null;
}

function parseGroupAdvanceCounts(
  raw: unknown,
  groupCount: number,
  advanceCount: number,
): { ok: true; value: number[] } | { ok: false; field: FieldName; error: string } {
  const label = FIELD_LABELS.groupAdvanceCounts;
  if (!Array.isArray(raw) || raw.length !== groupCount) {
    return {
      ok: false,
      field: 'groupAdvanceCounts',
      error: `「${label}」需要 ${groupCount} 個數字，每組一個。`,
    };
  }
  const counts: number[] = [];
  for (const element of raw) {
    const value = readCountElement(element);
    if (value === null || value < GROUP_ADVANCE_COUNT_MIN || value > GROUP_ADVANCE_COUNT_MAX) {
      return {
        ok: false,
        field: 'groupAdvanceCounts',
        error: `「${label}」每組都要是 ${GROUP_ADVANCE_COUNT_MIN} 到 ${GROUP_ADVANCE_COUNT_MAX} 的整數。`,
      };
    }
    counts.push(value);
  }
  const total = counts.reduce((sum, value) => sum + value, 0);
  if (total !== advanceCount) {
    return {
      ok: false,
      field: 'groupAdvanceCounts',
      error: `「${label}」合計 ${total} 隊，必須等於「${FIELD_LABELS.advanceCount}」${advanceCount}。`,
    };
  }
  return { ok: true, value: counts };
}

/**
 * Each configured count against the group it will actually land in: the drawn
 * groups of a stage whose entrants are known. `null` when they all fit, or when
 * the stage has no per-group counts. Mirrors
 * `private.group_advance_counts_fit_groups_v1` (the tie rule included).
 */
export function groupAdvanceCountsFitDrawnGroups(
  config: StageConfig,
  groupSizes: readonly number[],
  labelOf: (group: number) => string,
): string | null {
  const counts = config.groupAdvanceCounts;
  if (counts === undefined) return null;
  if (groupAdvanceCountsState(config) === 'malformed') {
    return drawnGroupsMismatchMessage('各組晉級數的格式不正確。');
  }
  const fit = groupAdvanceCountsFitError({
    counts,
    groupSizes,
    ...(config.format === 'group_double_elim' ? { placementScope: config.placementScope ?? 2 } : {}),
    labelOf,
  });
  if (fit !== null) return drawnGroupsMismatchMessage(fit);

  if (config.format === 'group_double_elim' && config.tieMode === 'tie') {
    for (let index = 0; index < counts.length; index += 1) {
      const count = counts[index]!;
      const size = groupSizes[index]!;
      if (count >= size || count <= 2) continue;
      const band = tiedBandAtCut('double_elim', size, config, count);
      if (band !== null) {
        return drawnGroupsMismatchMessage(
          `${labelOf(index + 1)} 組晉級 ${count} 隊會切在並列的第 ${band.startRank}–${band.endRank} 名中間，` +
          `請改成 ${band.startRank - 1} 或 ${band.endRank} 隊，或把名次改成加賽。`,
        );
      }
    }
  }
  return null;
}

function tiedBandAtCut(
  format: StageFormat,
  entrantCount: number,
  config: StageConfig,
  advanceCount: number,
): { startRank: number; endRank: number } | null {
  const entrants = Array.from({ length: entrantCount }, (_unused, index) => ({
    id: `seed:${index + 1}`,
    name: `隊伍 ${index + 1}`,
    seed: index + 1,
    teamNo: index + 1,
  }));
  const bracketConfig: StageConfig = { ...config, placementScope: 8 };
  const bracket =
    format === 'single_elim'
      ? generateSingleElimination(entrants, bracketConfig)
      : format === 'group_double_elim'
        ? generateGroupDoubleElimination(entrants, {
            ...config,
            placementRule: 'band',
          })
        : generateDoubleElimination(entrants, { ...bracketConfig, placementRule: 'band' });

  return (
    bracket.placementBands?.find(
      (band) => band.endRank > band.startRank && advanceCount >= band.startRank && advanceCount < band.endRank,
    ) ?? null
  );
}

export function validateStageInput(
  raw: RawStageInput,
  context: StageContext,
  defaultNewStageSettings = true,
): StageInputResult {
  return validateStageInputWithCompatibility(raw, context, false, defaultNewStageSettings);
}

/**
 * The same rules, applied to a config that is already stored.
 *
 * Generation must not trust `stages.config`: it was validated when it was
 * written, but the tournament around it moves — teams are deleted, stages are
 * reordered, and a stage that was last stops being last. Rather than a second
 * copy of the rules that could drift from the first, the stored config is
 * rendered back into the form's own shape and put through `validateStageInput`.
 */
function validateStageConfigWithCompatibility(
  name: string,
  config: StageConfig,
  context: StageContext,
  allowLegacyTwoTeamDoubleElimination: boolean,
  defaultNewStageSettings: boolean,
  allowUnknownSource = false,
): StageInputResult {
  if (config.time.extraEnds !== undefined && typeof config.time.extraEnds !== 'number') {
    return { ok: false, field: 'extraEnds', error: '時間到再打須為 0、1 或 2 局。' };
  }
  const text = (value: number | null | undefined): string =>
    value === null || value === undefined ? '' : String(value);

  return validateStageInputWithCompatibility(
    {
      name,
      format: config.format,
      allowDraws: config.allowDraws,
      ...(config.cycleCount === undefined ? {} : { cycleCount: config.cycleCount }),
      extraEnds: config.time.extraEnds === undefined ? undefined : text(config.time.extraEnds),
      pointsToWin: text(config.pointsToWin),
      forfeitWinScore: config.forfeitWinScore,
      forfeitLoseScore: config.forfeitLoseScore,
      byeWinScore: config.byeWinScore,
      byeLoseScore: config.byeLoseScore,
      groupCount: text(config.groupCount),
      groupMethod: config.groupMethod,
      sameUnit: config.sameUnit,
      pairingRule: config.pairingRule,
      byeRule: config.byeRule,
      tiebreakRule: config.tiebreakRule,
      crossGroupRule: config.crossGroupRule,
      finalRankingRule: config.finalRankingRule,
      roundCount: text(config.roundCount),
      grandFinal: config.grandFinal ?? '',
      placementRule: config.placementRule,
      tieMode: config.tieMode,
      placementScope: text(config.placementScope),
      advanceCount: text(config.advanceCount),
      // Only numbers survive as numbers: a stored string element is malformed.
      ...(config.groupAdvanceCounts === undefined
        ? {}
        : {
            groupAdvanceCounts: Array.isArray(config.groupAdvanceCounts)
              ? (config.groupAdvanceCounts as unknown[]).map((value) =>
                  typeof value === 'number' ? value : null)
              : config.groupAdvanceCounts,
          }),
      timeMode: config.time.mode,
      minutes: text(config.time.minutes),
      endsLimit: text(config.time.endsLimit),
      minutesPerEnd: text(config.time.minutesPerEnd),
      bufferMinutes: text(config.time.bufferMinutes),
    },
    context,
    allowLegacyTwoTeamDoubleElimination,
    defaultNewStageSettings,
    allowUnknownSource,
  );
}

export function validateStageConfig(
  name: string,
  config: StageConfig,
  context: StageContext,
): StageInputResult {
  return validateStageConfigWithCompatibility(name, config, context, true, false, true);
}

/** New Stage Plans do not inherit legacy-only bracket exceptions. */
export function validateStagePlanConfig(
  name: string,
  config: StageConfig,
  context: StageContext,
  defaultNewStageSettings = false,
): StageInputResult {
  return validateStageConfigWithCompatibility(
    name,
    config,
    context,
    false,
    defaultNewStageSettings,
  );
}

// ---------------------------------------------------------------------------
// jsonb round-tripping
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Read a stored `stages.config` back into the engine's shape.
 *
 * Defensive rather than trusting: the column is `jsonb` with no constraint, and
 * a row could predate any of these fields. Anything unreadable falls back to a
 * value the engine tolerates, so a malformed config renders a stage the
 * director can fix rather than a page that throws.
 */
export function readStageConfig(raw: unknown, format: StageFormat): StageConfig {
  const source = isRecord(raw) ? raw : {};
  const time = isRecord(source.time) ? source.time : {};
  const mode = TIME_MODES.includes(time.mode as TimeMode) ? (time.mode as TimeMode) : 'open';

  const config: StageConfig = {
    format,
    pointsToWin: positiveInt(source.pointsToWin) ?? 13,
    time: {
      mode,
      bufferMinutes: nonNegativeInt(time.bufferMinutes) ?? 10,
      ...(mode === 'ends'
        ? {
            endsLimit: positiveInt(time.endsLimit) ?? 5,
            minutesPerEnd: positiveInt(time.minutesPerEnd) ?? 8,
          }
        : { minutes: positiveInt(time.minutes) ?? 45 }),
    },
  };

  const forfeitWinScore = positiveInt(source.forfeitWinScore);
  if (forfeitWinScore !== null && forfeitWinScore <= config.pointsToWin) config.forfeitWinScore = forfeitWinScore;
  const forfeitLoseScore = nonNegativeInt(source.forfeitLoseScore);
  if (forfeitLoseScore !== null && forfeitLoseScore < (config.forfeitWinScore ?? config.pointsToWin)) {
    config.forfeitLoseScore = forfeitLoseScore;
  }

  if (format === 'round_robin' && typeof source.allowDraws === 'boolean') config.allowDraws = source.allowDraws;
  if (mode === 'timed' && (time.extraEnds === 0 || time.extraEnds === 1 || time.extraEnds === 2)) {
    config.time.extraEnds = time.extraEnds;
  }

  if (format === 'round_robin') {
    config.groupCount = positiveInt(source.groupCount) ?? 1;
    if (ROUND_ROBIN_CYCLES_ENABLED && isRoundRobinCycleCount(source.cycleCount) && source.cycleCount > 1) {
      config.cycleCount = source.cycleCount;
    }
  }
  if (format === 'group_double_elim') config.groupCount = positiveInt(source.groupCount) ?? 2;
  if (source.pairingRule === 'avoid-v1' || source.pairingRule === 'crossover-v1' || source.pairingRule === 'draw-v1') {
    config.pairingRule = source.pairingRule;
  }
  if (source.byeRule === 'draw' || source.byeRule === 'fill-best-next') config.byeRule = source.byeRule;
  if (format === 'round_robin' || format === 'group_double_elim') {
    if (source.groupMethod === 'random' || source.groupMethod === 'seed') {
      config.groupMethod = source.groupMethod as GroupMethod;
    } else if (format === 'group_double_elim') {
      config.groupMethod = 'random';
    }
    if (source.sameUnit === 'separate' || source.sameUnit === 'allow') {
      config.sameUnit = source.sameUnit as SameUnitRule;
    } else if (format === 'group_double_elim') {
      config.sameUnit = 'separate';
    }
  }
  if (format === 'swiss') config.roundCount = positiveInt(source.roundCount) ?? 3;
  if (format === 'double_elim') {
    config.grandFinal = GRAND_FINAL_MODES.includes(source.grandFinal as GrandFinalMode)
      ? (source.grandFinal as GrandFinalMode)
      : 'none';
    if (source.placementRule === 'band') config.placementRule = 'band';
  }
  if (format === 'group_double_elim') config.placementRule = 'band';
  if (
    format === 'single_elim' ||
    format === 'double_elim' ||
    format === 'group_double_elim'
  ) {
    if (TIE_MODES.includes(source.tieMode as TieMode)) {
      config.tieMode = source.tieMode as TieMode;
    } else if (format === 'group_double_elim') {
      config.tieMode = 'playoff';
    }
    if (
      (format === 'double_elim' || format === 'group_double_elim') &&
      config.tieMode === 'tie' &&
      config.placementRule !== 'band'
    ) {
      config.tieMode = 'playoff';
    }
  }
  if (
    format === 'single_elim' ||
    format === 'double_elim' ||
    format === 'group_double_elim'
  ) {
    const allowedScopes =
      format === 'single_elim' || config.placementRule === 'band'
        ? PLACEMENT_SCOPES
        : DOUBLE_ELIM_PLACEMENT_SCOPES;
    config.placementScope = allowedScopes.includes(source.placementScope as never)
      ? (source.placementScope as PlacementScope)
      : 2;
  }

  config.advanceCount = positiveInt(source.advanceCount);

  if (
    (format === 'round_robin' || format === 'group_double_elim') &&
    Array.isArray(source.groupAdvanceCounts) &&
    source.groupAdvanceCounts.every((count) => positiveInt(count) !== null)
  ) {
    // Kept even when its length or sum disagree with the rest of the config:
    // the validators reject it, which is safer than reading it as an even split.
    config.groupAdvanceCounts = source.groupAdvanceCounts as number[];
  }

  // #19 ranking keys: an unknown value reads as missing, i.e. the legacy rule.
  // Swiss stages carry tiebreakRule too since #67.
  if (tiebreakRuleAllowed(format, source.tiebreakRule)) {
    config.tiebreakRule = source.tiebreakRule;
  }
  if (format === 'swiss' && parseTiebreakOrder(config.tiebreakRule)?.kind === 'swiss-v3') {
    Object.assign(config, readSwissByeScores(config.pointsToWin, source));
  }
  if (
    (format === 'round_robin' || format === 'group_double_elim') &&
    CROSS_GROUP_RULES.includes(source.crossGroupRule as CrossGroupRule)
  ) {
    config.crossGroupRule = source.crossGroupRule as CrossGroupRule;
  }
  if (FINAL_RANKING_RULES.includes(source.finalRankingRule as FinalRankingRule)) {
    config.finalRankingRule = source.finalRankingRule as FinalRankingRule;
  }

  return config;
}

/**
 * The value written back to `stages.config`: the engine's config, and nothing
 * else.
 *
 * 這裡曾經多寫一個 `schedule` 鍵，把賽事的場地與開賽時間鏡射到每一個階段上。那
 * 個鏡射已經退休了——場地與比賽日現在是 `courts` 與 `event_days` 兩張真的表。
 *
 * 舊資料裡那個鍵**一律忽略，而不是沿用**，而且 `readStageConfig` 只讀它認得的欄
 * 位，所以忽略是自動發生的。這不是懶惰：舊格式的 `breaks[].startMinute` 是「開
 * 賽後幾分鐘」，新格式是「當天午夜起算幾分鐘」，沿用會把 12:00 的午休算成
 * 21:00。遷移檔已經把每一筆休息換算成絕對時間寫進 `event_days.breaks` 了，階段
 * 裡那一份是死資料。`./config.test.ts` 對這件事有一條測試。
 *
 * Returned as `Json` because that is what the column takes. The cast is
 * structural only — every field is a string, a number, a boolean, a null or an
 * object of those — and exists because `Json` demands an index signature that
 * an interface does not carry.
 */
export function toStoredConfig(config: StageConfig): Json {
  const stored: StageConfig = { ...config, time: { ...config.time } };
  if (stored.forfeitWinScore === stored.pointsToWin) delete stored.forfeitWinScore;
  if (stored.forfeitLoseScore === 0) delete stored.forfeitLoseScore;
  if (stored.format !== 'swiss' || parseTiebreakOrder(stored.tiebreakRule)?.kind !== 'swiss-v3') {
    delete stored.byeWinScore;
    delete stored.byeLoseScore;
  } else {
    if (stored.byeWinScore === stored.pointsToWin) delete stored.byeWinScore;
    if (stored.byeLoseScore === defaultSwissByeLoseScore(stored.pointsToWin, stored.byeWinScore)) {
      delete stored.byeLoseScore;
    }
  }
  if (stored.format !== 'round_robin') delete stored.allowDraws;
  if (!ROUND_ROBIN_CYCLES_ENABLED || stored.format !== 'round_robin' ||
      !isRoundRobinCycleCount(stored.cycleCount) || stored.cycleCount === 1) {
    delete stored.cycleCount;
  }
  if (stored.time.mode !== 'timed') delete stored.time.extraEnds;
  if (stored.format !== 'round_robin' && stored.format !== 'group_double_elim') {
    delete stored.groupMethod;
    delete stored.sameUnit;
  }
  if (stored.format !== 'round_robin' && stored.format !== 'group_double_elim') {
    delete stored.groupCount;
  }
  if (
    stored.format !== 'single_elim' &&
    stored.format !== 'double_elim' &&
    stored.format !== 'group_double_elim'
  ) {
    delete stored.placementScope;
    delete stored.tieMode;
  }
  if (stored.format !== 'double_elim' && stored.format !== 'group_double_elim') {
    delete stored.placementRule;
  }
  if (stored.format !== 'single_elim' && stored.format !== 'double_elim') {
    delete stored.byeRule;
  }
  if (stored.format !== 'double_elim') delete stored.grandFinal;
  if (stored.format === 'group_double_elim') delete stored.roundCount;
  if (
    !groupCountAllowsAdvanceCounts(stored.format, stored.groupCount) ||
    stored.advanceCount === null || stored.advanceCount === undefined
  ) {
    delete stored.groupAdvanceCounts;
  }
  if (stored.format !== 'round_robin' && stored.format !== 'swiss') delete stored.tiebreakRule;
  if (stored.format !== 'round_robin' && stored.format !== 'group_double_elim') {
    delete stored.crossGroupRule;
  }
  // Only the last stage (nothing advances out of it) carries the final ranking.
  if (stored.advanceCount !== null && stored.advanceCount !== undefined) {
    delete stored.finalRankingRule;
  }
  return stored as unknown as Json;
}

/** Defaults for a brand-new stage, so the form opens on something playable. */
export function defaultStageConfig(format: StageFormat): StageConfig {
  const base: StageConfig = {
    format,
    pointsToWin: 13,
    time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    advanceCount: null,
    pairingRule: 'avoid-v1',
  };

  // A new stage is the last one until something is added after it; group
  // double elimination never is.
  if (format !== 'group_double_elim') base.finalRankingRule = NEW_STAGE_RANKING.finalRankingRule;

  const tiebreakRule = newStageTiebreakRule(format);
  if (tiebreakRule !== undefined) base.tiebreakRule = tiebreakRule;
  if (format === 'round_robin' || format === 'group_double_elim') {
    base.crossGroupRule = NEW_STAGE_RANKING.crossGroupRule;
  }

  if (format === 'round_robin' || format === 'group_double_elim') {
    base.groupCount = format === 'round_robin' ? 1 : 2;
    base.groupMethod = 'random';
    base.sameUnit = 'separate';
  }
  if (format === 'swiss') base.roundCount = 3;
  if (format === 'double_elim') base.grandFinal = 'none';
  if (format === 'double_elim' || format === 'group_double_elim') base.placementRule = 'band';
  if (
    format === 'single_elim' ||
    format === 'double_elim' ||
    format === 'group_double_elim'
  ) {
    base.placementScope = 2;
    base.tieMode = 'playoff';
  }

  return base;
}

/** Fields whose change alters match keys, slots, or the next stage's draw. */
export function graphAffectingStageConfigChanged(
  current: StageConfig,
  next: StageConfig,
): boolean {
  const signature = (config: StageConfig): readonly unknown[] => [
    config.format,
    config.pairingRule ?? null,
    config.byeRule ?? null,
    config.format === 'round_robin' ? (config.groupCount ?? 1) : null,
    config.format === 'round_robin' ? (config.cycleCount ?? 1) : null,
    config.format === 'round_robin' ? (config.groupMethod ?? 'legacy') : null,
    config.format === 'round_robin' ? (config.sameUnit ?? 'legacy') : null,
    config.format === 'group_double_elim' ? (config.groupCount ?? 2) : null,
    config.format === 'group_double_elim' ? (config.groupMethod ?? null) : null,
    config.format === 'group_double_elim' ? (config.sameUnit ?? null) : null,
    config.format === 'swiss' ? (config.roundCount ?? 3) : null,
    config.format === 'double_elim' ? (config.grandFinal ?? 'none') : null,
    config.format === 'double_elim' || config.format === 'group_double_elim'
      ? config.placementRule ?? null
      : null,
    config.format === 'single_elim' ||
    config.format === 'double_elim' ||
    config.format === 'group_double_elim'
      ? config.tieMode ?? null
      : null,
    config.format === 'single_elim' ||
    config.format === 'double_elim' ||
    config.format === 'group_double_elim'
      ? (config.placementScope ?? 2)
      : null,
    config.advanceCount ?? null,
    // Mirrors the structure signature of guard_stage_graph_config_v1 (M3).
    config.groupAdvanceCounts === undefined ? [false] : [true, config.groupAdvanceCounts],
  ];

  return JSON.stringify(signature(current)) !== JSON.stringify(signature(next));
}
