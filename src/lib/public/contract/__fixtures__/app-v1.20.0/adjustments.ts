/* eslint-disable */
// @ts-nocheck
// Source: 06b0430669b928002054eee06098f6059cfca6f2 apps/participant/src/model/adjustments.ts
/**
 * #168 主辦方調整標記：規則與文字同網站 `src/lib/public/advancement-adjustments.ts`
 * （App 不能匯入網站模組，所以在這裡照寫一份）。只顯示「被移除」與方式，不顯示原因。
 * 較舊的伺服器沒有 `advancementAdjustments`：一律當空陣列；不認得的 `kind` 不顯示標記。
 */
import type { PublicAdvancementAdjustmentV1 } from '@contract/v1';

const KIND_LABELS: Record<string, string> = {
  disqualified: '取消資格',
  withdrawn: '棄賽',
};

type Adjustments = readonly PublicAdvancementAdjustmentV1[] | undefined | null;

/** 「主辦方調整・取消資格」／「主辦方調整・棄賽」；不認得的 kind 回傳 `null`。 */
export function adjustmentTagText(kind: string): string | null {
  const label = Object.prototype.hasOwnProperty.call(KIND_LABELS, kind) ? KIND_LABELS[kind] : undefined;
  return label === undefined ? null : `主辦方調整・${label}`;
}

function entries(list: Adjustments): readonly PublicAdvancementAdjustmentV1[] {
  return Array.isArray(list) ? list : [];
}

/** 某隊在某個來源階段的標記文字（積分表、階段名次用）。 */
export function adjustmentOf(list: Adjustments, stageId: string, teamId: string | null): string | null {
  if (teamId === null) return null;
  const found = entries(list).find((e) => e.stageId === stageId && e.teamId === teamId);
  return found ? adjustmentTagText(found.kind) : null;
}

/** 某隊在任何階段的標記文字（總名次跨階段）。 */
export function anyAdjustmentOf(list: Adjustments, teamId: string | null): string | null {
  if (teamId === null) return null;
  const found = entries(list).find((e) => e.teamId === teamId);
  return found ? adjustmentTagText(found.kind) : null;
}

/** 名次列的後綴：「（主辦方調整・棄賽）」。 */
export function adjustmentSuffix(adjustment: string | null): string {
  return adjustment === null ? '' : `（${adjustment}）`;
}
