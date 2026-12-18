/**
 * 共用場地排法（#44）：賽事層級的排程設定。
 *
 * 存在 `tournaments.court_sharing`（`'sequential' | 'alternate'`）與
 * `tournaments.fill_idle_courts`（布林），M10 `20261012090000_court_sharing_policy.sql`。
 * 既有賽事在加欄位時補成 `sequential`／`true`（排法與升級前逐位元相同）；之後新建
 * 的賽事靠欄位 DEFAULT 拿到 `alternate`／`true`。發布後兩欄由 trigger 鎖住。
 *
 * 引擎看的是 `ScheduleOptions.courtSharing`（`engine/types.ts`）；這裡只負責資料
 * 列與表單值的解析，讓 repository 與 server action 共用同一份允許值。
 */

import type { CourtSharing, CourtSharingMode } from '@/lib/engine/types';

export const COURT_SHARING_MODES = ['alternate', 'sequential'] as const satisfies readonly CourtSharingMode[];

export const COURT_SHARING_LABELS: Record<CourtSharingMode, string> = {
  alternate: '輪流',
  sequential: '一組先打完',
};

/** 升級前建立的賽事的排法——也是讀不到設定時的保守值（與現行相同）。 */
export const LEGACY_COURT_SHARING: CourtSharing = { mode: 'sequential', fillIdleCourts: true };

export function isCourtSharingMode(value: unknown): value is CourtSharingMode {
  return typeof value === 'string' && (COURT_SHARING_MODES as readonly string[]).includes(value);
}

/**
 * 資料列 → 引擎設定。資料庫有 CHECK 與 NOT NULL，所以不合法的值只可能來自型別
 * 以外的地方；遇到時回 `null` 讓呼叫端報錯，而不是安靜地換成某一種排法。
 */
export function courtSharingFromRow(row: { court_sharing: unknown; fill_idle_courts: unknown }): CourtSharing | null {
  if (!isCourtSharingMode(row.court_sharing) || typeof row.fill_idle_courts !== 'boolean') return null;

  return { mode: row.court_sharing, fillIdleCourts: row.fill_idle_courts };
}

/**
 * 表單 → 引擎設定。嚴格：排法只收兩個允許值；「空場往前補」只收 `'true'`／`'false'`
 * （隱藏欄位送出的字串），其他一律 `null`。
 */
export function parseCourtSharingForm(mode: unknown, fillIdleCourts: unknown): CourtSharing | null {
  if (!isCourtSharingMode(mode)) return null;
  if (fillIdleCourts !== 'true' && fillIdleCourts !== 'false') return null;

  return { mode, fillIdleCourts: fillIdleCourts === 'true' };
}

/** 產生頁一行說明用：「輪流（空場往前補）」等。 */
export function describeCourtSharing(policy: CourtSharing): string {
  if (policy.mode === 'sequential') return COURT_SHARING_LABELS.sequential;

  return `${COURT_SHARING_LABELS.alternate}（${policy.fillIdleCourts ? '空場往前補' : '每輪盡量同時開打'}）`;
}

/**
 * 試排比較用的另一種排法。目前輪流時比「一組先打完」；目前一組先打完時一律比
 * 「輪流＋空場往前補」——存著的 `fillIdleCourts` 在一組先打完時看不到（設定頁顯
 * 示強制勾選），拿它來比會讓產生頁寫出設定頁沒有顯示的排法（#44 待決 7）。
 */
export function otherCourtSharing(policy: CourtSharing): CourtSharing {
  return policy.mode === 'alternate'
    ? { ...policy, mode: 'sequential' }
    : { mode: 'alternate', fillIdleCourts: true };
}

/**
 * 至少兩個組別列了同一面場地——引擎「共用場地的組別」的同一個定義（`scheduler.ts`
 * 的 `sharesCourts`）。沒有時兩個設定都不影響賽程，設定畫面照實說。
 */
export function divisionsShareCourts(divisions: readonly { courtNos: readonly number[] }[]): boolean {
  const seen = new Set<number>();

  for (const division of divisions) {
    const own = new Set(division.courtNos);

    for (const court of own) {
      if (seen.has(court)) return true;
    }
    for (const court of own) seen.add(court);
  }

  return false;
}
