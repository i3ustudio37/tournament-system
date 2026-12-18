/**
 * 賽事頁的篩選（App 1.1.0 S2）：組別與比賽日，對齊網頁 `BoardTabs`。
 *
 * 組別篩選把快照切成「只剩這個組別」的一份，再交給原本的 `build*` 函式；組別名稱
 * 等標籤仍用整份快照的 `Lookup`，所以篩選後的場次照樣標得出組別。只是挑出伺服器
 * 給的資料，不重算任何名次。
 */
import type { PublicTournamentV1 } from '@contract/v1';
import type { ScheduleFilter } from './schedule-filter';

/** 每場賽事各自記住的檢視狀態，只放記憶體（不寫進 `FollowStoreV1`）。 */
export type BoardTab = 'now' | 'schedule' | 'bracket' | 'standings' | 'info';
export type InfoSection = 'format' | 'roster' | 'other' | 'rules' | 'event';

/** 相容舊的記憶體檢視值；未知內容回到賽制。 */
export function effectiveInfoSection(value: unknown): 'format' | 'roster' | 'other' {
  if (value === 'roster') return 'roster';
  if (value === 'other' || value === 'rules' || value === 'event') return 'other';
  return 'format';
}

export interface BoardView {
  tab: BoardTab;
  /** `null` = 全部組別。 */
  divisionId: string | null;
  /** 賽程專用。空陣列表示全部組別。 */
  scheduleDivisionIds?: readonly string[];
  /** 賽程的比賽日（`YYYY-MM-DD`）；`undefined` = 還沒選（顯示今天或第一天）；`null` = 日期待定。 */
  day?: string | null;
  info: InfoSection;
  scheduleFilter?: ScheduleFilter;
  bracketStage?: string;
  rankTarget?: { divisionId: string; stageId: string; groupId: string };
}

export const BOARD_TABS: readonly { value: BoardTab; label: string }[] = [
  { value: 'now', label: '現在' },
  { value: 'schedule', label: '賽程' },
  { value: 'bracket', label: '賽程圖' },
  { value: 'standings', label: '排名' },
  { value: 'info', label: '資訊' },
];

export const DEFAULT_VIEW: BoardView = { tab: 'now', divisionId: null, info: 'format' };

/** 組別篩選套用在這些分頁（「現在」看全部，同網頁）。 */
export function tabUsesDivision(tab: BoardTab): boolean {
  return tab !== 'now';
}

/**
 * 各分頁的組別選項列：賽程多一個「全部組別」；賽程圖、資訊（賽制、隊職員名單）只能選某個組別；
 * 排名僅顯示組別並與輪播同步；現在與其他資訊沒有選項列。
 */
export type DivisionChipMode = 'withAll' | 'divisions' | 'none';

export function divisionChipMode(tab: BoardTab, info: InfoSection): DivisionChipMode {
  if (tab === 'schedule') return 'withAll';
  if (tab === 'bracket' || tab === 'standings') return 'divisions';
  if (tab === 'info') return effectiveInfoSection(info) === 'other' ? 'none' : 'divisions';
  return 'none';
}

export interface DivisionOption {
  id: string;
  name: string;
}

/** 依 `divisionOrder`；只有一個組別（或沒有）時回空陣列，畫面不顯示篩選。 */
export function divisionOptions(snapshot: PublicTournamentV1): DivisionOption[] {
  const divisions = [...snapshot.schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  return divisions.length > 1 ? divisions.map((d) => ({ id: d.id, name: d.name })) : [];
}

/** 選的組別已不在快照裡（例如主辦方刪掉）→ 當作全部組別。 */
export function effectiveDivision(snapshot: PublicTournamentV1, divisionId: string | null): string | null {
  if (divisionId === null) return null;
  return divisionOptions(snapshot).some((d) => d.id === divisionId) ? divisionId : null;
}

export function normalizeScheduleDivisionIds(snapshot: PublicTournamentV1, divisionIds: readonly string[]): readonly string[] {
  const options = divisionOptions(snapshot);
  const selected = new Set(divisionIds);
  const ids = options.filter(({ id }) => selected.has(id)).map(({ id }) => id);
  return ids.length === options.length ? [] : ids;
}

export function toggleScheduleDivision(snapshot: PublicTournamentV1, selected: readonly string[], id: string | null): readonly string[] {
  if (id === null) return [];
  const ids = normalizeScheduleDivisionIds(snapshot, selected);
  return normalizeScheduleDivisionIds(snapshot, ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);
}

/**
 * 這個分頁實際套用的組別：沒有「全部」的分頁在沒選（或選的組別已不在快照裡）時用第一個組別；
 * 沒有選項列的分頁不篩（`null`）。
 */
export function tabDivision(snapshot: PublicTournamentV1, view: Pick<BoardView, 'tab' | 'divisionId' | 'info'>): string | null {
  if (view.tab === 'standings') return null;
  const mode = divisionChipMode(view.tab, view.info);
  if (mode === 'none') return null;
  const id = effectiveDivision(snapshot, view.divisionId);
  return id === null && mode === 'divisions' ? divisionOptions(snapshot)[0]?.id ?? null : id;
}

/** 只留下這個組別的隊伍、階段、場次與結果；`null` 原樣回傳。 */
export function filterByDivision(snapshot: PublicTournamentV1, divisionId: string | null): PublicTournamentV1 {
  const id = effectiveDivision(snapshot, divisionId);
  if (id === null) return snapshot;
  const stageIds = new Set(snapshot.stages.filter((s) => s.divisionId === id).map((s) => s.id));
  const inStage = (stageId: string | null) => stageId !== null && stageIds.has(stageId);
  const { results } = snapshot;
  return {
    ...snapshot,
    teams: snapshot.teams.filter((t) => t.divisionId === id),
    stages: snapshot.stages.filter((s) => stageIds.has(s.id)),
    matches: snapshot.matches.filter((m) => stageIds.has(m.stageId)),
    results: {
      ...results,
      standings: results.standings.filter((t) => inStage(t.stageId)),
      finalPlacements: results.finalPlacements.filter((p) => inStage(p.stageId)),
      champions: results.champions.filter((c) => c.divisionId === id),
      overallPlacements: (results.overallPlacements ?? []).filter((o) => o.divisionId === id),
    },
    summary: snapshot.summary.filter((s) => s.divisionId === id),
  };
}
