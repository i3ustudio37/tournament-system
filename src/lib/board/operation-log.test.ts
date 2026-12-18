import { expect, it } from 'vitest';
import { filterOperations, operationActions, groupOperationsByDate, operationText, toggleOperationFilter, type OperationLogRow } from './operation-log';
const row = (action: OperationLogRow['action'], detail: OperationLogRow['detail'] = {}, match_no: number | null = 27, court_no: number | null = 3): OperationLogRow => ({ id: 1, created_at: '2026-11-12T02:42:00Z', action, division_id: 'd', match_no, court_no, detail });
it.each([
  ['undo_score', { score_a: 13, score_b: 5 }, 27, 3, '復原', '#27', '原 13：5'],
  ['correct', { old_score_a: 13, old_score_b: 11, score_a: 11, score_b: 13 }, 27, 3, '更正', '#27', '13：11 → 11：13'],
  ['void', { score_a: 13, score_b: 8 }, 31, 3, '回溯作廢', '#31', '原 13：8'],
  ['advance', { division_name: '公開組', stage_name: '預賽', team_count: 8 }, null, null, '送出晉級', '公開組 預賽', '8 隊'],
  ['score', { team_a_name: '鐵球隊', team_b_name: '天鷹隊', score_a: 9, score_b: 13 }, 22, 3, '記分', '#22', '鐵球隊 9：13 天鷹隊'],
  ['call', {}, 19, 3, '叫場', '#19', '場地 3'],
  ['move_court', { from_court: 9, to_court: 5 }, 20, 5, '換場地', '#20', '場地 9 → 場地 5'],
  ['start', {}, 6, 14, '開始', '#6', '場地 14'],
  ['forfeit', { team_a_name: '金沙灣滾球隊', team_b_name: '松濤山滾球隊', score_a: 0, score_b: 13, side: 'a' }, 24, 3, '棄權', '#24', '金沙灣滾球隊棄權，松濤山滾球隊 13：0'],
  ['announce', { body: '午餐在 B 棟一樓領取，請各隊派一人。' }, null, null, '公告', '—', '午餐在 B 棟一樓領取，請各隊派一人。'],
  ['withdraw', { team_name: '晚晴隊', count: 2 }, null, null, '退賽', '晚晴隊', '2 場記成對手勝'],
  ['swiss_draw', { division_name: '國小組', stage_name: '瑞士制', round_no: 2, match_count: 6 }, null, null, '抽籤', '國小組 瑞士制', '第 2 輪 6 場'],
  ['swiss_withdraw', { division_name: '公開組', stage_name: '瑞士制', round_no: 2, match_count: 3 }, null, null, '撤回瑞士制輪次', '公開組 瑞士制', '第 2 輪 3 場'],
  ['court_disable', {}, null, 11, '場地停用', '場地 11', ''],
  ['cancel_call', {}, 15, 13, '取消叫場', '#15', '場地 13'],
  ['score', { team_a_name: '金鋼隊', team_b_name: '赤焰隊', score_a: 7, score_b: 13 }, 12, 3, '記分', '#12', '金鋼隊 7：13 赤焰隊'],
  ['undo_start', {}, 1, 14, '復原', '#1', '場地 14'],
  ['court_enable', {}, null, 11, '場地恢復', '場地 11', ''],
  ['announce_delete', { body: '午餐' }, null, null, '刪除公告', '—', '午餐'],
  ['withdraw_advance', { division_name: '公開組', stage_name: '預賽' }, null, null, '撤回晉級', '公開組 預賽', ''],
  ['redraw', { stage_name: '決賽', reason: '重新抽籤' }, null, null, '重抽', '決賽', '重新抽籤'],
  ['override', { team_name: '晚晴隊', kind: 'disqualified' }, null, null, '調整晉級名單', '晚晴隊', '取消資格'],
  ['override_revert', { team_name: '晚晴隊' }, null, null, '撤銷調整', '晚晴隊', ''],
  ['reinstate', { team_name: '晚晴隊' }, null, null, '取消退賽', '晚晴隊', ''],
] as const)('formats %s in the board vocabulary', (action, detail, match, court, label, object, text) => {
  expect(operationText(row(action, detail, match, court))).toEqual({ time: '10:42', action: label, object, detail: text });
});
it('formats null court, unfinished void, opposite forfeit side and withdrawn override', () => {
  expect(operationText(row('move_court', { from_court: 9, to_court: null })).detail).toBe('場地 9 → —');
  expect(operationText(row('void')).detail).toBe('');
  expect(operationText(row('forfeit', { side: 'b', team_a_name: '甲', team_b_name: '乙', score_a: 13, score_b: 0 })).detail).toBe('乙棄權，甲 13：0');
  expect(operationText(row('override', { kind: 'withdrawn' })).detail).toBe('棄賽');
});
it('maps every action to its filter and preserves order over 600 rows', () => {
  const actions = Object.keys(operationActions) as (keyof typeof operationActions)[];
  const rows = Array.from({ length: 600 }, (_, i) => ({ ...row(actions[i % actions.length]), id: i, division_id: i % 2 ? 'd' : 'e' }));
  expect(filterOperations(rows, [])).toEqual(rows);
  for (const action of actions) expect(filterOperations([row(action)], [operationActions[action][1]])).toHaveLength(1);
  expect(filterOperations(rows, ['叫場', '開始'], 'd')).toEqual(rows.filter((r) => r.division_id === 'd' && ['call', 'cancel_call', 'start', 'undo_start'].includes(r.action)));
  expect(toggleOperationFilter(toggleOperationFilter([], '叫場'), '叫場')).toEqual([]);
  expect(toggleOperationFilter(['叫場', '開始'], '全部')).toEqual([]);
});
it('groups newest rows by Taipei date across midnight, year and leap day', () => {
  const rows = ['2027-01-01T16:00:00Z', '2026-12-31T16:00:00Z', '2026-12-31T15:59:59Z', '2028-02-28T16:00:00Z'].map((created_at, id) => ({ ...row('score'), id, created_at }));
  expect(groupOperationsByDate(rows)).toEqual([
    { day: '2027-01-02', label: '1/2', rows: [rows[0]] },
    { day: '2027-01-01', label: '1/1', rows: [rows[1]] },
    { day: '2026-12-31', label: '12/31', rows: [rows[2]] },
    { day: '2028-02-29', label: '2/29', rows: [rows[3]] },
  ]);
});
it('keeps undo_score in score only and unknown actions in other without crashing', () => {
  expect(filterOperations([row('undo_score')], ['記分'])).toHaveLength(1);
  expect(filterOperations([row('undo_score')], ['更正'])).toEqual([]);
  for (const action of ['future_action', 'toString', '__proto__']) {
    expect(operationText(row(action)).action).toBe(action);
    expect(filterOperations([row(action)], ['其他'])).toHaveLength(1);
    expect(filterOperations([row(action)], ['記分'])).toEqual([]);
  }
});

it('keeps divisionless announcements and court events when filtering a division', () => {
  const globalRows = (['announce', 'announce_delete', 'court_disable', 'court_enable'] as const).map((action, id) => ({ ...row(action), id, division_id: null }));
  const own = { ...row('score'), id: 4 };
  const other = { ...row('score'), id: 5, division_id: 'e' };
  const rows = [globalRows[0], own, globalRows[1], other, ...globalRows.slice(2)];
  expect(filterOperations(rows, [], 'd')).toEqual([globalRows[0], own, ...globalRows.slice(1)]);
  expect(filterOperations(rows, ['公告'], 'd')).toEqual(globalRows.slice(0, 2));
  expect(filterOperations(rows, ['其他'], 'd')).toEqual(globalRows.slice(2));
  expect(filterOperations(rows, ['記分'], 'd')).toEqual([own]);
});
