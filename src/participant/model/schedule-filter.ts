/** 賽程篩選只挑快照資料，不計算名次。日期不屬於持久化偏好。 */
import { matchCourtLabel } from './court-label';
import type { PublicTournamentV1 } from '@contract/v1';
import { effectiveDivision, normalizeScheduleDivisionIds, type BoardView } from './filter';
import { dateKey, formatDay } from './format';
import { stageGroupLabel } from './group-label';
import { matchTitleText } from './match-title';
import { buildLookup, compareMatches, matchRow, type Lookup, type MatchRow } from './view';

export interface ScheduleFilter {
  stageId: string | null;
  groupNo: number | null;
  courtNo: number | null;
  followedOnly: boolean;
}
type ScheduleDivisions = string | null | readonly string[];
export interface SchedulePreference extends ScheduleFilter {
  divisionId: string | null;
  divisionIds?: readonly string[];
}
export const DEFAULT_SCHEDULE_FILTER: ScheduleFilter = { stageId: null, groupNo: null, courtNo: null, followedOnly: false };

export function decodeSchedulePreference(value: unknown, legacy: boolean): SchedulePreference | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const saved = value as Record<string, unknown>;
  if (!legacy && !Array.isArray(saved.divisionIds)) return null;
  const divisionId = typeof saved.divisionId === 'string' ? saved.divisionId : null;
  return {
    divisionId,
    divisionIds: legacy
      ? divisionId === null ? [] : [divisionId]
      : (saved.divisionIds as unknown[]).filter((id): id is string => typeof id === 'string'),
    stageId: typeof saved.stageId === 'string' ? saved.stageId : null,
    groupNo: typeof saved.groupNo === 'number' ? saved.groupNo : null,
    courtNo: typeof saved.courtNo === 'number' ? saved.courtNo : null,
    followedOnly: saved.followedOnly === true,
  };
}

export function schedulePreferenceDivisions(pref: SchedulePreference): ScheduleDivisions {
  return pref.divisionIds ?? pref.divisionId;
}

function selectedDivisions(snapshot: PublicTournamentV1, selection: ScheduleDivisions): readonly string[] {
  if (selection === null || typeof selection === 'string') {
    const id = effectiveDivision(snapshot, selection);
    return id === null ? [] : [id];
  }
  return normalizeScheduleDivisionIds(snapshot, selection);
}

export function isFollowedMatch(row: Pick<MatchRow, 'a' | 'b'>, followed: ReadonlySet<string>): boolean {
  return (row.a.teamId !== null && followed.has(row.a.teamId)) || (row.b.teamId !== null && followed.has(row.b.teamId));
}

export function scheduleStages(snapshot: PublicTournamentV1, selection: ScheduleDivisions) {
  const ids = selectedDivisions(snapshot, selection);
  const id = snapshot.schedule.divisions.length === 1 ? snapshot.schedule.divisions[0].id : ids.length === 1 ? ids[0] : undefined;
  return id === undefined ? [] : snapshot.stages.filter((s) => s.divisionId === id).sort((a, b) => a.stageOrder - b.stageOrder);
}
/** 唯一階段只在計算時帶入，不寫回使用者偏好。 */
export function effectiveScheduleStage(snapshot: PublicTournamentV1, selection: ScheduleDivisions, stageId: string | null): string | null {
  const stages = scheduleStages(snapshot, selection);
  return stages.length === 1 ? stages[0].id : stages.some((s) => s.id === stageId) ? stageId : null;
}
/** label 是含「組」的完整顯示文字。 */
export function scheduleGroups(snapshot: PublicTournamentV1, stageId: string | null) {
  if (stageId === null) return [];
  const groups = [...new Set(snapshot.matches.filter((match) => match.stageId === stageId).flatMap((match) => match.groupNo === null ? [] : [match.groupNo]))];
  return groups.sort((a, b) => a - b).flatMap((value) => {
    const label = stageGroupLabel(snapshot, stageId, value);
    return label === null ? [] : [{ value, label }];
  });
}
function scopedMatches(snapshot: PublicTournamentV1, selection: ScheduleDivisions, stageId: string | null) {
  const ids = selectedDivisions(snapshot, selection);
  const scoped = ids.length === 0 && snapshot.schedule.divisions.length === 1 ? [snapshot.schedule.divisions[0].id] : ids;
  const stages = new Set(snapshot.stages.filter((s) => scoped.length === 0 || scoped.includes(s.divisionId)).map((s) => s.id));
  return snapshot.matches.filter((m) => stages.has(m.stageId) && (stageId === null || m.stageId === stageId));
}
export function scheduleCourts(snapshot: PublicTournamentV1, selection: ScheduleDivisions, stageId: string | null) {
  return [...new Set(scopedMatches(snapshot, selection, effectiveScheduleStage(snapshot, selection, stageId)).filter((m) => !m.bye).map((m) => m.courtNo))]
    .filter((c): c is number => c !== null).sort((a, b) => a - b);
}
export function normalizeSchedulePreference(snapshot: PublicTournamentV1, value: SchedulePreference): SchedulePreference {
  const selection = schedulePreferenceDivisions(value);
  const ids = selectedDivisions(snapshot, selection);
  const divisionId = ids.length === 1 ? ids[0] : null;
  const stages = scheduleStages(snapshot, selection);
  const stageId = stages.length > 1 && stages.some((s) => s.id === value.stageId) ? value.stageId : null;
  const groups = scheduleGroups(snapshot, effectiveScheduleStage(snapshot, selection, stageId));
  const groupNo = groups.length > 1 && groups.some((g) => g.value === value.groupNo) ? value.groupNo : null;
  const courts = scheduleCourts(snapshot, selection, stageId);
  return { divisionId, ...(value.divisionIds === undefined ? {} : { divisionIds: ids }), stageId, groupNo, courtNo: (value.courtNo !== null && courts.includes(value.courtNo)) ? value.courtNo : null, followedOnly: value.followedOnly };
}

