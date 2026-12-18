/** Whether a publish form may submit after confirmation and checklist review. */
export function isPublishSubmitDisabled(
  confirmed: boolean,
  checklistReady: boolean,
  pending = false,
): boolean {
  return !confirmed || !checklistReady || pending;
}

/** The cancellation name must match exactly; whitespace is intentionally significant. */
export function isCancelSubmitDisabled(
  tournamentName: string,
  confirmation: string,
  pending = false,
): boolean {
  return pending || confirmation !== tournamentName;
}

/**
 * The publish page's 「公開資料提醒」 (#4): staff and member names are personal
 * data, so the director is asked to have consent before they go public.
 */
export const PUBLIC_DATA_REMINDER =
  '隊伍名稱、單位，以及領隊、管理、教練、隊員姓名都會公開，任何人不用登入都看得到。請確認已取得隊職員同意，發布前先看一次預覽。';
