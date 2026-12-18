// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EliminationChart, MINIMAP_IDLE_MS } from '@/app/(board)/board/[id]/charts/EliminationChart';
import { EliminationChart as OrganizerEliminationChart } from '@/app/(app)/t/[id]/schedule-step/bracket/EliminationChart';
import { RoundRobinChart as OrganizerRoundRobinChart } from '@/app/(app)/t/[id]/schedule-step/bracket/RoundRobinChart';
import { ReadOnlyMatchPanel } from '@/app/(board)/board/[id]/ReadOnlyMatchPanel';
import { StageChart } from '@/app/(board)/board/[id]/charts/StageChart';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { organizerFixture } from './ops-fixture';
import { buildOpsView } from './ops-model';
import type { BoardMatch } from './model';
import { chartFixture } from '@/app/style-check/board/chart-fixture';
import { roundRobinCycleFixture } from '@/app/style-check/organizer-v2/round-robin-cycles/fixture';

let root: Root;
let host: HTMLDivElement;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1184);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  HTMLElement.prototype.scrollTo = vi.fn();
  localStorage.clear();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const click = async (element: Element | null) => { expect(element).not.toBeNull(); await act(async () => element!.dispatchEvent(new MouseEvent('click', { bubbles: true }))); };
async function mount(board: string, onMatch = vi.fn(), onDrawNext = vi.fn()) {
  const fixture = chartFixture(board)!;
  await act(async () => root.render(createElement(StageChart, { chart: fixture.ops.charts![0], bronzeId: fixture.ops.bronzeIds?.['open-final'], initialUi: board === '239' ? { round: 1 } : fixture.initialUi.chart, nextRound: board === '264' ? 4 : null, onMatch, onDrawNext })));
  return { onMatch, onDrawNext };
}
it.each(['216', '247'])('routes %s chart clicks to the host match callback', async (board) => {
  const { onMatch } = await mount(board);
  if (board === '247') expect(host.querySelector('[aria-label="瑞士制輪次"] [aria-pressed=true]')?.getAttribute('aria-label')).toBe('第 3 輪');
  const match = host.querySelector('[data-chart-match]')!;
  await click(match);
  expect(onMatch).toHaveBeenCalledWith(match.getAttribute('data-chart-match'));
});
it('D9 opens the same board match panel from the diagram and table', async () => {
  const { data, ops, initialUi } = chartFixture('217')!;
  function ChartWithPanel() {
    const [match, setMatch] = useState<BoardMatch>();
    return [
      createElement(StageChart, {
        key: 'chart', chart: ops.charts![0], initialUi: initialUi.chart, nextRound: null, onDrawNext: vi.fn(),
        onMatch: id => setMatch(data.matches.find(match => match.id === id)),
      }),
      match && createElement(ReadOnlyMatchPanel, { key: match.id, match, now: data.renderedAt, onClose: () => setMatch(undefined) }),
    ];
  }

  await act(async () => root.render(createElement(ChartWithPanel)));
  const edge = host.querySelector('svg [data-chart-match]')!;
  const matchId = edge.getAttribute('data-chart-match');
  const panel = () => document.querySelector('[data-read-only-match-panel] [role=dialog]');
  const close = () => click(panel()?.querySelector('[aria-label="關閉"]') ?? null);

  await act(async () => pointer(edge, 'pointerover', 10, 10));
  expect(document.querySelector('[role=dialog]')).toBeNull();
  await click(edge);
  expect(panel()).not.toBeNull();
  const details = panel()!.textContent;
  await close();

  await act(async () => edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(panel()?.textContent).toBe(details);
  await close();

  await click(host.querySelector('[aria-label="賽程圖顯示方式"] button:last-child'));
  await click(host.querySelector(`[role=table] [data-chart-match="${matchId}"]`));
  expect(panel()?.textContent).toBe(details);
});
function roundRobinFixture() {
  const chart = structuredClone(chartFixture('217')!.ops.charts![0]);
  if (chart.kind !== 'round_robin') throw new Error('round robin fixture');
  return chart;
}

async function renderOrganizerRoundRobin(chart: ReturnType<typeof roundRobinFixture>) {
  await act(async () => root.render(createElement(OrganizerRoundRobinChart, { stageId: chart.key, groups: chart.groups })));
}

it('R4-V2 refreshes an open organizer match popover when the chart data changes', async () => {
  const chart = roundRobinFixture();
  await renderOrganizerRoundRobin(chart);
  const edge = host.querySelector('svg [data-chart-match]')!;
  const matchId = edge.getAttribute('data-chart-match');
  await click(edge);
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog.textContent).not.toContain('17 : 3');

  const updated = structuredClone(chart);
  for (const cell of updated.groups[0].cells.flat()) {
    if (cell?.matchId === matchId) Object.assign(cell.row, { badge: 'done', score: '17 : 3', courtName: '新場地', time: '13:47' });
  }
  await renderOrganizerRoundRobin(updated);
  expect(dialog.textContent).toContain('17 : 3');
  expect(dialog.textContent).toContain('新場地 · 13:47');

  updated.groups[0].cells = updated.groups[0].cells.map(row => row.map(cell => cell?.matchId === matchId ? null : cell));
  await renderOrganizerRoundRobin(updated);
  expect(document.querySelector('[role=dialog]')).toBeNull();
});

