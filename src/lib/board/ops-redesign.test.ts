// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(board)/board/[id]/OpsActions', () => ({ Advancement: () => null, GroupConfirmation: () => null, DrawRoundDialog: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTieRecords', () => ({ OpsTieRecords: () => null }));
vi.mock('@/app/(board)/board/[id]/manual-ranking-actions', () => ({}));
import { OpsTab, opsTabs } from '@/app/(board)/board/[id]/OpsTab';
import { advancementFixture } from '@/app/style-check/board/adv-fixture';
import { opsFixture } from '@/app/style-check/board/ops-fixture';
it.each([
  ['round_robin', 'next', ['賽程圖','排名','晉級']], ['swiss','next',['賽程圖','抽下一輪','排名','晉級']],
  ['single_elim',null,['賽程圖','排名']], ['swiss',null,['賽程圖','抽下一輪','排名']],
] as const)('composes %s tabs with next=%s', (format,nextStageId,labels) => {
  expect(opsTabs({ format, nextStageId }).map(x=>x[1])).toEqual(labels);
});
it('renders horizontal stage navigation, noninteractive today, and vertical chart-first workflow tabs', () => {
  const html = renderToStaticMarkup(createElement(OpsTab,{ ops: opsFixture, initialView: 'rank', onMatch: vi.fn() }));
  expect(html).toContain('aria-label="階段"'); expect(html).toContain('今天');
  expect(html.indexOf('id="ops-chart"')).toBeLessThan(html.indexOf('id="ops-rank"'));
  expect(html).not.toContain('晉級處理');
});

it('renders the ranking tab without duplicate sibling keys', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(createElement(OpsTab, {
      ops: opsFixture, initialStage: 'senior-rr', initialView: 'rank', onMatch: vi.fn(),
    })));
    expect(host.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe('ops-rank');
    expect(consoleError.mock.calls.map(([message]) => message)).not.toContainEqual(
      expect.stringContaining('two children with the same key'),
    );
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    consoleError.mockRestore();
  }
});

it('marks confirmed rankings and submitted advancement with checks', () => {
  const ops = structuredClone(opsFixture), selected = ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  selected.submitted = true;
  const table = ops.standings[selected.stageId]!.tables[0];
  table.confirmation = { groupNo: 0, label: '預賽', complete: true, tied: false, confirmed: true, submitted: true, invalid: false, ranking: [] };
  const html = renderToStaticMarkup(createElement(OpsTab, { ops, initialStage: selected.stageId, initialView: 'rank', onMatch: vi.fn() }));
  const rank = html.slice(html.indexOf('id="ops-rank"'), html.indexOf('id="ops-adv"'));
  expect(rank).toContain('<svg');
  const advancement = html.slice(html.indexOf('id="ops-adv"'));
  expect(advancement.slice(0, advancement.indexOf('</button>'))).toContain('<svg');
});
it('marks pending advancement with the existing pending dot', () => {
  const html = renderToStaticMarkup(createElement(OpsTab, { ops: opsFixture, initialStage: 'senior-rr', initialView: 'rank', onMatch: vi.fn() }));
  const advancement = html.slice(html.indexOf('id="ops-adv"'));
  expect(advancement.slice(0, advancement.indexOf('</button>'))).toContain('aria-label="待處理"');
});

it.each([null, '還有小組沒確認名次：A 組'])('enables ranking next only with a submit plan and no confirmation error: %s', confirmationError => {
  const fixture = advancementFixture('219')!;
  fixture.ops.advancement!['senior-rr'].confirmationError = confirmationError;
  const html = renderToStaticMarkup(createElement(OpsTab, { ops: fixture.ops, initialStage: 'senior-rr', initialView: 'rank', onMatch: vi.fn() }));
  const buttons = [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('button')];
  expect(buttons.find(b => b.textContent === '下一步')?.disabled).toBe(confirmationError !== null);
});

it('D10 shows the single-group confirmation status beside 下一步', () => {
  const { ops } = advancementFixture('219')!;
  const stageId = 'senior-rr';
  const table = ops.standings[stageId].tables[0];
  const confirmation = { groupNo: 0, label: '預賽', ranking: [], complete: true, tied: false, submitted: false, confirmed: false, invalid: false };
  const footerStatus = (confirmed: boolean) => {
    table.confirmation = { ...confirmation, confirmed };
    const html = renderToStaticMarkup(createElement(OpsTab, { ops, initialStage: stageId, initialView: 'rank', onMatch: vi.fn() }));
    const document = new DOMParser().parseFromString(html, 'text/html');
    const next = [...document.querySelectorAll('button')].find(button => button.textContent === '下一步');
    return next?.parentElement?.querySelector('[class*="confirmProgress"]')?.textContent;
  };

  expect(footerStatus(false)).toBe('未確認');
  expect(footerStatus(true)).toBe('已確認');
});

it('shows group confirmation progress next to 下一步 when confirmation groups exist', () => {
  const fixture = advancementFixture('219')!;
  const tables = fixture.ops.standings['senior-rr'].tables;
  const base = tables[0];
  tables.splice(0, 1,
    { ...base, group: 'A', confirmation: { groupNo: 1, label: 'A 組', ranking: [], complete: true, tied: false, submitted: false, confirmed: true, invalid: false } },
    { ...base, group: 'B', confirmation: { groupNo: 2, label: 'B 組', ranking: [], complete: true, tied: false, submitted: false, confirmed: true, invalid: false } },
    { ...base, group: 'C', confirmation: { groupNo: 3, label: 'C 組', ranking: [], complete: true, tied: false, submitted: false, confirmed: false, invalid: false } },
    { ...base, group: 'D', confirmation: { groupNo: 4, label: 'D 組', ranking: [], complete: false, tied: false, submitted: false, confirmed: false, invalid: false } },
  );
  const html = renderToStaticMarkup(createElement(OpsTab, { ops: fixture.ops, initialStage: 'senior-rr', initialView: 'rank', onMatch: vi.fn() }));
  expect(html).toContain('已確認 2／4 組');
});

it('does not render an empty rank heading for an ungrouped elimination stage', () => {
  const ops = structuredClone(opsFixture), selected = ops.list.stages[0];
  selected.format = 'single_elim';
  ops.standings[selected.stageId] = { kind: 'placements', showPoints: false, allowDraws: false, tables: [{ group: null, advanceCount: null, notes: [], rows: [] }] };
  const html = renderToStaticMarkup(createElement(OpsTab, { ops, initialStage: selected.stageId, initialView: 'rank', onMatch: vi.fn() }));
  expect(new DOMParser().parseFromString(html, 'text/html').querySelector('h3')).toBeNull();
});
