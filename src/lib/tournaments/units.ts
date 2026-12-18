/**
 * 賽事單位（#13）：指導、主辦、承辦、協辦、贊助。
 *
 * 存在 `tournaments.units`（jsonb，M4 `20261007090000_roster_and_units.sql`），
 * 由 `private.tournament_units_valid_v1` 檢查。`isValidTournamentUnits` 與它逐條
 * 相同，並以同一份案例表 `tournament-units.cases.json` 同時驗證 vitest 與 pgTAP。
 *
 * 標準形式：沒填的類別不寫鍵、不存空陣列；每個字串已去頭尾空白（公開文字規
 * 則，`@/lib/text/public-text`）。
 *
 * 資料庫另有 64 KiB 的大小上限；合法輸入最大約 20 KB，TS 不重算這個上限，只檢
 * 查個數與字數。
 */

import {
  MAX_UNIT_NAME_LENGTH,
  isValidPublicText,
  normalizePublicText,
} from '@/lib/text/public-text';

/** 顯示與輸入的順序（計畫 §10 第 4 題的預設：指導、主辦、承辦、協辦、贊助）。 */
export const UNIT_CATEGORIES = ['supervisor', 'host', 'executor', 'coHost', 'sponsor'] as const;

export type UnitCategory = (typeof UNIT_CATEGORIES)[number];

export const UNIT_CATEGORY_LABELS: Record<UnitCategory, string> = {
  supervisor: '指導單位',
  host: '主辦單位',
  executor: '承辦單位',
  coHost: '協辦單位',
  sponsor: '贊助單位',
};

export const MAX_UNITS_PER_CATEGORY = 10;

export type TournamentUnits = Partial<Record<UnitCategory, string[]>>;

export function isUnitCategory(key: string): key is UnitCategory {
  return (UNIT_CATEGORIES as readonly string[]).includes(key);
}

/**
 * 一個要存進資料庫的值是否合法，與 `private.tournament_units_valid_v1` 相同：
 * 物件；鍵只能是五類之一；每類是 1～10 個字串的陣列；每個字串通過公開文字規則
 * （1～100 碼點）。同類重複不算不合法（由 `normalizeTournamentUnits` 去除）。
 */
export function isValidTournamentUnits(value: unknown): value is TournamentUnits {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;

  for (const [key, list] of Object.entries(value)) {
    if (!isUnitCategory(key) || !Array.isArray(list)) return false;
    if (list.length < 1 || list.length > MAX_UNITS_PER_CATEGORY) return false;
    for (const item of list) {
      if (typeof item !== 'string' || !isValidPublicText(item, MAX_UNIT_NAME_LENGTH)) return false;
    }
  }

  return true;
}

/**
 * 從資料庫讀回的值。不合法（理論上不會發生，CHECK 擋著）就當作沒有單位，
 * 而不是把一個形狀不明的值交給畫面。回傳的是依 `UNIT_CATEGORIES` 排好的新物件。
 */
export function readTournamentUnits(value: unknown): TournamentUnits {
  if (!isValidTournamentUnits(value)) return {};
  const units: TournamentUnits = {};
  for (const category of UNIT_CATEGORIES) {
    const list = value[category];
    if (list !== undefined) units[category] = [...list];
  }
  return units;
}

/** 一類要顯示的單位：類別、標籤與名稱，給 QR 海報頁尾與公開頁共用。 */
export interface TournamentUnitLine {
  category: UnitCategory;
  label: string;
  names: readonly string[];
}

/**
 * 依顯示順序（`UNIT_CATEGORIES`）列出有填的類別；留空的類別不列。全部留空時
 * 回傳空陣列，呼叫端據此整段不顯示。
 */
export function listTournamentUnits(units: TournamentUnits): TournamentUnitLine[] {
  return UNIT_CATEGORIES.flatMap((category) => {
    const names = units[category] ?? [];
    return names.length > 0 ? [{ category, label: UNIT_CATEGORY_LABELS[category], names }] : [];
  });
}

export type TournamentUnitsResult =
  | { ok: true; value: TournamentUnits }
  | { ok: false; category: UnitCategory; error: string };

/**
 * 把表單送來的各類清單整理成標準形式：去頭尾空白、略過空白列與同類重複、
 * 空的類別不寫鍵；任一個太長、含禁用字元，或去重後超過 10 個，就拒絕。
 *
 * 只接受五類的鍵；其他鍵在這裡根本讀不到（呼叫端依 `UNIT_CATEGORIES` 取值）。
 */
export function normalizeTournamentUnits(
  input: Partial<Record<UnitCategory, readonly unknown[]>>,
): TournamentUnitsResult {
  const units: TournamentUnits = {};

  for (const category of UNIT_CATEGORIES) {
    const label = UNIT_CATEGORY_LABELS[category];
    const seen = new Set<string>();
    const list: string[] = [];

    for (const raw of input[category] ?? []) {
      const result = normalizePublicText(raw, MAX_UNIT_NAME_LENGTH);
      if (!result.ok) {
        return {
          ok: false,
          category,
          error:
            result.reason === 'tooLong'
              ? `${label}的名稱不可超過 ${MAX_UNIT_NAME_LENGTH} 個字。`
              : `${label}的名稱不可包含控制字元或文字方向控制字元。`,
        };
      }
      if (result.value === null || seen.has(result.value)) continue;
      seen.add(result.value);
      list.push(result.value);
    }

    if (list.length > MAX_UNITS_PER_CATEGORY) {
      return { ok: false, category, error: `${label}最多 ${MAX_UNITS_PER_CATEGORY} 個。` };
    }
    if (list.length > 0) units[category] = list;
  }

  return { ok: true, value: units };
}
