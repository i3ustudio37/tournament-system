/**
 * Per-group advance counts (#18): `StageConfig.groupAdvanceCounts`.
 *
 * Pure rules, shared by the config validator, the advancement planner, schedule
 * generation and the stage form. TS twin of the helpers in
 * `supabase/migrations/20261006110000_group_advance_counts.sql`
 * (`group_advance_counts_shape_valid_v1`, `_valid_v1`, `_fit_groups_v1`);
 * `./group-advance-counts.test.ts` runs one shared case table through both.
 *
 * Group sizes are balanced (they differ by at most one and the first
 * `N mod G` groups of the canonical layout are the larger ones), but which
 * groups actually are larger depends on the draw. Without a draw the rules are
 * therefore position independent: they ask whether SOME balanced layout fits
 * the counts. With a draw each count is checked against its own group.
 */

import type { StageConfig, StageFormat } from '@/lib/engine';

export const GROUP_ADVANCE_COUNT_MIN = 1;
export const GROUP_ADVANCE_COUNT_MAX = 200;
const GROUP_COUNT_MIN = 2;
const GROUP_COUNT_MAX = 32;
const ADVANCE_TOTAL_MIN = 2;

export const UNEQUAL_COUNTS_PAIRING_MESSAGE =
  '各組晉級數不同時，固定依名次排種子，不能使用交叉配對、抽籤或輪空補位。';
export const UNEQUAL_COUNTS_PAIRING_HINT = '各組晉級數不同時，固定依名次排種子';
export const MALFORMED_SOURCE_COUNTS_MESSAGE =
  '前一個階段的各組晉級數設定不正確，請先修正前一個階段。';

function isSafeIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export type GroupAdvanceCountsState = 'absent' | 'malformed' | 'equal' | 'unequal';

/**
 * absent: no key. malformed: a key that is not a well formed list for this
 * config (length = groupCount 2..32, integers 1..200, sum = advanceCount).
 * equal: every group sends the same number (an even split). unequal: anything else.
 */
export function groupAdvanceCountsState(
  config: Pick<StageConfig, 'groupCount' | 'advanceCount' | 'groupAdvanceCounts'> | undefined,
): GroupAdvanceCountsState {
  if (config === undefined) return 'absent';
  const counts: unknown = config.groupAdvanceCounts;
  if (counts === undefined) return 'absent';
  if (
    !Array.isArray(counts) ||
    !isSafeIntegerInRange(config.groupCount, GROUP_COUNT_MIN, GROUP_COUNT_MAX) ||
    counts.length !== config.groupCount ||
    !isSafeIntegerInRange(config.advanceCount, ADVANCE_TOTAL_MIN, GROUP_ADVANCE_COUNT_MAX) ||
    !counts.every((count) =>
      isSafeIntegerInRange(count, GROUP_ADVANCE_COUNT_MIN, GROUP_ADVANCE_COUNT_MAX))
  ) return 'malformed';
  const list = counts as number[];
  if (list.reduce((total, count) => total + count, 0) !== config.advanceCount) return 'malformed';
  return list.every((count) => count === list[0]) ? 'equal' : 'unequal';
}

/** True only for a well formed key whose groups do not all send the same number. */
export function hasUnequalGroupAdvanceCounts(
  config: Pick<StageConfig, 'groupCount' | 'advanceCount' | 'groupAdvanceCounts'> | undefined,
): boolean {
  return groupAdvanceCountsState(config) === 'unequal';
}

/** The counts when the key is well formed and unequal, otherwise `undefined`. */
export function unequalGroupAdvanceCounts(
  config: Pick<StageConfig, 'groupCount' | 'advanceCount' | 'groupAdvanceCounts'> | undefined,
): number[] | undefined {
  return groupAdvanceCountsState(config) === 'unequal' ? config!.groupAdvanceCounts : undefined;
}

/** Spread into a `NextStageInput`: the source's unequal counts, or nothing. */
export function sourceCountsInput(
  source: { config: Pick<StageConfig, 'groupCount' | 'advanceCount' | 'groupAdvanceCounts'> },
): { sourceGroupAdvanceCounts?: number[] } {
  const counts = unequalGroupAdvanceCounts(source.config);
  return counts === undefined ? {} : { sourceGroupAdvanceCounts: counts };
}

/** Group sizes in canonical order: the first `N mod G` groups have one extra team. */
export function balancedGroupSizes(entrantCount: number, groupCount: number): number[] {
  const base = Math.floor(entrantCount / groupCount);
  const larger = entrantCount % groupCount;
  return Array.from({ length: groupCount }, (_unused, index) => base + (index < larger ? 1 : 0));
}

