import { describe, expect, it } from 'vitest';
import { specimen } from '@/app/style-check/organizer-v2/schedule-step/fixtures';
import { divisionRailItemHref } from '@/lib/organizer-flow';
import { scheduleAllRail, scheduleDivisionRail } from './schedule-rail';

describe('generate rail', () => {
  it.each([
    ['all', '排得進 · 最晚 12/13 16:20', ['排得進 · 尚未產生', '排得進 · 尚未產生', '排得進 · 尚未產生']],
    ['one', '已產生 · 最晚 12/13 16:20', ['排得進 · 已產生', '排得進 · 已產生', '排得進 · 已產生']],
    ['over', '排不進 · U13 超出 1 小時 40 分', ['排得進 · 尚未產生', '排得進 · 尚未產生', '排不進 · 12/13 超出 1 小時 40 分']],
    ['over-open', '排不進 · U13 超出 1 小時 40 分', ['排得進 · 尚未產生', '排得進 · 尚未產生', '排不進 · 12/13 超出 1 小時 40 分']],
    ['partial', '已產生 1／3 組', ['排得進 · 已產生', '排得進 · 尚未產生', '排得進 · 尚未產生']],
    ['one-new', '已產生 1／3 組', ['排得進 · 已產生', '排得進 · 尚未產生', '排得進 · 尚未產生']],
  ])('matches the %s board', (state, all, rows) => {
    const { overview } = specimen(state);
    expect(scheduleAllRail(overview)).toMatchObject({ status: all, count: 129 });
    const railRows = overview.divisions.map(division => scheduleDivisionRail(division, overview.days));
    expect(railRows.map(row => row.status)).toEqual(rows);
    expect(railRows.map(row => row.tone)).toEqual(
      state.startsWith('over') ? ['ok', 'ok', 'warn'] : ['ok', 'ok', 'ok'],
    );
    expect(scheduleDivisionRail(overview.divisions[0], overview.days).range).toBe('12/12 08:00 – 12/13 15:10');
    expect(overview.divisions.map(division => divisionRailItemHref('generate', 'id', division))).toEqual([
      '/t/id?step=generate&d=1', '/t/id?step=generate&d=2', '/t/id?step=generate&d=3',
    ]);
  });
});
