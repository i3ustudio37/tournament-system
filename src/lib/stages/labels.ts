/**
 * Human labels for the things the engine names in machine terms.
 *
 * `match_key` is the persistence layer's idempotency key, not a caption — a
 * director told that `de:lb:r4:m1` blocks their regeneration has been told
 * nothing. Every key the four generators emit is decoded here.
 *
 * Pure, so `./labels.test.ts` exercises it directly.
 */

import type { GrandFinalMode, StageFormat, TimeConfig, TimeMode } from '@/lib/engine';
import { occupancyMinutes } from '@/lib/engine';
import type { StageRecord } from './types';

export const FORMAT_LABELS: Record<StageFormat, string> = {
  round_robin: '分組循環',
  swiss: '瑞士制',
  single_elim: '單敗淘汰',
  double_elim: '雙敗淘汰',
  group_double_elim: '分組雙敗淘汰',
};

/**
 * A stage's format as the director reads it (#93 W3): a round robin played as
 * one group is plain 「循環」, not 「分組循環」. Display only — the public
 * contract's `formatLabel` keeps `FORMAT_LABELS` (ADR 0005).
 */
export function stageFormatLabel(format: StageFormat, groupCount: number | null | undefined): string {
  if (format === 'round_robin' && (groupCount ?? 1) < 2) return '循環';
  return FORMAT_LABELS[format];
}

export const TIME_MODE_LABELS: Record<TimeMode, string> = {
  timed: '限時',
  ends: '限局數',
  open: '不限時',
};

export const GRAND_FINAL_LABELS: Record<GrandFinalMode, string> = {
  none: '不打冠軍賽',
  single: '單場決勝',
  reset: '敗部需連勝兩場',
};

/** One line each, because the difference between them decides who wins. */
export const GRAND_FINAL_HINTS: Record<GrandFinalMode, string> = {
  none: '不加賽：勝部冠軍直接第 1 名，敗部冠軍第 2 名。',
  single: '加賽一場定勝負，贏的隊伍就是冠軍。',
  reset: '真正的雙敗制：敗部冠軍必須連贏勝部冠軍兩場才能奪冠。',
};

/** Spreadsheet-style group letters: `A` … `Z`, `AA`, `AB`, … */
export function groupLabel(group: number): string {
  if (!Number.isSafeInteger(group) || group < 1) return String(group);

  let remainder = group;
  let label = '';
  while (remainder > 0) {
    const digit = (remainder - 1) % 26;
    label = String.fromCharCode(65 + digit) + label;
    remainder = Math.floor((remainder - 1) / 26);
  }

  return label;
}

/**
 * A group letter within a division's ordered stage chain.
 *
 * Group numbers remain local to each stage in storage and match keys. Only the
 * display ordinal accumulates groups from earlier round-robin and grouped
 * double-elimination stages.
 */
export function groupLetter(
  stages: readonly StageRecord[],
  stageId: string,
  localGroupNo: number,
): string {
  const stage = stages.find((entry) => entry.id === stageId);
  if (stage === undefined || !Number.isSafeInteger(localGroupNo) || localGroupNo < 1) {
    return groupLabel(localGroupNo);
  }

  const offset = stages.reduce((total, earlier) => {
    if (earlier.divisionId !== stage.divisionId || earlier.stageOrder >= stage.stageOrder) return total;

    if (earlier.format === 'round_robin') {
      const count = earlier.config.groupCount ?? 0;
      return total + (count >= 2 ? count : 0);
    }
    if (earlier.format === 'group_double_elim') {
      const count = earlier.config.groupCount ?? 0;
      return total + (count >= 2 ? count : 0);
    }
    return total;
  }, 0);

  return groupLabel(offset + localGroupNo);
}

/**
 * A match key as a phrase a director can find on the draw sheet.
 *
 * Unrecognised keys come back unchanged rather than being rendered as an empty
 * string: a key this function has not been taught is still an identifier, and
 * showing it is more useful than hiding it.
 */