/** The smallest and largest balanced group, and how many groups are the larger kind. */
export function groupSizeBounds(
  entrantCount: number,
  groupCount: number,
): { smallest: number; largest: number; larger: number } {
  const smallest = Math.floor(entrantCount / groupCount);
  const larger = entrantCount % groupCount;
  return { smallest, largest: smallest + (larger > 0 ? 1 : 0), larger };
}

/**
 * Position-independent limits: can ANY balanced layout of `entrantCount` teams
 * into `counts.length` groups hold these counts? `null` when it can.
 * Mirrors `private.group_advance_counts_valid_v1` (entrant count known).
 */
export function groupAdvanceCountsLimitError(input: {
  counts: readonly number[];
  entrantCount: number;
  /** group_double_elim only. */
  placementScope?: number;
}): string | null {
  const { counts, entrantCount, placementScope } = input;
  const groupCount = counts.length;
  const { smallest, largest, larger } = groupSizeBounds(entrantCount, groupCount);
  const sizeText = smallest === largest
    ? `每組 ${smallest} 隊`
    : `有 ${larger} 組 ${largest} 隊、其餘 ${groupCount - larger} 組 ${smallest} 隊`;
  const where = `${entrantCount} 隊分成 ${groupCount} 組（${sizeText}）`;

  if (smallest < 1) return `${where}，有組別沒有隊伍，無法設定各組晉級數。`;

  let aboveSmallest = 0;
  let wholeSmallest = 0;
  for (const count of counts) {
    if (count > largest) return `${where}，每組最多晉級 ${largest} 隊。`;
    if (count > smallest) aboveSmallest += 1;
    if (placementScope !== undefined && count > placementScope) {
      // Beyond placementScope only a whole group may advance.
      if (count === smallest && smallest < largest) wholeSmallest += 1;
      else if (count !== smallest && count !== largest) {
        return `每組晉級超過名次範圍（前 ${placementScope} 名）時必須整組晉級，` +
          `${where}的整組是 ${smallest === largest ? smallest : `${smallest} 或 ${largest}`} 隊。`;
      }
    }
  }
  if (aboveSmallest > larger) {
    return `${where}，晉級 ${smallest + 1} 隊以上的組別最多只能有 ${larger} 組。`;
  }
  if (wholeSmallest > groupCount - larger) {
    return `${where}，整組晉級 ${smallest} 隊的組別最多只能有 ${groupCount - larger} 組。`;
  }
  return null;
}

/**
 * Each count against its own drawn group. `null` when every count fits.
 * Mirrors `private.group_advance_counts_fit_groups_v1` without the tie rule,
 * which needs the bracket generator and lives in `config.ts`.
 */
export function groupAdvanceCountsFitError(input: {
  counts: readonly number[];
  groupSizes: readonly number[];
  /** group_double_elim only. */
  placementScope?: number;
  labelOf: (group: number) => string;
}): string | null {
  const { counts, groupSizes, placementScope, labelOf } = input;
  if (groupSizes.length !== counts.length) {
    return `各組晉級數有 ${counts.length} 個數字，但分組有 ${groupSizes.length} 組。`;
  }
  for (let index = 0; index < counts.length; index += 1) {
    const count = counts[index]!;
    const size = groupSizes[index]!;
    const label = labelOf(index + 1);
    if (count > size) {
      return `${label} 組只有 ${size} 隊，但設定晉級 ${count} 隊。`;
    }
    if (placementScope !== undefined && count > placementScope && count !== size) {
      return `${label} 組晉級 ${count} 隊超過名次範圍（前 ${placementScope} 名），` +
        `且不是整組晉級（${size} 隊）。`;
    }
  }
  return null;
}

/** Why a count list cannot be saved or generated against the drawn groups; zh-TW. */
export function drawnGroupsMismatchMessage(detail: string): string {
  return `各組晉級數和抽籤後的分組人數不符：${detail}` +
    '請到賽制頁調整各組晉級數，或先在賽制頁抽籤再設定。';
}

export function groupCountAllowsAdvanceCounts(format: StageFormat, groupCount: number | undefined): boolean {
  return (format === 'round_robin' || format === 'group_double_elim') &&
    groupCount !== undefined && groupCount >= GROUP_COUNT_MIN;
}

// ---------------------------------------------------------------------------
// Form helpers (pure, so the toggle and the sum are testable without a DOM)
// ---------------------------------------------------------------------------

/** The text fields of the per-group inputs, resized to `groupCount` boxes. */
export function resizeCountTexts(
  texts: readonly string[],
  groupCount: number,
  fill: string,
): string[] {
  return Array.from({ length: groupCount }, (_unused, index) => texts[index] ?? fill);
}

