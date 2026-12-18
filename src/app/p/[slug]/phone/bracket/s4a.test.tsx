// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { completeSheetClose } from '../test-helpers';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { elimination } from '@participant/__fixtures__/snapshots';
import { roundRobinFullLayout } from './RoundRobinTable';
import { all, board, byLabel, CODE, full, harness, press, pressText, q, roundRobin } from './test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => `/p/${CODE}` }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);
function viewport(width = 1194, height = 834) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return width - (this.hasAttribute('data-full-area') ? 16 : 32); });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-full-area') ? height - 69 : 400; });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)' && width >= 640,
    addEventListener() {}, removeEventListener() {} }));
}
function single() {
  const s = elimination('single_elim', [{ count: 16, label: '第 1 輪' }, { count: 8, label: '16 強' }, { count: 4, label: '8 強' }, { count: 2, label: '4 強' }, { count: 1, label: '決賽' }, { region: 'placement', count: 1, label: '名次賽' }]);
  s.matches.find((match) => match.id === 'ko-32')!.matchKey = 'pl:p3-4';
  s.results.finalPlacements = [{ stageId: 'stage-ko', scope: 4, complete: true, outstanding: 0,
    places: [1, 2, 3, 4].map((place) => ({ place, teamId: s.teams[place - 1].id, groupNo: null })) }];
  return s;
}
const ko = async (snapshot = single()) => { window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`); await h.mount(board(snapshot)); };
const heads = () => all('[class*="roundHead"]').map((head) => head.textContent);

describe('S4a wide bracket controls and tree', () => {
  it('keeps a separate right-aligned row, anchors the 520 capsule at its top right and selects immediately', async () => {
    viewport(); await h.mount(board(roundRobin([4, 5])));
    const controls = q('[data-bracket-controls][data-wide]')!;
    expect(controls.nextElementSibling?.hasAttribute('data-rr-groups')).toBe(true);
    expect(byLabel('顯示方式', controls)).toBeNull();
    expect(controls.hasAttribute('data-floating')).toBe(false);
    await press(byLabel('選擇賽程圖', controls));
    const panel = q('[data-phone-capsule-layer] [role="dialog"]')!;
    expect(Number.parseFloat(panel.style.width)).toBe(520);
    expect(panel.style.transformOrigin).toBe('top right');
    expect(byLabel('階段', panel)?.textContent).toContain('›');
    await pressText('B 組', byLabel('組', panel)!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(q('[data-phone-capsule-layer]')).toBeNull();
    expect(all('[data-rr-card]').map((card) => card.getAttribute('aria-label'))).toEqual(['B 組']);
    const css = readFileSync('src/app/p/[slug]/phone/capsules.module.css', 'utf8');
    expect(css).toMatch(/\.controls\s*\{[^}]*justify-content: flex-end/);
  });

  it('orders wide win/loss segments before the capsule, keeps both trees and appends the grand final', async () => {
    viewport();
    await ko(elimination('double_elim', [{ count: 2, label: '第 1 輪' }, { count: 1, label: '第 2 輪' }, { region: 'losers', count: 1, label: '敗部 · 第 1 輪' }, { region: 'grand_final', count: 1, label: '冠軍賽' }]));
    const controls = q('[data-bracket-controls] > div > div')!;
    expect(controls.firstElementChild?.getAttribute('aria-label')).toBe('區域');
    expect(controls.lastElementChild?.getAttribute('aria-label')).toBe('選擇賽程圖');
    expect(heads()).toEqual(['勝部 第 1 輪', '勝部 第 2 輪', '總決賽', '名次']);
    await pressText('敗部', byLabel('區域', controls)!);
    expect(heads()).toEqual(['敗部 第 1 輪', '總決賽', '名次']);
    expect(q('[data-podium-line]')).not.toBeNull();
  });

  it('uses sticky round names, a champion card with text places below and bronze directly below the final', async () => {
    viewport(); await ko();
    expect(heads()).toEqual(['32 強', '16 強', '8 強', '4 強', '冠軍賽', '名次']);
    expect(q('[data-tree-heading-row]')).not.toBeNull();
    expect(all('[data-champion-card]')).toHaveLength(1);
    expect(q('[data-champion-card] > svg[stroke="var(--champion-gold)"]')).not.toBeNull();
    expect(q('[data-champion-card] > span + strong')).not.toBeNull();
    expect(all('[data-podium-place]').map((row) => row.dataset.podiumPlace)).toEqual(['1', '2', '3', '4']);
    const final = q('[data-bracket-match="ko-31"]')!, bronze = q('[data-bracket-match="ko-32"]')!;
    expect(bronze.style.left).toBe(final.style.left);
    expect(Number.parseFloat(bronze.style.top)).toBeGreaterThan(Number.parseFloat(final.style.top) + Number.parseFloat(final.style.height));
    expect(q('[data-podium-line]')?.getAttribute('d')).toContain(`M ${Number.parseFloat(final.style.left) + Number.parseFloat(final.style.width)}`);
    expect(q('[data-bracket-tree]')!.hasAttribute('data-snap')).toBe(false);
    expect(q('[data-tree-dots]')).toBeNull();
  });

  it('clamps an overflowing wide tree at the podium right edge and enables the terminal dot', async () => {
    viewport(640); await ko();
    const tree = q('[data-wide-tree]')!, canvas = q('[class*="treeCanvas"]')!, podium = q('[data-tree-podium]')!;
    const right = Number.parseFloat(podium.style.left) + Number.parseFloat(podium.style.width);
    expect(Number.parseFloat(canvas.style.width)).toBe(right + 16);
    expect(tree.hasAttribute('data-snap')).toBe(true);
    const scroll = vi.fn(); Object.defineProperty(tree, 'scrollTo', { value: scroll, configurable: true });
    expect(byLabel('名次', byLabel('輪次')!)?.tagName).toBe('SPAN');
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe('S4a upright wide fullscreen', () => {
  it.each([[834, 1194], [1194, 834]])('keeps 12 teams upright and within %s×%s with rows at most 56, then Esc restores focus', async (width, height) => {
    viewport(width, height); await h.mount(board(roundRobin([12])));
    const trigger = all('button').find((button) => button.textContent === '全螢幕')!;
    trigger.focus(); await press(trigger);
    const panel = full()!, table = q('[data-fit]', panel)!;
    expect(q('[data-full-rotated]', panel)).toBeNull();
    expect(Number.parseFloat(table.style.getPropertyValue('--rr-row-height'))).toBeLessThanOrEqual(56);
    expect(Number.parseFloat(table.style.width)).toBe(width - 16);
    expect(Number.parseFloat(table.style.height)).toBeLessThanOrEqual(height - 69);
    expect(q('[data-full-scroll]', panel)).toBeNull();
    expect(all('[role="rowheader"]', panel)).toHaveLength(12);
    await act(async () => { panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await completeSheetClose();
    expect(full()).toBeNull(); expect(document.activeElement).toBe(trigger);
    const layout = roundRobinFullLayout(width - 16, height - 69, 12, false, true);
    expect(layout.rowHeight).toBe(56); expect(layout.scroll).toBe(false);
  });
});

describe('S4a fix1 canvas geometry', () => {
  it('resizes the wide round-robin diagram when the unread bell appears and disappears', async () => {
    viewport(1280, 800);
    const dock = document.createElement('div');
    dock.dataset.phoneDock = '';
    document.body.prepend(dock);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.hasAttribute('data-phone-bell') ? 688 : this.hasAttribute('data-phone-dock') ? 740 : 200;
      return { x: 0, y: top, top, bottom: top, left: 0, right: 70, width: 70, height: 0, toJSON() {} };
    });
    try {
      await h.mount(board(roundRobin([4])));
      const content = q('[data-rr-adaptive-content]')!;
      const diagramSize = () => Number.parseFloat(content.style.getPropertyValue('--rr-diagram-size'));
      const withoutBell = diagramSize();
      expect(withoutBell).toBeGreaterThan(500);
      const bell = document.createElement('button');
      bell.dataset.phoneBell = '';
      await act(async () => { dock.append(bell); });
      expect(diagramSize()).toBe(withoutBell - 52);
      await act(async () => { bell.remove(); });
      expect(diagramSize()).toBe(withoutBell);
    } finally {
      dock.remove();
    }
  });

  it('moves the diagram legend to the card heading, keeping the two content panes', async () => {
    viewport(); await h.mount(board(roundRobin([5])));
    const head = q('[data-rr-card] [class*="cardHead"]')!;
    expect(q('[data-rr-legend]', head)?.textContent).toBe('已完賽勝方進行中未開始');
    const diagram = q('[data-rr-diagram] svg')!;
    expect(diagram.textContent).not.toContain('已完賽');
    expect(q('[role="table"]')).not.toBeNull();
    const css = postcss.parse(readFileSync('src/app/p/[slug]/phone/bracket/bracket.module.css', 'utf8'));
    const declarations = (selector: string) => {
      let result: Record<string, string> = {};
      css.walkRules(selector, (rule) => { result = Object.fromEntries(rule.nodes.filter((node) => node.type === 'decl').map((node) => [node.prop, node.value])); });
      return result;
    };
    expect(declarations('.body[data-wide] .wideCard[data-wide-adaptive] .wideDiagram')).toMatchObject({
      flex: 'none', width: 'var(--rr-diagram-size, calc(var(--space-20) * 4 - var(--space-5)))', height: 'var(--rr-diagram-size, calc(var(--space-20) * 4 - var(--space-5)))', 'aspect-ratio': '1',
    });
    expect(declarations('.body[data-wide] .wideContent').gap).toBe('var(--space-6)');
    expect(declarations('.body[data-wide]:has([data-rr-chart])').height).toBe('auto');
    expect(declarations('.body[data-wide] .wideCard').padding).toBe('var(--space-4)');
  });

  it('expands wide names from available width while keeping all 12 cells and the phone name width', () => {
    const portrait = roundRobinFullLayout(818, 1125, 12, false, true);
    expect(portrait.nameWidth).toBeGreaterThanOrEqual(120);
    expect(portrait.nameWidth).toBeLessThan(220);
    expect(portrait.cellWidth).toBeGreaterThanOrEqual(32);
    expect(portrait.tableWidth).toBe(818);
    expect(portrait.rowHeight).toBe(56);
    expect(portrait.scroll).toBe(false);
    const landscape = roundRobinFullLayout(1178, 765, 12, false, true);
    expect(landscape.nameWidth).toBe(220);
    expect(landscape.tableWidth).toBe(1178);
    expect(landscape.scroll).toBe(false);
    expect(roundRobinFullLayout(374, 775, 12).nameWidth).toBe(96);
  });
});
