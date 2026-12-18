import { taipeiDay } from './model';

export const operationFilters = ['全部', '叫場', '開始', '記分', '更正', '作廢', '棄權', '換場地', '晉級', '抽籤', '公告', '退賽', '其他'] as const;
export type OperationFilter = typeof operationFilters[number];
export const operationActions = {
  call: ['叫場', '叫場'], cancel_call: ['取消叫場', '叫場'], move_court: ['換場地', '換場地'],
  start: ['開始', '開始'], undo_start: ['復原', '開始'], score: ['記分', '記分'], undo_score: ['復原', '記分'], forfeit: ['棄權', '棄權'],
  correct: ['更正', '更正'], void: ['回溯作廢', '作廢'], court_disable: ['場地停用', '其他'], court_enable: ['場地恢復', '其他'],
  announce: ['公告', '公告'], announce_delete: ['刪除公告', '公告'], swiss_draw: ['抽籤', '抽籤'], swiss_withdraw: ['撤回瑞士制輪次', '抽籤'],
  advance: ['送出晉級', '晉級'], withdraw_advance: ['撤回晉級', '晉級'], redraw: ['重抽', '抽籤'],
  override: ['調整晉級名單', '晉級'], override_revert: ['撤銷調整', '晉級'], withdraw: ['退賽', '退賽'], reinstate: ['取消退賽', '退賽'],
} as const;
export interface OperationLogRow {
  id: number; created_at: string; action: string; division_id: string | null;
  stage_id?: string | null; match_id?: string | null;
  match_no: number | null; court_no: number | null; detail: Record<string, string | number | boolean | null>;
}
export interface OperationLogData { available: boolean; rows: OperationLogRow[]; truncated: boolean }
function actionInfo(action: string): readonly [string, OperationFilter] {
  return Object.hasOwn(operationActions, action) ? operationActions[action as keyof typeof operationActions] : [action, '其他'];
}
export function groupOperationsByDate(rows: readonly OperationLogRow[]) {
  const groups: { day: string; label: string; rows: OperationLogRow[] }[] = [];
  for (const row of rows) {
    const day = taipeiDay(row.created_at);
    let group = groups[groups.length - 1];
    if (!group || group.day !== day) {
      group = { day, label: `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`, rows: [] };
      groups.push(group);
    }
    group.rows.push(row);
  }
  return groups;
}
export function toggleOperationFilter(selected: readonly OperationFilter[], filter: OperationFilter): OperationFilter[] {
  if (filter === '全部') return [];
  return selected.includes(filter) ? selected.filter((item) => item !== filter) : [...selected, filter];
}
export function filterOperations(rows: readonly OperationLogRow[], selected: readonly OperationFilter[], division = '') {
  return rows.filter((row) => (!division || row.division_id === null || row.division_id === division) && (!selected.length || selected.includes(actionInfo(row.action)[1])));
}
export function operationText(row: OperationLogRow) {
  const d = row.detail;
  const score = `${d.score_a}：${d.score_b}`;
  let object = row.match_no === null ? '—' : `#${row.match_no}`;
  let detail = '';
  switch (row.action) {
    case 'call': case 'cancel_call': case 'start': case 'undo_start': detail = row.court_no === null ? '' : `場地 ${row.court_no}`; break;
    case 'move_court': detail = `${d.from_court == null ? '—' : `場地 ${d.from_court}`} → ${d.to_court == null ? '—' : `場地 ${d.to_court}`}`; break;
    case 'score': detail = `${d.team_a_name} ${score} ${d.team_b_name}`; break;
    case 'forfeit': detail = d.side === 'a' ? `${d.team_a_name}棄權，${d.team_b_name} ${d.score_b}：${d.score_a}` : `${d.team_b_name}棄權，${d.team_a_name} ${score}`; break;
    case 'correct': detail = `${d.old_score_a}：${d.old_score_b} → ${score}`; break;
    case 'undo_score': case 'void': detail = d.score_a == null || d.score_b == null ? '' : `原 ${d.score_a}：${d.score_b}`; break;
    case 'court_disable': case 'court_enable': object = row.court_no === null ? '—' : `場地 ${row.court_no}`; break;
    case 'announce': case 'announce_delete': detail = String(d.body ?? ''); break;
    case 'advance': case 'withdraw_advance': case 'redraw': case 'swiss_draw': case 'swiss_withdraw':
      object = [d.division_name, d.stage_name].filter(Boolean).join(' ');
      detail = row.action === 'advance' ? `${d.team_count} 隊` : row.action === 'redraw' ? String(d.reason ?? '') : row.action === 'swiss_draw' || row.action === 'swiss_withdraw' ? `第 ${d.round_no} 輪 ${d.match_count} 場` : ''; break;
    case 'override': case 'override_revert': case 'withdraw': case 'reinstate':
      object = String(d.team_name ?? '—');
      detail = row.action === 'override' ? (d.kind === 'disqualified' ? '取消資格' : '棄賽') : row.action === 'withdraw' ? `${d.count} 場記成對手勝` : ''; break;
  }
  return { time: new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(row.created_at)), action: actionInfo(row.action)[0], object, detail };
}