/** The per-group boxes when switching on 「各組分別設定」: seed them from an even split. */
export function seedCountTexts(
  advanceCount: number | null,
  groupCount: number,
  existing?: readonly number[],
): string[] {
  if (existing !== undefined && existing.length === groupCount) return existing.map(String);
  if (advanceCount === null || groupCount < 2) return Array.from({ length: groupCount }, () => '');
  const each = Math.floor(advanceCount / groupCount);
  const extra = advanceCount % groupCount;
  return Array.from({ length: groupCount }, (_unused, index) =>
    String(Math.max(1, each + (index < extra ? 1 : 0))));
}

/** Parsed integer values of the boxes, `null` where a box is empty or not a whole number. */
export function parseCountTexts(texts: readonly string[]): (number | null)[] {
  return texts.map((text) => {
    const trimmed = text.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const value = Number(trimmed);
    return Number.isSafeInteger(value) ? value : null;
  });
}

/** The auto-sum shown under the boxes; `null` while any box is empty or invalid. */
export function sumCountTexts(texts: readonly string[]): number | null {
  const parsed = parseCountTexts(texts);
  if (parsed.some((value) => value === null)) return null;
  return (parsed as number[]).reduce((total, value) => total + value, 0);
}

/** All boxes equal means an even split: nothing to restrict and nothing to store. */
export function countTextsAreEqual(texts: readonly string[]): boolean {
  const parsed = parseCountTexts(texts);
  return parsed.length > 0 && parsed.every((value) => value !== null && value === parsed[0]);
}

export interface GroupCountsEditorModel {
  /** The boxes, resized to the group count. */
  texts: string[];
  /** The auto-sum, or `null` while a box is empty or invalid. */
  sum: number | null;
  /** A message when the numbers cannot be saved, otherwise `null`. */
  error: string | null;
  /** Under each box: the group's real size (drawn) or the size range (not drawn yet). */
  sizeHints: string[];
  /** The input `max`: the biggest group a count could fit. */
  maxPerGroup: number;
  /** True when the sizes come from a current draw rather than from the balanced range. */
  drawn: boolean;
  /** True when every box holds the same number: stored as an even split (no key). */
  equal: boolean;
}

/**
 * What the 「各組分別設定」 editor shows and checks. With a current draw each box
 * is checked against its own group; without one, against the position
 * independent limits (the same rule the database applies at save time).
 */
export function groupCountsEditorModel(input: {
  texts: readonly string[];
  groupCount: number;
  entrantCount: number | null | undefined;
  format: StageFormat;
  placementScope: number;
  drawGroupSizes?: readonly number[] | null;
  labelOf: (group: number) => string;
}): GroupCountsEditorModel {
  const { groupCount, entrantCount, format, labelOf } = input;
  const texts = resizeCountTexts(input.texts, groupCount, '1');
  const sum = sumCountTexts(texts);
  const parsed = parseCountTexts(texts);
  const drawSizes = input.drawGroupSizes != null && input.drawGroupSizes.length === groupCount
    ? input.drawGroupSizes
    : null;
  const known = entrantCount != null && entrantCount >= groupCount * 2;
  const scope = format === 'group_double_elim' ? input.placementScope : undefined;

  const sizeHints = texts.map((_text, index) => {
    if (drawSizes !== null) return `本組 ${drawSizes[index]} 隊`;
    if (!known) return '';
    const { smallest, largest } = groupSizeBounds(entrantCount, groupCount);
    return smallest === largest ? `每組 ${smallest} 隊` : `約 ${smallest}–${largest} 隊`;
  });
  const maxPerGroup = drawSizes !== null
    ? Math.max(...drawSizes)
    : known ? groupSizeBounds(entrantCount, groupCount).largest : GROUP_ADVANCE_COUNT_MAX;

  let error: string | null = null;
  if (parsed.some((value) => value === null || value < GROUP_ADVANCE_COUNT_MIN
    || value > GROUP_ADVANCE_COUNT_MAX)) {
    error = `每組都要填 ${GROUP_ADVANCE_COUNT_MIN} 到 ${GROUP_ADVANCE_COUNT_MAX} 的整數。`;
  } else if (drawSizes !== null) {
    error = groupAdvanceCountsFitError({
      counts: parsed as number[],
      groupSizes: drawSizes,
      ...(scope === undefined ? {} : { placementScope: scope }),
      labelOf,
    });
  } else if (known && !countTextsAreEqual(texts)) {
    error = groupAdvanceCountsLimitError({
      counts: parsed as number[],
      entrantCount,
      ...(scope === undefined ? {} : { placementScope: scope }),
    });
  }

  return {
    texts,
    sum,
    error,
    sizeHints,
    maxPerGroup,
    drawn: drawSizes !== null,
    equal: countTextsAreEqual(texts),
  };
}
