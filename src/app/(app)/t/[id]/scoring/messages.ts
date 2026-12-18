export const UNKNOWN_SCORE_ERROR = '無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。';
export const UNKNOWN_START_ERROR = '無法確認是否已開始。請先重新整理確認，確認前不要再按一次。';
export const MOVED_ERROR = '這場比賽的資料已更新，請重新整理頁面後再試。';
export const MATCH_MISSING_ERROR = '找不到這場比賽，請重新整理頁面。';
export const NO_SCORE_CHANGE_ERROR = '比分沒有變更。請重新整理頁面確認目前狀態。';
export const SCORE_GRAPH_ERROR = '目前的淘汰賽結構無法安全更正比分。請重新整理並檢查賽程。';
export const NOT_STARTABLE_ERROR = '無法開始這場比賽。請重新整理確認狀態。';
export const NOT_FORFEITABLE_ERROR = '無法將這場比賽設為棄權，因為比賽已結束或隊伍尚未確定。請重新整理確認狀態。';
export const START_CONFIG_ERROR = '這個階段的計分設定不允許從 0 : 0 開始。請重新整理並檢查賽制。';
export const START_GRAPH_ERROR = '目前的淘汰賽結構無法安全開始這場比賽。請重新整理並檢查賽程。';
/** Shared by the score action, the U2 guard and the rollback path (unchanged wording). */
export const ADVANCEMENT_INCOMPLETE_ERROR = '這次沒有存檔：這個階段已送出晉級名單，更正後的來源成績尚未完整，請先核對來源階段與晉級名單。';
/** M33: shared by the board and the legacy schedule/scoring pages (S4 plan §3.4). */
export const COURT_DISABLED_ERROR = '這個場地已停用，請改用別的場地。';

/**
 * Errors after which the card stays blocked until the operator reloads. Listed
 * explicitly so rewording a message cannot silently drop the reload prompt.
 */
const REFRESH_REQUIRED_ERRORS: ReadonlySet<string> = new Set([
  UNKNOWN_SCORE_ERROR, UNKNOWN_START_ERROR, MOVED_ERROR, MATCH_MISSING_ERROR,
  NO_SCORE_CHANGE_ERROR, SCORE_GRAPH_ERROR, NOT_STARTABLE_ERROR, NOT_FORFEITABLE_ERROR,
  START_CONFIG_ERROR, START_GRAPH_ERROR,
]);

export function requiresRefresh(error: string | null): boolean {
  return error !== null && REFRESH_REQUIRED_ERRORS.has(error);
}
