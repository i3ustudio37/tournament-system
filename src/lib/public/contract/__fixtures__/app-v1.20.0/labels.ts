/* eslint-disable */
// @ts-nocheck
// Source: 06b0430669b928002054eee06098f6059cfca6f2 apps/participant/src/model/labels.ts
/**
 * 契約 enum 的顯示文字（與網站 `src/lib/ui/status.ts` 同一套字）。
 *
 * 契約只新增（規格 §3.3）：伺服器之後可能送來這版 App 不認得的值，一律顯示
 * 「其他」或略過，不可當掉或猜意思。
 */
import type { PublicMatchV1, PublicUnitCategoryV1 } from '@contract/v1';

export const OTHER = '其他';

export type MatchBadge = 'bye' | 'voided' | 'reserved' | 'playing' | 'done' | 'pending' | 'other';

const BADGE_LABELS: Record<MatchBadge, string> = {
  bye: '輪空',
  voided: '不用打',
  reserved: '保留時段',
  playing: '進行中',
  done: '完成',
  pending: '待賽',
  other: OTHER,
};

/** 旗標優先於 `status`：輪空、不用打、預留時段都不是一場要打的比賽。 */
export function matchBadge(match: Pick<PublicMatchV1, 'bye' | 'voided' | 'reserved' | 'status'>): MatchBadge {
  if (match.bye) return 'bye';
  if (match.voided) return 'voided';
  if (match.reserved) return 'reserved';
  switch (match.status) {
    case 'playing':
    case 'done':
    case 'pending':
      return match.status;
    default:
      return 'other';
  }
}

export function matchBadgeLabel(badge: MatchBadge): string {
  return BADGE_LABELS[badge];
}

const ADVANCEMENT_LABELS: Record<string, string> = { advanced: '已晉級', out: '未晉級', tbd: '待定' };

/** `null`（沒有下一階段）→ `null`；不認得的值 → 「其他」。 */
export function advancementLabel(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return ADVANCEMENT_LABELS[value] ?? OTHER;
}

const STAGE_PROGRESS_LABELS: Record<string, string> = { not_started: '尚未開始', in_progress: '進行中', complete: '已完成' };

/**
 * `stages[].progress`（#70，web v1.4.1 起）的顯示文字。舊伺服器沒有這個欄位 → `null`，
 * 不顯示階段狀態；不退回讀 `status`（網站從不更新它，恆為 `draft`）。
 */
export function stageProgressLabel(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return (typeof value === 'string' ? STAGE_PROGRESS_LABELS[value] : undefined) ?? OTHER;
}

const UNIT_ORDER: PublicUnitCategoryV1[] = ['supervisor', 'host', 'executor', 'coHost', 'sponsor'];

const UNIT_LABELS: Record<PublicUnitCategoryV1, string> = {
  supervisor: '指導單位',
  host: '主辦單位',
  executor: '承辦單位',
  coHost: '協辦單位',
  sponsor: '贊助單位',
};

/** 依 指導→主辦→承辦→協辦→贊助 排序；不認得的類別與空類別略過。 */
export function unitLines(units: Partial<Record<string, unknown>> | null | undefined): { label: string; names: string[] }[] {
  if (!units) return [];
  return UNIT_ORDER.flatMap((category) => {
    const names = units[category];
    if (!Array.isArray(names)) return [];
    const clean = names.filter((name): name is string => typeof name === 'string' && name.trim() !== '');
    return clean.length > 0 ? [{ label: UNIT_LABELS[category], names: clean }] : [];
  });
}