it('R4-V4 keeps the organizer popover open after a touch leaves its contents', async () => {
  await renderOrganizerRoundRobin(roundRobinFixture());
  await click(host.querySelector('svg [data-chart-match]'));
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog).not.toBeNull();
  vi.useFakeTimers();
  try {
    await act(async () => {
      pointer(dialog.querySelector('strong')!, 'pointerout', 10, 10, 'touch');
      vi.advanceTimersByTime(150);
    });
    expect(document.querySelector('[role=dialog]')).toBe(dialog);
    await act(async () => {
      pointer(dialog.querySelector('strong')!, 'pointerout', 10, 10);
      vi.advanceTimersByTime(150);
    });
    expect(document.querySelector('[role=dialog]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('D5 shows the empty state in both charts until advancement supplies teams', async () => {
  const chart = roundRobinFixture();
  const empty = { ...chart, groups: chart.groups.map(group => ({ ...group, teams: [], cells: [] })) };
  const renderBoard = async (data: typeof chart) => act(async () => root.render(createElement(StageChart, {
    chart: data, nextRound: null, onMatch: vi.fn(), onDrawNext: vi.fn(),
  })));
  for (const render of [renderOrganizerRoundRobin, renderBoard]) {
    await render(empty);
    expect(host.querySelector('svg[viewBox*="Infinity"]')).toBeNull();
    expect(host.querySelector('h3')?.textContent).toBe('晉級後產生對戰');
    expect(host.querySelector('svg[aria-label$="對戰圖"]')).toBeNull();
    await render(chart);
    expect(host.querySelector('svg [data-chart-match]')).not.toBeNull();
    expect(host.textContent).not.toContain('晉級後產生對戰');
  }
});

it('applies RR table mode across group chips, restores it after remount, and tolerates unavailable storage', async () => {
  await mount('217');
  await click(host.querySelector('[aria-label="賽程圖顯示方式"] button:last-child'));
  const first = host.querySelector('[data-rr-group]')?.getAttribute('data-rr-group');
  await click(host.querySelector('[aria-label="分組"] button:nth-child(2)'));
  expect(host.querySelector('[data-rr-group]')?.getAttribute('data-rr-group')).not.toBe(first);
  expect(host.querySelectorAll('[data-rr-group] [role=table]')).toHaveLength(1);
  expect(localStorage.getItem('board:rr-mode:senior-rr')).toBe('table');
  await act(async () => root.render(null)); await mount('217');
  expect(host.querySelector('[data-board-rr]')?.getAttribute('data-mode')).toBe('table');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  await click(host.querySelector('[aria-label="賽程圖顯示方式"] button:first-of-type'));
  expect(host.querySelector('[data-board-rr]')?.getAttribute('data-mode')).toBe('diagram');
});
it('names cycle match buttons from their visible teams, scores and live status', async () => {
  const { snapshot, ops } = roundRobinCycleFixture(3, 2, 'second-live');
  const live = snapshot.matches.find(match => match.status === 'playing')!;
  const pending = snapshot.matches.find(match => match.status === 'pending' && match.teamAId && match.teamBId)!;
  const teamA = snapshot.teams.find(team => team.id === live.teamAId)!.name;
  const teamB = snapshot.teams.find(team => team.id === live.teamBId)!.name;
  const onMatch = vi.fn();
  await act(async () => root.render(createElement(StageChart, {
    chart: buildOpsView(snapshot, ops).charts![0], initialUi: { mode: 'table' },
    nextRound: null, onMatch, onDrawNext: vi.fn(),
  })));
  await click(host.querySelector(`button[aria-label="${teamA} 對 ${teamB}"]`));

  const dialog = document.querySelector('[role=dialog]')!;
  const buttons = [...dialog.querySelectorAll('button:not([role]), [role=button]')];
  const findMatch = (...text: string[]) => buttons.find(button =>
    !button.hasAttribute('aria-label') && !button.hasAttribute('aria-labelledby')
    && text.every(part => button.textContent?.includes(part)),
  ) ?? null;
  expect(findMatch(teamA, '13', teamB, '3')).not.toBeNull();
  await click(findMatch(teamA, '—', teamB, '進行中'));
  expect(onMatch).toHaveBeenCalledExactlyOnceWith(live.id);

  const pendingTeamA = snapshot.teams.find(team => team.id === pending.teamAId)!.name;
  const pendingTeamB = snapshot.teams.find(team => team.id === pending.teamBId)!.name;
  await click(host.querySelector(`button[aria-label="${pendingTeamA} 對 ${pendingTeamB}"]`));
  const pendingButton = document.querySelector<HTMLButtonElement>('[role=dialog] button[aria-describedby]')!;
  const heading = document.getElementById(pendingButton.getAttribute('aria-describedby')!);
  expect(pendingButton.textContent).toMatch(/^\d{2}:\d{2}$/);
  expect(pendingButton.hasAttribute('aria-label')).toBe(false);
  expect(heading).toBe(pendingButton.previousElementSibling);
  expect(heading?.tagName).toBe('H4');
  expect(heading?.textContent).toContain(`${pendingTeamA} 對 ${pendingTeamB}`);
  await click(pendingButton);
  expect(onMatch).toHaveBeenLastCalledWith(pending.id);
});
it('scrolls to a later stop while keeping the complete tree mounted', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(744);
  await mount('239');
  const tree = host.querySelector<HTMLElement>('[data-board-tree]')!;
  const first = tree.querySelector('[data-chart-match]');
  const height = tree.querySelector('[data-tree-height]')?.getAttribute('data-tree-height');
  const lastDot = host.querySelector('[aria-label="輪次"] button:last-child')!;
  await click(lastDot);
  const target = vi.mocked(HTMLElement.prototype.scrollTo).mock.calls.at(-1)![0] as ScrollToOptions;
  expect(target).toEqual({ left: 219, behavior: 'smooth', top: undefined });
  await act(async () => { tree.scrollLeft = target.left!; tree.dispatchEvent(new Event('scroll')); });
  expect(lastDot.getAttribute('aria-pressed')).toBe('true');
  expect(tree.querySelector('[data-chart-match]')).toBe(first);
  expect(tree.querySelector('[data-tree-height]')?.getAttribute('data-tree-height')).toBe(height);
  expect(host.querySelector('[aria-label="下一輪"]')).toBeNull();
});
it('sizes double elimination regions to fit and returns to the first stop when switching', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1130);
  await mount('241');
  await click(host.querySelector('[aria-label="勝部與敗部"] button:last-child'));
  expect(host.querySelector('[class*="treeHead"]')?.textContent).toContain('敗部 第 1 輪');
  expect(parseFloat(host.querySelector<HTMLElement>('[data-chart-match]')!.style.width)).toBe(141);
  expect(host.querySelector('[data-round-arrow], [aria-label="輪次"]')).toBeNull();
  expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledWith({ left: 0 });
});
it('delegates the next-round draw without performing a mutation', async () => {
  const { onDrawNext } = await mount('264');
  expect(host.querySelector('[aria-label="瑞士制輪次"] [aria-pressed=true]')?.getAttribute('aria-label')).toBe('第 4 輪');
  await click([...host.querySelectorAll('button')].find((b) => b.textContent === '抽第 4 輪')!);
  expect(onDrawNext).toHaveBeenCalledExactlyOnceWith(4);
});

