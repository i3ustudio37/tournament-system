/**
 * 頒獎名額 (M17, docs/overall-dq-award-plan.md §2.2): the per-division X in
 * 「取 X 名頒獎，其餘名次僅供參考」. Pure: no `@supabase`, no `server-only`, so
 * the public contract can take the values as data. Database access lives in
 * `./award-settings`.
 */

import { describeDivisionAward, placesForTeamCount, type AwardRule } from '@/lib/rules/awards';

export const AWARD_PLACES_MIN = 1;
export const AWARD_PLACES_MAX = 512;

/** One `division_award_settings` row; no row means not set. */
export interface DivisionAwardSetting {
  divisionId: string;
  awardPlaces: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A `division_award_settings` row, or `null` when it is not one this build can read. */
export function readAwardSettingRow(raw: unknown): DivisionAwardSetting | null {
  if (!isRecord(raw)) return null;
  const { division_id, award_places } = raw;
  if (
    typeof division_id !== 'string'
    || typeof award_places !== 'number'
    || !Number.isInteger(award_places)
    || award_places < AWARD_PLACES_MIN
    || award_places > AWARD_PLACES_MAX
  ) {
    return null;
  }
  return { divisionId: division_id, awardPlaces: award_places };
}

/** division id → X; a division without a setting is absent. */
export function awardPlacesByDivision(
  settings: readonly DivisionAwardSetting[] | undefined,
): Map<string, number> {
  return new Map((settings ?? []).map((setting) => [setting.divisionId, setting.awardPlaces]));
}

export const AWARD_PLACES_INVALID_ERROR = `頒獎名額請填 ${AWARD_PLACES_MIN} 到 ${AWARD_PLACES_MAX} 的整數，或留空不設定。`;

export type AwardPlacesInput = { ok: true; value: number | null } | { ok: false; error: string };

/** The form field: empty clears (`null`), otherwise a whole number in range. */
export function parseAwardPlacesInput(raw: unknown): AwardPlacesInput {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: AWARD_PLACES_INVALID_ERROR };
  const text = raw.trim();
  if (text === '') return { ok: true, value: null };
  if (!/^\d{1,4}$/.test(text)) return { ok: false, error: AWARD_PLACES_INVALID_ERROR };
  const value = Number(text);
  if (value < AWARD_PLACES_MIN || value > AWARD_PLACES_MAX) {
    return { ok: false, error: AWARD_PLACES_INVALID_ERROR };
  }
  return { ok: true, value };
}

export type SetAwardPlacesCode = 'ok' | 'invalid' | 'not_found' | 'unknown';

/** The RPC's closed answer `{version: 1, ok, code}`; anything else is `unknown`. */
export function readSetAwardPlacesResponse(raw: unknown): SetAwardPlacesCode {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') return 'unknown';
  if (raw.ok) return raw.code === 'ok' ? 'ok' : 'unknown';
  return raw.code === 'invalid' || raw.code === 'not_found' ? raw.code : 'unknown';
}

export const AWARD_PLACES_ERRORS: Record<Exclude<SetAwardPlacesCode, 'ok'>, string> = {
  invalid: AWARD_PLACES_INVALID_ERROR,
  not_found: '找不到這個組別，或你沒有權限。',
  unknown: '儲存失敗，請稍後再試一次。',
};

/** Soft hint (plan §6 Q2): X above the division's team count is still saveable. */
export function awardPlacesExceedTeams(awardPlaces: number | null, teamCount: number): boolean {
  return awardPlaces !== null && awardPlaces > teamCount;
}

/**
 * What the competition rules say for this division, for reference only (never
 * copied into X): 「規程獎勵規則：本組 N 隊，取前 Y 名」, and whether the typed X
 * differs. `null` when the tournament has no award rule.
 */
export function awardRuleReference(
  rule: AwardRule | null,
  teamCount: number,
  awardPlaces: number | null,
): { text: string; differs: boolean } | null {
  if (rule === null || rule.length === 0) return null;
  return {
    text: `規程獎勵規則：${describeDivisionAward(rule, teamCount)}`,
    differs: awardPlaces !== null && awardPlaces !== placesForTeamCount(rule, teamCount),
  };
}
