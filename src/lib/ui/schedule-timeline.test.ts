// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScheduleTimeline } from '@/components/ScheduleTimeline';
import { buildMatchViews, type MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { defaultStageConfig } from '@/lib/stages/config';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';

const stage: StageRecord = {
  id: 'stage', divisionId: 'division', stageOrder: 1, name: '預賽',
  format: 'single_elim', config: defaultStageConfig('single_elim'), status: 'active',
};

function view(index: number, court: number | null, time = '09:00'): MatchView {
  const match: MatchRecord = {
    id: `match-${index}`, stageId: stage.id, matchKey: `se:r1:m${index}`, roundNo: 1,
    groupNo: null, teamAId: `a-${index}`, teamBId: `b-${index}`,
    scoreA: null, scoreB: null, matchNo: index, courtNo: court,
    scheduledAt: `2026-08-01T${time}:00+08:00`, exactTime: true, conditional: false, status: 'pending',
  };
  return buildMatchViews({
    stages: [stage], matches: [match], teamNames: new Map(),
    eventDate: '2026-08-01', conflictRefs: new Set(),
  })[0];
}

function render(props: Parameters<typeof ScheduleTimeline>[0]) {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(createElement(ScheduleTimeline, props));
  return root;
}

describe('ScheduleTimeline time rows and court columns', () => {
  it('puts sorted court numbers and names in column headers and times in row headers', () => {
    const root = render({
      views: [view(2, 2, '10:00'), view(1, 1)],
      courts: [{ courtNo: 2, name: 'B 場' }, { courtNo: 1, name: 'A 場' }, { courtNo: 3, name: null }],
    });
    const table = root.querySelector('[role="region"] table')!;
    expect([...table.querySelectorAll('thead th')].map((header) => header.textContent))
      .toEqual(['時間 / 場地', '場地 1A 場', '場地 2B 場', '場地 3']);
    expect(table.querySelector('thead th:nth-child(2) span')?.textContent).toBe('場地 1');
    expect(table.querySelector('thead th:nth-child(2) small')?.textContent).toBe('A 場');
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows.map((row) => row.querySelector('th[scope="row"] span')?.textContent)).toEqual(['09:00', '10:00']);
    expect(rows[0].querySelectorAll('td')[0].textContent).toContain('場次 1');
    expect(rows[0].querySelectorAll('td')[1].querySelector('article')).toBeNull();
    expect(rows[1].querySelectorAll('td')[1].textContent).toContain('場次 2');
    expect(table.querySelector('tbody th[data-current="true"]')?.textContent).toContain('目前時段');
    expect(table.querySelectorAll('tbody tr:first-child td[data-current="true"]')).toHaveLength(3);
    expect(root.textContent).toContain('可上下左右捲動');
  });

  it('keeps conflicts, conditional cards, action callbacks and unplaced matches in their cells', () => {
    const first = { ...view(1, 1), conflicted: true, conditional: true };
    const unplaced = { ...view(2, null), minute: null, timeLabel: null, startTime: null };
    const root = render({
      views: [first, unplaced],
      renderAction: (entry) => createElement('button', { 'data-match': entry.id }, '場地時間'),
    });
    const table = root.querySelector('[role="region"] table')!;
    expect(table.querySelector('thead th:last-child')?.textContent).toBe('場地待定');
    expect(table.querySelector('article[data-conflicted="true"][data-conditional="true"] button')?.getAttribute('data-match')).toBe(first.id);
    const lastRow = table.querySelector('tbody tr:last-child')!;
    expect(lastRow.querySelector('th')?.textContent).toContain('尚未排定時間');
    expect(lastRow.querySelector('td:last-child button')?.getAttribute('data-match')).toBe(unplaced.id);
  });

  it('preserves empty time slots as rows', () => {
    const root = render({ views: [view(1, 1), view(2, 1, '12:00')], minutesByStage: new Map([[stage.id, 60]]) });
    const rows = [...root.querySelectorAll('[role="region"] tbody tr')];
    expect(rows.map((row) => row.querySelector('th span')?.textContent)).toEqual(['09:00', '10:00', '11:00', '12:00']);
    expect(rows[1].querySelectorAll('article')).toHaveLength(0);
    expect(rows[2].querySelectorAll('article')).toHaveLength(0);
  });

  it('splits printed court columns into blocks, repeats time headers and omits controls', () => {
    const views = Array.from({ length: 5 }, (_, index) => view(index + 1, index + 1, index % 2 ? '10:00' : '09:00'));
    const root = render({ views, renderAction: () => createElement('button', null, '場地時間') });
    const sections = [...root.querySelectorAll('section')];
    expect(sections).toHaveLength(2);
    expect(sections.map((section) => section.querySelectorAll('thead th').length)).toEqual([5, 2]);
    for (const section of sections) {
      expect([...section.querySelectorAll('tbody th span')].map((header) => header.textContent)).toEqual(['09:00', '10:00']);
      expect(section.querySelector('button')).toBeNull();
    }
    expect(sections.flatMap((section) => [...section.querySelectorAll('article')])).toHaveLength(5);
  });

  it('dims other divisions on screen and excludes them from the printed blocks', () => {
    const root = render({
      views: [{ ...view(1, 1), divisionOrder: 1 }, { ...view(2, 2), divisionOrder: 2 }],
      focusedDivisionOrder: 1,
    });
    expect(root.querySelectorAll('[role="region"] article[data-dimmed="true"]')).toHaveLength(1);
    expect(root.querySelectorAll('section article')).toHaveLength(1);
    expect(root.querySelector('section article')?.textContent).toContain('場次 1');
  });

  it('shows a completed draw with neutral scores and 和 on both screen and print', () => {
    const match = view(1, 1);
    match.scoreEntry = { ...match.scoreEntry, status: 'done', scoreA: 6, scoreB: 6 };
    const root = render({ views: [match] });
    for (const article of root.querySelectorAll('article')) {
      expect(article.querySelector('[data-draw-score]')?.textContent).toBe('6和6');
      expect(article.querySelector('[data-winner], [data-loser]')).toBeNull();
    }
    expect(root.querySelectorAll('[data-draw-score]')).toHaveLength(2);
    match.scoreEntry.status = 'playing';
    expect(render({ views: [match] }).querySelector('[data-draw-score]')).toBeNull();
  });
});