export function changeScheduleDivisions(snapshot: PublicTournamentV1, pref: SchedulePreference, divisionIds: readonly string[]): SchedulePreference {
  const oldStage = effectiveScheduleStage(snapshot, schedulePreferenceDivisions(pref), pref.stageId);
  const newStage = effectiveScheduleStage(snapshot, divisionIds, pref.stageId);
  return normalizeSchedulePreference(snapshot, { ...pref, divisionIds, groupNo: oldStage === newStage ? pref.groupNo : null });
}

/** 共用組別的明確寫入，或賽程組別本身的操作。 */
export function scheduleDivisionPatch(snapshot: PublicTournamentV1, view: BoardView, ids: readonly string[]): Partial<BoardView> {
  const currentIds = view.scheduleDivisionIds ?? [];
  const { divisionIds, stageId, groupNo, courtNo, followedOnly } = changeScheduleDivisions(snapshot, {
    ...DEFAULT_SCHEDULE_FILTER, ...view.scheduleFilter, divisionId: null, divisionIds: currentIds,
  }, ids);
  const now = new Date();
  const currentDay = view.day !== undefined && scheduleDays(snapshot, currentIds, view.scheduleFilter?.stageId ?? null).includes(view.day)
    ? view.day : defaultScheduleDay(snapshot, currentIds, view.scheduleFilter?.stageId ?? null, now);
  const day = scheduleDays(snapshot, ids, stageId).includes(currentDay) ? currentDay : undefined;
  const scheduleFilter = view.scheduleFilter && { stageId, groupNo, courtNo, followedOnly };
  return { scheduleDivisionIds: divisionIds, scheduleFilter, day };
}

export function sharedScheduleDivisionPatch(snapshot: PublicTournamentV1, view: BoardView, divisionId: string): Partial<BoardView> {
  const selection = normalizeScheduleDivisionIds(snapshot, view.scheduleDivisionIds ?? []);
  return selection.length > 1 ? {} : scheduleDivisionPatch(snapshot, view, [divisionId]);
}

export function scheduleDays(snapshot: PublicTournamentV1, selection: ScheduleDivisions, stageId: string | null) {
  return [...new Set(scopedMatches(snapshot, selection, effectiveScheduleStage(snapshot, selection, stageId)).filter((m) => !m.bye).map((m) => dateKey(m.scheduledAt, snapshot.timeZone)))]
    .sort((a, b) => a === null ? 1 : b === null ? -1 : a.localeCompare(b));
}
export function defaultScheduleDay(snapshot: PublicTournamentV1, selection: ScheduleDivisions, stageId: string | null, now = new Date()): string | null {
  const days = scheduleDays(snapshot, selection, stageId);
  const today = dateKey(now.toISOString(), snapshot.timeZone);
  return days.includes(today) ? today : days[0] ?? null;
}
export function stageFirstDay(snapshot: PublicTournamentV1, stageId: string): string | null {
  const first = snapshot.matches.filter((m) => m.stageId === stageId && !m.bye && m.scheduledAt !== null).sort(compareMatches)[0];
  return dateKey(first?.scheduledAt ?? null, snapshot.timeZone);
}

