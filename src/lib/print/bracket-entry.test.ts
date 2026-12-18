// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PrintBracketSheets } from '@/app/(app)/t/[id]/bracket/PrintBracketSheets';
import { rrDiagramPrintFixture } from '@/app/style-check/print/rr-diagram/fixture';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { legacyBaselineFixture } from '@/app/style-check/print/legacy-baseline/fixture';
import { parseScheduleView } from '@/lib/stages/schedule-view-model';

const flag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/app/(app)/t/[id]/bracket/print/print-documents', async importOriginal => ({
  ...await importOriginal<typeof import('@/app/(app)/t/[id]/bracket/print/print-documents')>(),
  get ROUND_ROBIN_BLANK_DIAGRAM_ENABLED() { return flag.enabled; },
}));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('next/navigation', async importOriginal => ({ ...(await importOriginal<typeof import('next/navigation')>()), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: vi.fn(), saveDraftSwap: vi.fn(), saveDraftLocks: vi.fn(),
  saveDraftRenumber: vi.fn(),
  applyScheduleDraft: vi.fn(), discardScheduleDraft: vi.fn(), removeDraftMatches: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({
  adjustMatch: vi.fn(),
}));

it('uses thin dashed ink lines and solid thick circles in the blank round-robin diagram', () => {
  const css = readFileSync('src/app/(app)/t/[id]/bracket/print/RRDiagramSheet.module.css', 'utf8');
  const line = css.match(/\.diagram line\s*\{([^}]+)\}/)?.[1];
  const circle = css.match(/\.diagram circle\s*\{([^}]+)\}/)?.[1];

  expect(line).toContain('stroke: var(--brand-ink);');
  expect(line).toMatch(/stroke-width:\s*1px;/);
  expect(line).toContain('stroke-dasharray: 5 4;');
  expect(line).toContain('stroke-linecap: butt;');
  expect(circle).toContain('stroke: var(--text);');
  expect(circle).toContain('stroke-width: var(--border-w-thick);');
  expect(circle).toContain('fill: var(--n-0);');
  expect(circle).not.toContain('stroke-dasharray');
});

function selectedStage() {
  const robin = legacyBaselineFixture('round-robin');
  const elimination = legacyBaselineFixture('single-elim');
  const stages = [robin.stages[0], { ...elimination.stages[0], id: 'final', stageOrder: 2, name: '決賽' }];
  const matches = [...robin.matches, ...elimination.matches.map(match => ({ ...match, stageId: 'final' }))];
  const input = {
    division: robin.division, stages, matches, teams: elimination.teams,
    tournamentName: robin.eventName, venue: null, eventDates: ['2026-12-07'],
  };
  return { robin, input, stages };
}

it('renders only the selected stage in the bracket print document', () => {
  const { input } = selectedStage();
  const print = buildBracketPrint({ ...input, stageId: 'final' });
  expect(print.sections.map(section => section.stage.id)).toEqual(['final']);
  expect(new Set(print.matches.map(match => match.stageId))).toEqual(new Set(['final']));

  const html = renderToStaticMarkup(createElement(BracketInspectionPrint, print));
  expect(html).toContain('冠軍賽');
  expect(html).toContain('4 強');
  expect(html).not.toContain('準決賽');
  expect(html).not.toContain('循環賽');
  expect(html).not.toContain('交叉表');
  expect(html.match(/data-print-page=""/g)).toHaveLength(1);
  expect(html).not.toContain('print-sheet--landscape');
});

it('keeps the original print button when the blank diagram flag is off', () => {
  const { robin, input, stages } = selectedStage();
  const query = parseScheduleView({ view: 'bracket', d: '1' }, robin.schedule.divisions, robin.schedule.days, stages);
  const html = renderToStaticMarkup(createElement(ScheduleInspection, {
    tournamentId: 'legacy', name: robin.division.name, count: robin.matches.length,
    query: { ...query, view: 'bracket' }, days: robin.schedule.days, empty: '尚未產生',
    print: createElement(BracketInspectionPrint, buildBracketPrint({ ...input, stageId: stages[0].id })),
  }));

  const host = document.createElement('div');
  host.innerHTML = html;
  const printButtons = Array.from(host.querySelectorAll('button')).filter(button => button.textContent?.startsWith('列印'));
  expect(printButtons.map(button => [button.textContent, button.getAttribute('aria-label')])).toEqual([
    ['列印', '列印對戰圖'],
  ]);
});

it('builds all stages in division order for the combined print endpoint', () => {
  const { robin, input, stages } = selectedStage();
  const query = parseScheduleView({ view: 'bracket', d: '1' }, robin.schedule.divisions, robin.schedule.days, stages);
  expect(query.stage?.id).toBe(stages[0].id);
  const print = buildBracketPrint(input);
  expect(print.sections.map(section => section.stage.id)).toEqual([stages[0].id, 'final']);
  expect(new Set(print.matches.map(match => match.stageId))).toEqual(new Set([stages[0].id, 'final']));
});

it.each([
  ['five', [5, 5, 5, 5], [4]],
  ['mixed', [3, 3, 4, 4], [4]],
  ['two-pages', [3, 3, 3, 3, 4], [4, 1]],
] as const)('prints the %s roster with just its blank complete graphs', (sample, groupSizes, pages) => {
  const html = renderToStaticMarkup(createElement(PrintBracketSheets, { ...rrDiagramPrintFixture(sample), roundRobinDocument: 'blankDiagram' }));
  const template = document.createElement('template');
  template.innerHTML = html;
  const sheets = [...template.content.querySelectorAll('[data-print-rr-diagram]')];
  expect(sheets.map(sheet => sheet.querySelectorAll('[data-print-diagram-group]').length)).toEqual(pages);
  const groups = [...template.content.querySelectorAll('[data-print-diagram-group]')];
  const sizes = groups.map(group => {
    const count = group.querySelectorAll('circle').length;
    expect(group.querySelectorAll('line')).toHaveLength(count * (count - 1) / 2);
    expect(group.textContent).not.toMatch(/#\d|比序|進行中|\d+:\d+/);
    for (const text of group.querySelectorAll('tspan')) {
      expect([...text.textContent!].length).toBeLessThanOrEqual(4);
    }
    if (count === 4) {
      const vertices = [...group.querySelectorAll('circle')];
      const [first, second, third] = vertices;
      expect(first.getAttribute('cy')).toBe(second.getAttribute('cy'));
      expect(first.getAttribute('cx')).toBe(third.getAttribute('cx'));
    }
    return count;
  });
  expect(sizes.sort()).toEqual(groupSizes);
  expect(groups.some(group => group.textContent?.includes('…'))).toBe(true);
});
