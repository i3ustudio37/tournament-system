/**
 * 組別「規程資訊（選填）」的草稿與提醒（#14 計畫 §2.2、§4.4）。
 *
 * 純函式，組別編輯視窗與隊伍頁共用。草稿一律是輸入框裡的字串；送出前用
 * `validateDivisionRulesDetails` 驗證，伺服器再驗一次。
 */

import {
  validateDivisionRulesDetails,
  type DivisionPlayFormat,
  type DivisionRulesDetails,
  type DivisionRulesDetailsResult,
} from './validate';

export interface DivisionDetailsDraft {
  teamCap: string;
  /** `''` = 未設定。 */
  playFormat: '' | DivisionPlayFormat;
  playFormatCustom: string;
  targetDistanceMin: string;
  targetDistanceMax: string;
}

export const PLAY_FORMAT_OPTIONS: readonly { value: '' | DivisionPlayFormat; label: string }[] = [
  { value: '', label: '未設定' },
  { value: 'doubles', label: '2 對 2' },
  { value: 'triples', label: '3 對 3' },
  { value: 'custom', label: '自訂' },
];

const text = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

/** The stored details as typed text; a new division (or none stored) starts blank. */
export function initialDetailsDraft(details: DivisionRulesDetails | undefined): DivisionDetailsDraft {
  return {
    teamCap: text(details?.teamCap),
    playFormat: details?.playFormat ?? '',
    playFormatCustom: details?.playFormat === 'custom' ? (details.playFormatCustom ?? '') : '',
    targetDistanceMin: text(details?.targetDistanceMin),
    targetDistanceMax: text(details?.targetDistanceMax),
  };
}

/**
 * The fields to submit. The custom text is dropped unless 「自訂」 is chosen, so
 * switching away from 自訂 after typing does not fail validation.
 */
export function detailsDraftFields(draft: DivisionDetailsDraft): Record<keyof DivisionRulesDetails, string> {
  return {
    teamCap: draft.teamCap,
    playFormat: draft.playFormat,
    playFormatCustom: draft.playFormat === 'custom' ? draft.playFormatCustom : '',
    targetDistanceMin: draft.targetDistanceMin,
    targetDistanceMax: draft.targetDistanceMax,
  };
}

export function validateDetailsDraft(draft: DivisionDetailsDraft): DivisionRulesDetailsResult {
  return validateDivisionRulesDetails(detailsDraftFields(draft));
}

/**
 * Whether saving would write different details. Compared after validation, so
 * `16` and ` 16 ` are the same; an invalid draft counts as changed (the save
 * then shows its error instead of silently skipping it).
 */
export function detailsDraftChanged(before: DivisionDetailsDraft, after: DivisionDetailsDraft): boolean {
  const a = validateDetailsDraft(before);
  const b = validateDetailsDraft(after);

  if (!a.ok || !b.ok) return true;

  return JSON.stringify(a.value) !== JSON.stringify(b.value);
}

/** 「公開組已有 18 隊，超過上限 16 隊。」; `null` when there is no cap or the count is within it. */
export function teamCapWarning(divisionName: string, teamCount: number, teamCap: number | null | undefined): string | null {
  if (teamCap === null || teamCap === undefined) return null;
  if (teamCount <= teamCap) return null;

  return `${divisionName}已有 ${teamCount} 隊，超過上限 ${teamCap} 隊。`;
}