it('D4 switches to all four placement matches in both single-elimination charts', async () => {
  const fixture = chartFixture('216')!;
  const chart = structuredClone(fixture.ops.charts![0]);
  if (chart.kind !== 'elimination') throw new Error('elimination fixture');
  const bronzeId = fixture.ops.bronzeIds![chart.key];
  const placement = chart.sections.find(section => section.region === 'placement')!;
  const matches = chart.sections[0].rounds[0].matches.map((card, index) => ({
    ...card, index: index % 2 + 1, row: { ...card.row, id: `placement-${index + 9}`, matchNo: String(index + 9) },
  }));
  matches[0].row.courtName = '中央球場';
  matches[1].row.courtName = '';
  placement.rounds[0].matches.push(...matches.slice(0, 2));
  placement.rounds[0].title = '名次賽';
  placement.rounds.push({ key: 'placement:2', title: '名次賽', matches: matches.slice(2) });

  for (const Chart of [OrganizerEliminationChart, EliminationChart]) {
    const onMatch = vi.fn();
    const render = async (data: typeof chart) => act(async () => root.render(Chart === EliminationChart
      ? createElement(EliminationChart, { chart: data, bronzeId, onMatch })
      : createElement(OrganizerEliminationChart, { chart: data, bronzeId })));
    await render(chart);
    const button = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent === label) ?? null;
    const matchIds = () => [...host.querySelectorAll('[data-chart-match]')].map(node => node.getAttribute('data-chart-match'));
    expect(matchIds()).toContain(bronzeId);
    await click(button('名次路徑'));
    expect(matchIds()).toEqual(['placement-9', 'placement-10', 'placement-11', 'placement-12']);
    expect(host.querySelector('[data-chart-match="placement-9"]')?.textContent).toContain('中央球場');
    expect(host.querySelector('[data-chart-match="placement-10"]')?.textContent).toContain(`場地 ${matches[1].row.courtNo}`);
    expect(host.querySelector('[data-board-tree-head]')?.textContent).toBe('名次賽名次賽');
    if (Chart === EliminationChart) {
      await click(host.querySelector('[data-chart-match="placement-11"]'));
      expect(onMatch).toHaveBeenCalledExactlyOnceWith('placement-11');
    }
    await click(button('冠軍路徑'));
    expect(matchIds()).toContain(bronzeId);

    const bronzeOnly = fixture.ops.charts![0];
    if (bronzeOnly.kind !== 'elimination') throw new Error('elimination fixture');
    await render(bronzeOnly);
    expect(button('名次路徑')).toBeNull();
  }
});

