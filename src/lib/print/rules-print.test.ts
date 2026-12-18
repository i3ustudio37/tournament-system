// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RulesPrintView } from '@/app/(app)/t/[id]/rules/print/RulesPrintView';
import {
  paginateRules, rulesBlockGap, type RulesPrintBlock,
} from '@/app/(app)/t/[id]/rules/print/rules-pagination';
import { rulesPrintFixture } from '@/app/style-check/print/rules/fixture';

const height = (text: string, columns: number) => text.split('\n').reduce(
  (sum, line) => sum + Math.max(1, Math.ceil(line.length / columns)) * 26, 0,
);
const measure = {
  heading: () => 26,
  paragraph: (text: string) => height(text, 44),
  awards: (rows: readonly { teams: string; places: string }[]) => 40 + rows.reduce(
    (sum, row) => sum + Math.max(height(row.teams, 10), height(row.places, 10)), 0,
  ),
};
const budget = { first: 845, continuation: 875 };

function blockHeight(block: RulesPrintBlock) {
  if (block.kind === 'heading') return measure.heading();
  if (block.kind === 'paragraph') return measure.paragraph(block.text);
  return measure.awards(block.rows);
}

it.each(['long', 'unbroken', 'tall-row'] as const)('paginates %s without losing or repeating any text', (kind) => {
  const { chapters } = rulesPrintFixture(kind);
  const pages = paginateRules(chapters, budget, measure);
  expect(pages.length).toBeGreaterThan(2);
  for (const [index, page] of pages.entries()) {
    expect(page.length).toBeGreaterThan(0);
    expect(page.reduce((sum, block, index) => sum + blockHeight(block) + (index ? rulesBlockGap(block) : 0), 0))
      .toBeLessThanOrEqual(index === 0 ? budget.first : budget.continuation);
    expect(page.at(-1)?.kind).not.toBe('heading');
  }
  const blocks = pages.flat();
  const start = blocks.findIndex(block => block.kind === 'heading' && block.text === '九、競賽辦法');
  const end = blocks.findIndex(block => block.kind === 'heading' && block.text === '十、比賽規定');
  const parts = blocks.slice(start + 1, end).flatMap(block => block.kind === 'paragraph' ? [block.text] : []);
  expect(parts.join('')).toBe(chapters[8].body);
  if (kind === 'long') expect(parts.slice(0, -1).every(part => part.endsWith('。'))).toBe(true);
  if (kind === 'unbroken') expect(parts.length).toBeGreaterThan(1);
  const rows = blocks.flatMap(block => block.kind === 'awards' ? block.rows : []);
  expect(rows.map(row => row.teams).join('')).toBe(chapters[12].awardRows!.map(row => row.teams).join(''));
  expect(rows.map(row => row.places).join('')).toBe(chapters[12].awardRows!.map(row => row.places).join(''));
  if (kind === 'tall-row') expect(rows.length).toBeGreaterThan(chapters[12].awardRows!.length);
});

it('stamps the selected rules pages after beforeprint repaginates the real view', async () => {
  const rules = rulesPrintFixture('tall-row');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function mockRect(this: HTMLElement) {
    const rect = { ...getRect.call(this) };
    if (this.hasAttribute('data-rules-first-budget')) rect.height = budget.first + 2;
    if (this.hasAttribute('data-rules-next-budget')) rect.height = budget.continuation + 2;
    if (this.hasAttribute('data-measure-heading')) rect.height = measure.heading();
    if (this.hasAttribute('data-measure-paragraph')) rect.height = measure.paragraph(this.textContent ?? '');
    if (this.hasAttribute('data-measure-awards')) rect.height = measure.awards(
      [...this.querySelectorAll<HTMLTableRowElement>('tbody tr')].map(row =>
        ({ teams: row.cells[0].textContent ?? '', places: row.cells[1].textContent ?? '' })),
    );
    return rect;
  });

  try {
    await act(async () => root.render(createElement(RulesPrintView, {
      tournamentId: 'sample', name: rules.title, rendered: rules, draft: false,
    })));
    await act(async () => window.dispatchEvent(new Event('beforeprint')));
    const pages = [...host.querySelectorAll('[data-print-document] [data-print-page]')];
    expect(pages.length).toBeGreaterThan(2);
    expect(host.querySelector('[data-print-page-number]')).toBeNull();
    expect(host.querySelector('[data-print-time]')).toBeNull();
    expect(pages.slice(1).every(page => page.querySelector('header h2')?.textContent === '競賽規程')).toBe(true);
    expect(host.textContent).not.toContain('接上頁');
    const expectedRanges = paginateRules(rules.chapters, budget, measure).map(page => {
      const first = page[0].chapterLabel;
      const last = page.at(-1)?.chapterLabel;
      return ` · 章節 ${first === last ? first : `${first}–${last}`}`;
    });
    expect(pages.map(page => page.querySelector('[data-print-range]:not([hidden])')?.textContent)).toEqual(expectedRanges);
    const tables = [...host.querySelectorAll<HTMLTableElement>('[data-print-document] table')];
    expect(tables.length).toBeGreaterThan(1);
    expect(tables.every(table => table.tHead?.textContent === '參賽隊數頒獎名額')).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
