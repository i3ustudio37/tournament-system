import type { ScoreState } from '@/app/(app)/t/[id]/scoring/actions';
import type { StageFormat } from '@/lib/engine';
import { describeMatchKey } from '@/lib/stages/labels';
import { shortMatchNo, type BoardMatch } from './model';
import type { VoidBlockedRow } from './void-result';

const BLOCKED_LEAD = '這次沒有存檔：更正後晉級名單會變動，請先取消下一階段這幾場：';

/**
 * U2 (M48) 就地換隊 copy. Every new operator-facing string lives here; other
 * files only reference these constants.
 */
export const RANK_CONFIRM_COPY = {
  title: '更正比分',
  groups: (list: string) => `${list}名次變動，存檔後要重新確認名次。`,
  swap: (outTeam: string, inTeam: string) => `${outTeam} 退出晉級名單，${inTeam} 接手原籤位`,
  orderOnly: '名次順序會改變，晉級隊伍和籤位都不變。',
  check: '我已核對紙本比分',
  confirm: '儲存更正',
  back: '返回',
  /** F4: the board shows this lead above schedule rows; `blocked()` is built from it. */
  blockedLead: BLOCKED_LEAD,
  blocked: (list: string, truncated: boolean) => `${BLOCKED_LEAD}${list}${truncated ? '，另有其他場次' : ''}。`,
  fullUnwind: '未儲存：這個更正無法在原籤位換隊，下一階段須整個退回。請先將下一階段的比賽逐場「取消賽果」，再到「晉級處理」撤回晉級；改完比分、重新確認名次後，再送出晉級。',
  unsupported: '未儲存：下一階段的賽制無法在系統內換隊，也無法退回。請保留紙本紀錄，並以大會公告處理。',
  goToBoard: '這次沒有存檔：更正後名次或晉級名單會變動，請到主控板更正。',
  boardHint: '請到主控板處理。',
} as const;

/** What the operator confirms. Team names only; ids never reach the dialog. */
export interface RankConfirm {
  revision: number;
  groups: string[];
  swaps: { outTeam: string; inTeam: string }[];
  relabeled: boolean;
}

const BLOCKED_PREFIX = RANK_CONFIRM_COPY.blocked('\u0000', false).split('\u0000')[0];

/** Elimination receivers can be unwound match by match; round robin and Swiss cannot. */
export function receivingUnwindable(format: string | null | undefined): boolean {
  return format === null || format === undefined || format === 'single_elim' || format === 'double_elim';
}

/** `advancement_tie` and the rollback path's whole-stage refusal, by receiving format. */
export function fullUnwindMessage(receivingFormat: string | null | undefined): string {
  return receivingUnwindable(receivingFormat) ? RANK_CONFIRM_COPY.fullUnwind : RANK_CONFIRM_COPY.unsupported;
}

/** A receiving-stage match to void first. Names only; ids never reach the message. */
export interface RankBlockedItem {
  stageName: string; matchKey: string; matchNo: number | null; teamA?: string | null; teamB?: string | null;
  stageFormat?: StageFormat;
}

/**
 * Each item reads like the board row, as in U1's `voidBlockedLabels`:
 * `階段名 #場次號 隊A－隊B`; `階段名 #場次號` when a team name is missing;
 * `階段名 · 場次描述` when there is no match number.
 */
export function rankBlockedLabel(item: RankBlockedItem): string {
  if (item.matchNo === null) return `${item.stageName} · ${describeMatchKey(item.matchKey, undefined, item.stageFormat)}`;
  const teams = item.teamA && item.teamB ? ` ${item.teamA}－${item.teamB}` : '';
  return `${item.stageName} #${item.matchNo}${teams}`.replace(/\s+/g, ' ').trim();
}

/** Latest match first (void order); no number last; ties by match key. */
export function orderRankBlocked<T extends RankBlockedItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.matchNo === b.matchNo ? (a.matchKey < b.matchKey ? -1 : a.matchKey > b.matchKey ? 1 : 0)
    : a.matchNo === null ? 1 : b.matchNo === null ? -1 : b.matchNo - a.matchNo);
}
export function rankBlockedMessage(items: readonly RankBlockedItem[], truncated: boolean): string {
  return RANK_CONFIRM_COPY.blocked(orderRankBlocked(items).map(rankBlockedLabel).join('、'), truncated);
}

/** F4: which matches the board lists, in the message's order. Match ids and numbers only. */
export interface RankBlockedList { matches: { id: string; matchNo: number | null }[]; truncated: boolean }

/** Board rows for the list; a match missing from the board shows only its number, like `voidBlockedRows`. */
export function rankBlockedRows(blocked: RankBlockedList, matches: readonly BoardMatch[]): VoidBlockedRow[] {
  return blocked.matches.map((b) => {
    const match = matches.find((x) => x.id === b.id) ?? null;
    return { id: b.id, match, matchNo: match ? shortMatchNo(match) : b.matchNo === null ? '—' : `#${b.matchNo}` };
  });
}

/** True for the three U2 refusals (blocked list, full unwind, unsupported). */
export function isRankBlockedMessage(error: string | null | undefined): boolean {
  return typeof error === 'string' && (error === RANK_CONFIRM_COPY.fullUnwind || error === RANK_CONFIRM_COPY.unsupported
    || error.startsWith(BLOCKED_PREFIX));
}

/**
 * F3: the full-unwind and unsupported refusals also come from advancement_tie,
 * where no later match need be scored, so they carry no "later matches scored" reason.
 * `laterScored` is the pre-U2 path: a scored-later block whose rollback preview
 * then answered blocked_next_stage (same sentence as fullUnwind); the reason holds there.
 */
export function blockedReasonApplies(error: string | null | undefined, laterScored = false): boolean {
  return laterScored || (error !== RANK_CONFIRM_COPY.fullUnwind && error !== RANK_CONFIRM_COPY.unsupported);
}

/** The dialog body, in order: changed groups, one line per swap, or the order-only note. */
export function rankConfirmLines(confirm: Pick<RankConfirm, 'groups' | 'swaps'>): string[] {
  const lines: string[] = [];
  if (confirm.groups.length) lines.push(RANK_CONFIRM_COPY.groups(confirm.groups.join('、')));
  for (const swap of confirm.swaps) lines.push(RANK_CONFIRM_COPY.swap(swap.outTeam, swap.inTeam));
  if (!lines.length) lines.push(RANK_CONFIRM_COPY.orderOnly);
  return lines;
}

export function canConfirmRank(checked: boolean, busy: boolean): boolean {
  return checked && !busy;
}

/**
 * The organizer scoring page has no confirmation dialog: a `confirm` result is
 * shown as "go to the board", and the U2 refusals get the board hint appended.
 * Nothing is saved either way.
 */
export function scoringPageState(state: ScoreState): ScoreState {
  if (state.confirm) return { error: RANK_CONFIRM_COPY.goToBoard, savedAt: null };
  if (isRankBlockedMessage(state.error)) {
    // The match list is for the board only; the scoring page keeps the sentence.
    return { error: `${state.error}${RANK_CONFIRM_COPY.boardHint}`, savedAt: state.savedAt, ...(state.code === undefined ? {} : { code: state.code }) };
  }
  return state;
}