it('renders each second-round side hint once in an eight-team double-elimination preview', async () => {
  const chart = structuredClone(chartFixture('241')!.ops.charts![0]);
  if (chart.kind !== 'elimination') throw new Error('elimination fixture');
  const secondRound = chart.sections.find((section) => section.region === 'winners')!.rounds[1];
  secondRound.matches.forEach((card, index) => {
    card.row.badge = 'pending'; card.row.score = null;
    [card.row.a, card.row.b].forEach((side, sideIndex) => {
      side.teamId = null;
      side.name = side.hint = `場次 ${index * 2 + sideIndex + 1} 勝隊`;
    });
  });
  const landed = chart.sections[0].rounds[0].matches[0].row.a;
  landed.hint = 'A 組第 1 名';
  await act(async () => root.render(createElement(EliminationChart, { chart, preview: true, onMatch: vi.fn() })));
  for (const card of secondRound.matches) {
    const element = host.querySelector(`[data-chart-match="${card.row.id}"]`)!;
    for (const side of [card.row.a, card.row.b]) {
      expect(element.textContent?.split(side.hint!).length).toBe(2);
    }
  }
  expect(host.querySelector('em')?.textContent).toBe(landed.hint);
  expect(host.textContent).toContain(landed.name);
});

function pointer(element: Element, type: string, x: number, y: number, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
  return element.dispatchEvent(event);
}
it('keeps clicks under the pan threshold and suppresses a card click after a mouse drag', async () => {
  const { onMatch } = await mount('216'); const tree = host.querySelector<HTMLElement>('[data-board-tree]')!, card = tree.querySelector('[data-chart-match]')!;
  await act(async () => { pointer(card, 'pointerdown', 100, 100); pointer(card, 'pointermove', 102, 102); pointer(card, 'pointerup', 102, 102); card.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(onMatch).toHaveBeenCalledOnce(); onMatch.mockClear();
  await act(async () => { pointer(card, 'pointerdown', 100, 100); pointer(card, 'pointermove', 60, 50); pointer(card, 'pointerup', 60, 50); card.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(tree.scrollLeft).toBe(40); expect(tree.scrollTop).toBe(50); expect(onMatch).not.toHaveBeenCalled();
});
it('does not intercept touch pointers and keeps preview card callbacks read only', async () => {
  const onMatch = vi.fn(); const chart = chartFixture('216')!.ops.charts![0];
  if (chart.kind !== 'elimination') throw Error('fixture');
  await act(async () => root.render(createElement(EliminationChart, { chart, preview: true, onMatch })));
  const tree = host.querySelector<HTMLElement>('[data-board-tree]')!, card = tree.querySelector('[data-chart-match]')!;
  await act(async () => { pointer(card, 'pointerdown', 100, 100, 'touch'); pointer(card, 'pointermove', 10, 10, 'touch'); pointer(card, 'pointerup', 10, 10, 'touch'); });
  expect(tree.scrollLeft).toBe(0); expect(tree.scrollTop).toBe(0);
  await click(card); expect(onMatch).not.toHaveBeenCalled();
});
it('hides the arrows and dots when the full chart fits', async () => {
  await mount('216');
  expect(host.querySelector('[data-round-arrow]')).toBeNull();
  expect(host.querySelector('[aria-label="輪次"]')).toBeNull();
});
it('fits a sixteen-team single elimination chart at a viewport of 1254 pixels without horizontal navigation', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1254);
  const chart = structuredClone(chartFixture('239')!.ops.charts![0]);
  if (chart.kind !== 'elimination') throw new Error('elimination fixture');
  chart.sections[0].rounds.shift();

  await act(async () => root.render(createElement(EliminationChart, { chart, onMatch: vi.fn() })));

  const tree = host.querySelector('[data-board-tree]')!;
  expect(tree.querySelectorAll('[data-chart-match]')).toHaveLength(15);
  expect(parseFloat(tree.querySelector<HTMLElement>('[data-tree-height]')!.style.width)).toBe(1254);
  expect(parseFloat(tree.querySelector<HTMLElement>('[data-chart-match]')!.style.width)).toBe(220);
  expect(tree.hasAttribute('data-snap')).toBe(false);
  expect(host.querySelector('[data-round-arrow], [aria-label="輪次"]')).toBeNull();
});
it.each(['216','241'])('offers navigation only at reachable offsets for chart %s', async board => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(550);
  await mount(board);
  expect(host.querySelector('button[aria-label="上一輪"]')).toBeNull();
  const tree = host.querySelector<HTMLElement>('[data-board-tree]')!;
  const offsets = [...tree.querySelectorAll<HTMLElement>('[class*="snapPoint"]')].map((point) => parseInt(point.style.left, 10));
  for (const left of offsets.slice(1)) {
    await click(host.querySelector('button[aria-label="下一輪"]'));
    expect(HTMLElement.prototype.scrollTo).toHaveBeenLastCalledWith({ left, top: undefined, behavior: 'smooth' });
    await act(async () => { tree.scrollLeft = left; tree.dispatchEvent(new Event('scroll')); });
  }
  expect(host.querySelector('button[aria-label="下一輪"]')).toBeNull();
  expect(host.querySelector('button[aria-label="上一輪"]')).not.toBeNull();
});
it('shows the minimap while scrolling and hides it after the idle delay', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(350);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(220);
  await mount('216'); vi.useFakeTimers();
  try {
    const map = host.querySelector('[data-board-minimap]')!;
    expect(map.hasAttribute('data-visible')).toBe(false);
    await act(async () => host.querySelector('[data-board-tree]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true })));
    await act(async () => host.querySelector('[data-board-tree]')!.dispatchEvent(new Event('scroll', { bubbles: true })));
    expect(map.hasAttribute('data-visible')).toBe(true);
    await act(async () => vi.advanceTimersByTime(MINIMAP_IDLE_MS - 1));
    expect(map.hasAttribute('data-visible')).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(map.hasAttribute('data-visible')).toBe(false);
  } finally { vi.useRealTimers(); }
});
it('gives the Swiss diagram mouse panning and round arrows', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(2000);
  const { onMatch } = await mount('247'); const tree = host.querySelector<HTMLElement>('[data-swiss-scroll]')!, card = tree.querySelector('[data-chart-match]')!;
  expect(host.querySelector('button[aria-label="下一輪"]')).not.toBeNull();
  await act(async () => { pointer(card, 'pointerdown', 100, 100); pointer(card, 'pointermove', 50, 60); pointer(card, 'pointerup', 50, 60); card.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(tree.scrollLeft).toBe(50); expect(tree.scrollTop).toBe(40); expect(onMatch).not.toHaveBeenCalled();
});

it('shows a minimap for any overflow, and omits it when the chart fits', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(350);
  await mount('216');
  expect(host.querySelector('[data-board-minimap]')).not.toBeNull();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(10000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(10000);
  await act(async () => root.render(createElement(StageChart, { key: 'fits', chart: chartFixture('216')!.ops.charts![0], nextRound: null, onMatch: vi.fn(), onDrawNext: vi.fn() })));
  expect(host.querySelector('[data-board-minimap]')).toBeNull();
});

it('keeps floating round arrows centered on the chart viewport', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(550);
  await mount('216');
  const arrow = host.querySelector<HTMLButtonElement>('[data-round-arrow]')!;
  expect(arrow.type).toBe('button'); expect(parseFloat(arrow.style.top)).toBe(500);
});
it('keeps Swiss mouse panning unsnapped after release, restoring native snap for touch', async () => {
  await mount('247'); const tree = host.querySelector<HTMLElement>('[data-swiss-scroll]')!;
  await act(async () => { pointer(tree, 'pointerdown', 200, 100); pointer(tree, 'pointermove', 80, 100); pointer(tree, 'pointerup', 80, 100); });
  expect(tree.scrollLeft).toBe(120); expect(tree.hasAttribute('data-mouse-scroll')).toBe(true);
  await act(async () => pointer(tree, 'pointerdown', 80, 100, 'touch'));
  expect(tree.hasAttribute('data-mouse-scroll')).toBe(false);
});
it('aligns Swiss arrow targets and omits arrows at physical scroll boundaries', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(2000);
  await mount('247'); const tree = host.querySelector<HTMLElement>('[data-swiss-scroll]')!;
  expect(host.querySelector('[aria-label="上一輪"]')).toBeNull();
  await click(host.querySelector('[aria-label="下一輪"]'));
  expect(HTMLElement.prototype.scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ left: expect.any(Number), behavior: 'smooth' }));
  const target = vi.mocked(HTMLElement.prototype.scrollTo).mock.calls.at(-1)![0] as ScrollToOptions;
  expect(target.left).toBeGreaterThan(0);
  await act(async () => { tree.scrollLeft = 816; tree.dispatchEvent(new Event('scroll', { bubbles: true })); });
  expect(host.querySelector('[aria-label="下一輪"]')).toBeNull();
  expect(host.querySelector('[aria-label="上一輪"]')).not.toBeNull();
});