export function describeMatchKey(
  key: string,
  labelGroup: (localGroupNo: number) => string = groupLabel,
  format?: StageFormat,
): string {
  if (key === 'pl:p3-4' && format !== 'double_elim') return '季軍賽';
  const placement = /^(?:gde:g(\d+):pl:|pl:(?:de:)?)(?:p(\d+)-(\d+)(?::(s1|s2|f|t))?)?$/.exec(key);
  if (placement) {
    const [, group, start, end, purpose] = placement;
    const label = describePlacement(Number(start), Number(end), purpose);
    return group ? `${labelGroup(Number(group))} 組 ${label}` : label;
  }

  const roundRobin = /^rr:g(\d+):r(\d+):m(\d+)$/.exec(key);
  if (roundRobin) {
    return `${labelGroup(Number(roundRobin[1]))} 組 · 第 ${roundRobin[2]} 輪 第 ${roundRobin[3]} 場`;
  }

  const swiss = /^swiss:r(\d+):m(\d+)$/.exec(key);
  if (swiss) return `第 ${swiss[1]} 輪 第 ${swiss[2]} 場`;

  const single = /^se:r(\d+):m(\d+)$/.exec(key);
  if (single) return `第 ${single[1]} 輪 第 ${single[2]} 場`;

  const bracket = /^de:(wb|lb):r(\d+):m(\d+)$/.exec(key);
  if (bracket) {
    const side = bracket[1] === 'wb' ? '勝部' : '敗部';
    return `${side} · 第 ${bracket[2]} 輪 第 ${bracket[3]} 場`;
  }

  const groupedBracket = /^gde:g(\d+):(wb|lb):r(\d+):m(\d+)$/.exec(key);
  if (groupedBracket) {
    const group = labelGroup(Number(groupedBracket[1]));
    const side = groupedBracket[2] === 'wb' ? '勝部' : '敗部';
    return `${group} 組 ${side}第 ${groupedBracket[3]} 輪第 ${groupedBracket[4]} 場`;
  }

  const grandFinal = /^de:gf:(\d+)$/.exec(key);
  if (grandFinal) {
    return grandFinal[1] === '1' ? '冠軍賽' : `冠軍賽 第 ${grandFinal[1]} 場`;
  }

  return key;
}

/** Match-key description with group letters resolved in its stage context. */
export function describeStageMatchKey(
  key: string,
  stages: readonly StageRecord[],
  stageId: string,
): string {
  const format = stages.find((stage) => stage.id === stageId)?.format;
  return describeMatchKey(key, (localGroupNo) => groupLetter(stages, stageId, localGroupNo), format);
}

/** Visible match-number label; automatic byes have no number. */
export function matchNumberLabel(matchNo: number | null): string | null {
  return matchNo === null ? null : `場次 ${matchNo}`;
}

function describePlacement(
  start: number,
  end: number,
  purpose: string | undefined,
): string {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || start >= end) return '名次賽';
  const first = purpose === 't' ? end - 1 : start;
  const last = purpose === 'f' ? start + 1 : end;
  return `${first}–${last}名賽`;
}

/**
 * How long one match ties up a court, spelled out.
 *
 * The arithmetic is shown rather than the total alone. A director setting 5
 * ends at 8 minutes with a 10-minute buffer is deciding how many matches fit in
 * a day; "50 分鐘" answers that only if they can see where it came from, and
 * the sum is exactly what they get wrong. The total itself is the engine's —
 * `occupancyMinutes` — not a second copy of the formula.
 */
export function describeOccupancy(time: TimeConfig): string {
  const total = occupancyMinutes(time);
  const buffer = `${time.bufferMinutes} 分鐘緩衝`;
  const play =
    time.mode === 'ends'
      ? `${time.endsLimit ?? 0} 局 × ${time.minutesPerEnd ?? 0} 分鐘`
      : `${time.mode === 'open' ? '預估 ' : ''}${time.minutes ?? 0} 分鐘`;

  return `${play} + ${buffer} = 每場地 ${total} 分鐘`;
}

/**
 * A start time as the schedule should read it.
 *
 * `exact` is false whenever the stage's time mode is `ends` or `open`, where
 * the clock time is a planning estimate rather than a commitment. The 約 is the
 * whole difference between a court call and a guess, so it is never dropped.
 */
export function formatStartTime(clock: string, exact: boolean): string {
  return exact ? clock : `約 ${clock}`;
}