function scheduleCourtLabel(snapshot: PublicTournamentV1, courtNo: number | null): string | null {
  const name = snapshot.schedule.courts.find((court) => court.courtNo === courtNo)?.name;
  return matchCourtLabel(courtNo, name, null);
}

export function scheduleSummary(snapshot: PublicTournamentV1, pref: SchedulePreference, day: string | null): string {
  const selection = schedulePreferenceDivisions(pref);
  const ids = selectedDivisions(snapshot, selection);
  const stages = scheduleStages(snapshot, selection);
  const groups = scheduleGroups(snapshot, effectiveScheduleStage(snapshot, selection, pref.stageId));
  const group = groups.find((g) => g.value === pref.groupNo);
  return [
    stages.length > 1 ? stages.find((s) => s.id === pref.stageId)?.name ?? '全部階段' : null,
    groups.length > 1 ? (group ? group.label : '全部小組') : null,
    day === null ? '日期待定' : formatDay(day),
    ids.length > 1 ? `已選 ${ids.length} 組別` : null,
    scheduleCourtLabel(snapshot, pref.courtNo),
    pref.followedOnly ? '只看追蹤' : null,
  ].filter(Boolean).join(' · ');
}
export type ScheduleLine = MatchRow & { lineContext: string };

function matchesTeamQuery(row: ScheduleLine, teams: Lookup['teams'], query: string): boolean {
  const hit = (text: string | null | undefined) => (text ?? '').toLocaleLowerCase('zh-Hant').includes(query);
  return [row.a, row.b].some((side) => side.teamId !== null && (hit(side.name) || hit(teams.get(side.teamId)?.org)));
}

export function filteredSchedule(snapshot: PublicTournamentV1, pref: SchedulePreference, day: string | null, followed: ReadonlySet<string>, teamQuery = '') {
  const lookup = buildLookup(snapshot);
  const rows: ScheduleLine[] = [];
  const byes: ScheduleLine[] = [];
  const selection = schedulePreferenceDivisions(pref);
  const ids = selectedDivisions(snapshot, selection);
  const stageId = effectiveScheduleStage(snapshot, selection, pref.stageId);
  const groupNo = stageId === null ? null : pref.groupNo;
  for (const m of scopedMatches(snapshot, selection, stageId).sort(compareMatches)) {
    if (groupNo !== null && m.groupNo !== groupNo) continue;
    if (pref.courtNo !== null && m.courtNo !== pref.courtNo) continue;
    const row = matchRow(lookup, m, snapshot.timeZone);
    if (pref.followedOnly && !isFollowedMatch(row, followed)) continue;
    const stage = lookup.stages.get(m.stageId);
    const context = [
      ids.length !== 1 && lookup.multiDivision && stage ? lookup.divisions.get(stage.divisionId) : null,
      groupNo === null ? row.title.title : matchTitleText(stage?.name, null, row.title.round),
    ].filter(Boolean).join(' · ');
    const line = { ...row, lineContext: context };
    if (m.bye) byes.push(line);
    else if (dateKey(m.scheduledAt, snapshot.timeZone) === day) rows.push(line);
  }
  const query = teamQuery.trim().toLocaleLowerCase('zh-Hant');
  if (query === '') return { rows, byes };
  const matchesQuery = (row: ScheduleLine) => matchesTeamQuery(row, lookup.teams, query);
  return { rows: rows.filter(matchesQuery), byes: byes.filter(matchesQuery) };
}

/** 手機控制膠囊：日期簡寫與目前選取的條件。 */
export function scheduleFilterLabel(snapshot: PublicTournamentV1, pref: SchedulePreference, day: string | null): string {
  const selection = schedulePreferenceDivisions(pref);
  const count = selectedDivisions(snapshot, selection).length;
  const stages = scheduleStages(snapshot, selection);
  const stage = stages.length > 1 ? stages.find((s) => s.id === pref.stageId) : undefined;
  const group = scheduleGroups(snapshot, effectiveScheduleStage(snapshot, selection, pref.stageId)).find((g) => g.value === pref.groupNo);
  const conditions = [count > 1 ? `已選 ${count} 組別` : null, stage?.name, group?.label, scheduleCourtLabel(snapshot, pref.courtNo)].filter(Boolean);
  const date = day === null ? '日期待定' : day.split('-').slice(1).map(Number).join('/');
  return [count <= 1 && scheduleDays(snapshot, selection, pref.stageId).length === 1 ? null : date, conditions.join('・') || '全部'].filter(Boolean).join('・');
}