it('restarts the minimap idle clock on mouse movement and pins full visibility on hover or focus', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(350);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(220);
  await mount('216'); vi.useFakeTimers();
  try {
    const map = host.querySelector<HTMLElement>('[data-board-minimap]')!, tree = host.querySelector('[data-board-tree]')!;
    expect(map.hasAttribute('data-visible')).toBe(false);
    await act(async () => pointer(tree, 'pointermove', 10, 10));
    expect(map.hasAttribute('data-visible')).toBe(true); expect(map.hasAttribute('data-emphasized')).toBe(false);
    await act(async () => vi.advanceTimersByTime(MINIMAP_IDLE_MS - 1));
    await act(async () => pointer(tree, 'pointermove', 20, 10));
    await act(async () => vi.advanceTimersByTime(MINIMAP_IDLE_MS - 1));
    expect(map.hasAttribute('data-visible')).toBe(true);
    await act(async () => vi.advanceTimersByTime(1)); expect(map.hasAttribute('data-visible')).toBe(false);
    await act(async () => pointer(map, 'pointerover', 20, 10));
    expect(map.hasAttribute('data-emphasized')).toBe(true);
    await act(async () => vi.advanceTimersByTime(MINIMAP_IDLE_MS + 1));
    expect(map.hasAttribute('data-visible')).toBe(true);
    await act(async () => pointer(map, 'pointerout', 20, 10));
    expect(map.hasAttribute('data-visible')).toBe(false);
    await act(async () => map.focus());
    expect(map.hasAttribute('data-emphasized')).toBe(true);
    await act(async () => vi.advanceTimersByTime(MINIMAP_IDLE_MS + 1));
    expect(map.hasAttribute('data-visible')).toBe(true);
    await act(async () => map.blur()); expect(map.hasAttribute('data-visible')).toBe(false);
  } finally { vi.useRealTimers(); }
});

