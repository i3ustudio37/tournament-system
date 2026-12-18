// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import postcss from 'postcss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clone, elimination, swissFixture } from '@participant/__fixtures__/snapshots';
import { MODE_KEY } from './mode-store';
import { all, board, bracket, byLabel, CODE, follow, harness, press, pressText, q, roundRobin, sheet, uuid } from './test-utils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

/** 模擬旋轉／縮放時真正的 media change，而不是改元件 props。 */
function viewport(initial: number) {
  let width = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query === '(min-width: 40rem)' && width >= 640; },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width - 32);
  return (next: number) => act(async () => { width = next; listeners.forEach((listener) => listener()); });
}

const show = (...args: Parameters<typeof board>) => h.mount(board(...args));
const heads = () => all('[class*="roundHead"]').map((el) => el.textContent);

describe('W3 wide bracket', () => {
  it.each([640, 834, 1194, 1873])('at %ipx shows the selected group with diagram and table together, capsule and fullscreen', async (width) => {
    viewport(width);
    localStorage.setItem(MODE_KEY, 'table');
    const snapshot = roundRobin([4, 5, 3, 4]);
    follow(snapshot, uuid(5));
    await show(snapshot);
    const cards = all('[data-rr-card]');
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['B 組']);
    cards.forEach((card) => {
      const content = q('[class*="wideContent"]', card)!;
      expect(content.children).toHaveLength(2);
      expect(q('[data-rr-diagram] svg', content)).not.toBeNull();
      expect(q('[role="table"]', content)).not.toBeNull();
      expect(all('button', q('[class*="cardHead"]', card)!).map((button) => button.textContent)).toEqual(['全螢幕', '排名']);
    });
    expect(byLabel('顯示方式', bracket())).toBeNull();
    expect(byLabel('分組', bracket())).toBeNull();
    expect(q('[data-rr-pages]')).toBeNull();
    expect(q('[role="img"]')).toBeNull();
    expect(all('button').some((button) => button.textContent === '全螢幕')).toBe(true);
    await press(byLabel('選擇賽程圖', bracket()));
    expect(byLabel('組', bracket())!.textContent).toBe('B 組A 組C 組D 組');
    await pressText('D 組', byLabel('組', bracket())!);
    expect(all('[data-rr-card]').map((card) => card.getAttribute('aria-label'))).toEqual(['D 組']);
  });

  it('from six teams shows only the complete table regardless of the stored diagram mode', async () => {
    viewport(834);
    localStorage.setItem(MODE_KEY, 'diagram');
    await show(roundRobin([5, 6, 8]));
    expect(all('[data-rr-diagram]')).toHaveLength(1);
    for (const [label, size] of [['B 組', 6], ['C 組', 8]] as const) {
      await press(byLabel('選擇賽程圖', bracket()));
      await pressText(label, byLabel('組', bracket())!);
      expect(all('[data-rr-diagram]')).toHaveLength(0);
      expect(all('[role="table"]')).toHaveLength(1);
      expect(all('[role="rowheader"]')).toHaveLength(size);
    }
    expect(bracket().textContent).not.toContain('隊伍較多');
    expect(byLabel('展開完整表格')).toBeNull();
  });

  it('opens match, team and ranking panels for the clicked group', async () => {
    viewport(834);
    const snapshot = roundRobin([4, 4]);
    follow(snapshot, uuid(1));
    await show(snapshot);
    await press(byLabel('選擇賽程圖', bracket()));
    await pressText('B 組', byLabel('組', bracket())!);
    const second = q('[data-rr-card="stage-rr:2"]')!;
    const trigger = q('[data-vertex]', second)!;
    await press(trigger);
    expect(sheet()!.getAttribute('aria-label')).toBe('1. 甲隊');
    await press(byLabel('追蹤 甲隊', sheet()!));
    await pressText('完成', sheet()!);
    expect(q('[data-vertex][data-followed]', second)).not.toBeNull();
    await press(q('[data-edge]', second));
    expect(sheet()!.textContent).toContain('B 組');
    await pressText('完成', sheet()!);
    await pressText('排名', second);
    expect(sheet()!.getAttribute('aria-label')).toBe('B 組排名');
    expect(all('[data-rank-row]', sheet()!)).toHaveLength(4);
  });

  it('keeps stage navigation and restores compact mode after crossing 40rem', async () => {
    const resize = viewport(639);
    await show(clone());
    await pressText('表', byLabel('顯示方式', bracket())!);
    await resize(834);
    expect(q('[data-rr-groups]')).not.toBeNull();
    await press(byLabel('選擇賽程圖', bracket()));
    await pressText('決賽', byLabel('階段', bracket())!);
    expect(q('[data-elimination]')).not.toBeNull();
    expect(window.location.search).toContain('stage=stage-ko');
    await resize(390);
    expect(q('[data-elimination]')).not.toBeNull();
    await press(byLabel('選擇賽程圖', bracket()));
    await pressText('預賽', byLabel('階段', bracket())!);
    expect(q('[data-rr-groups]')).toBeNull();
    expect(q('[data-rr-pages]')).not.toBeNull();
    expect(all('button', byLabel('顯示方式', bracket())!).map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(localStorage.getItem(MODE_KEY)).toBe('table');
  });

  it.each([390, 639])('at %ipx keeps diagram/table switches, group paging and fullscreen', async (width) => {
    viewport(width);
    await show(roundRobin([4, 4]));
    expect(byLabel('顯示方式', bracket())).not.toBeNull();
    expect(byLabel('分組', bracket())).toBeNull();
    expect(byLabel('選擇賽程圖', bracket())).not.toBeNull();
    expect(q('[data-rr-pages]')).not.toBeNull();
    expect(q('[role="table"]')).toBeNull();
    await pressText('表', byLabel('顯示方式', bracket())!);
    expect(q('[role="table"]')).not.toBeNull();
    await pressText('全螢幕', q('[data-rr-card]')!);
    expect(q('[data-bracket-fullscreen]')).not.toBeNull();
  });

  it.each([834, 1194, 1873])('at %ipx displays every elimination round without round snapping', async (width) => {
    viewport(width);
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
    await show(elimination('single_elim', [{ count: 16, label: '32 強' }, { count: 8, label: '16 強' }, { count: 4, label: '8 強' }, { count: 2, label: '4 強' }, { count: 1, label: '決賽' }]));
    expect(all('[data-bracket-match]')).toHaveLength(31);
    expect(heads()).toEqual(['32 強', '16 強', '8 強', '4 強', '冠軍賽', '名次']);
    expect(q('[data-bracket-tree]')!.hasAttribute('data-snap')).toBe(false);
    expect(all('[class*="snapPoint"]')).toHaveLength(0);
    expect(byLabel('輪次', bracket())).toBeNull();
    await press(q('[data-bracket-match="ko-1"]'));
    expect(sheet()).not.toBeNull();
  });

  it.each([834, 1194, 1873])('at %ipx displays Swiss record-group columns with clickable dots and diagram/table controls', async (width) => {
    viewport(width);
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-sw1`);
    await show(clone(swissFixture));
    expect(q('[data-swiss-chart][data-wide]')).not.toBeNull();
    expect(all('[data-swiss-round] h2').map((item) => item.textContent)).toEqual(['第 1 輪', '第 2 輪', '第 3 輪']);
    expect(all('[data-swiss-match], [data-match-card]')).toHaveLength(9);
    expect(byLabel('輪次', bracket())).not.toBeNull();
    expect(byLabel('顯示方式')).not.toBeNull();
    expect(q('[data-swiss-record]')).not.toBeNull();
  });

  it('hydrates compact server markup into wide without a mismatch', async () => {
    viewport(834);
    const node = board(roundRobin([4, 6]));
    const container = document.createElement('div');
    container.innerHTML = renderToString(node);
    expect(container.querySelector('[data-rr-groups]')).toBeNull();
    document.body.append(container);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let root!: ReturnType<typeof hydrateRoot>;
    try {
      await act(async () => { root = hydrateRoot(container, node); });
      expect(errors).not.toHaveBeenCalled();
      expect(container.querySelectorAll('[role="table"]')).toHaveLength(1);
      expect(container.querySelector('[data-rr-pages]')).toBeNull();
    } finally {
      await act(async () => root?.unmount());
      container.remove();
    }
  });

  it('scopes the wide-only elements to screens and sizes the two panes equally', () => {
    const css = postcss.parse(readFileSync(join(__dirname, 'bracket.module.css'), 'utf8'));
    const wideSelectors = new Set(['.wideGroups', '.wideCard', '.wideCard .cardHead', '.groupTitle', '.wideContent', '.wideDiagram, .wideTable', '.wideDiagram', '.wideTable', '.swissTree', '.swissMatch', '.swissMatch[data-followed]', '.swissMatch[data-playing]', '.swissName', '.swissName[data-tbd]', '.swissScore', '.swissName[data-emphasis], .swissScore[data-emphasis]']);
    css.walkRules((rule) => {
      if (!wideSelectors.has(rule.selector)) return;
      expect(rule.parent).toMatchObject({ type: 'atrule', name: 'media', params: 'screen' });
      // eslint-disable-next-line no-restricted-syntax -- CSS contract assertion inspects the existing stylesheet.
      if (rule.selector === '.wideContent') expect(rule.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ prop: 'display', value: 'flex' }), expect.objectContaining({ prop: 'gap', value: '12px' })]));
      if (rule.selector === '.wideDiagram, .wideTable') expect(rule.nodes).toContainEqual(expect.objectContaining({ prop: 'flex', value: '1 1 0' }));
      wideSelectors.delete(rule.selector);
    });
    expect(wideSelectors.size).toBe(0);
    let stackedMarginStart = '';
    let sideBySideMarginInline = '';
    css.walkRules((rule) => {
      if (rule.selector === '.wideHeadDiagram .legend') {
        for (const node of rule.nodes) {
          if (node.type === 'decl' && node.prop === 'margin-inline-start') stackedMarginStart = node.value;
        }
      }
      if (rule.selector === '.wideHeadDiagram:not([data-stacked]) .legend') {
        for (const node of rule.nodes) {
          if (node.type === 'decl' && node.prop === 'margin-inline') sideBySideMarginInline = node.value;
        }
      }
    });
    expect(stackedMarginStart).toBe('auto');
    expect(sideBySideMarginInline).toBe('auto');
  });

  it('marks wideHeadDiagram stacked at 640 and centered at 1440 while preserving actions', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-phone-dock')) {
        return { left: 0, right: 0, top: 820, bottom: 820, width: 0, height: 0, x: 0, y: 820, toJSON() {} };
      }
      return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
    });
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(820);
    viewport(640);
    await show(roundRobin([4]));
    expect(q('[class*="wideHeadDiagram"]')?.getAttribute('data-stacked')).toBe('true');
    expect(all('button', q('[class*="wideActions"]')!).map((button) => button.textContent)).toEqual(['全螢幕', '排名']);
    await h.unmount();
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(900);
    viewport(1440);
    await show(roundRobin([4]));
    expect(q('[class*="wideHeadDiagram"]')?.hasAttribute('data-stacked')).toBe(false);
    expect(all('button', q('[class*="wideActions"]')!).map((button) => button.textContent)).toEqual(['全螢幕', '排名']);
  });
});