it('ignores initial positioning scrolls until the operator interacts', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(350);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(220);
  await mount('216');
  const tree = host.querySelector('[data-board-tree]')!, map = host.querySelector('[data-board-minimap]')!;
  await act(async () => tree.dispatchEvent(new Event('scroll', { bubbles: true })));
  expect(map.hasAttribute('data-visible')).toBe(false);
  await click(host.querySelector('[aria-label="下一輪"]'));
  expect(host.querySelector('[data-board-minimap]')?.hasAttribute('data-visible')).toBe(true);
});

it.each([false, true])('shows a Swiss bye as a read-only single row (V2=%s)', async (scored) => {
  const { snapshot, ops } = organizerFixture(structuredClone(fixtureSwissBoard()));
  const stage = snapshot.stages[0];
  if (scored) stage.config = { ...stage.config, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' };
  const bye = snapshot.matches.find((match) => match.id === 'm-stage-sw1-swiss:r1:m3')!;
  Object.assign(bye, { teamBId: bye.teamAId, teamAId: null });
  const chart = buildOpsView(snapshot, ops).charts?.find((item) => item.key === stage.id);
  const onMatch = vi.fn();
  await act(async () => root.render(createElement(StageChart, { chart, nextRound: null, onMatch, onDrawNext: vi.fn() })));
  const row = host.querySelector('[aria-label="第 1 輪"] [data-swiss-bye]')!;
  expect([...row.children].map((child) => child.textContent)).toEqual(['輪空', '戊隊', ...(scored ? ['13 : 7'] : [])]);
  await click(row);
  expect(onMatch).not.toHaveBeenCalled();
  const match = host.querySelector('[data-chart-match]')!;
  await click(match);
  expect(onMatch).toHaveBeenCalledWith(match.getAttribute('data-chart-match'));
});
