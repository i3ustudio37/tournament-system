// @vitest-environment jsdom
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clone, swissFixture } from '@participant/__fixtures__/snapshots';
import { all, board, byLabel, harness, press, pressText, q } from './test-utils';
import { swissColumns, swissStartColumn, swissViewportWidth } from './swiss-columns';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => '/p/swiss' }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);
function viewport(width: number, mouse = false) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)' || mouse && query === '(hover: hover) and (pointer: fine)', addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  window.history.replaceState(null, '', '/?view=bracket&stage=stage-sw1');
}
const dots = () => byLabel('輪次')!;
describe('S4c wide Swiss columns', () => {
  it('reserves the right end of a wide row for scores and playing badges', () => {
    const css = readFileSync('src/app/p/[slug]/phone/bracket/swiss.module.css', 'utf8');
    expect(css).toContain('.chart[data-wide] .score, .chart[data-wide] .match > [data-kind] { margin-left: auto;');
    expect(css).toContain('.chart[data-wide] .match > [data-kind] { flex-shrink: 0;');
  });
  it('hides the left arrow when the first column is at the left edge, regardless of the picked round', async () => {
    viewport(1146, true);
    await h.mount(board(clone(swissFixture)));
    const pages = q('[data-swiss-pages]')!;
    await act(async () => { pages.dispatchEvent(new Event('pointerdown', { bubbles: true })); pages.scrollLeft = 0; pages.dispatchEvent(new Event('scroll', { bubbles: true })); });
    expect(byLabel('上一輪')).toBeNull();
  });
  it.each([[1146, 3, 360], [786, 2, 385], [608, 1, 385]])('calculates %s usable pixels as %s columns of%s', (width, count, size) => {
    expect(swissColumns(width, true)).toEqual({ count, width: size, gap: 16 });
    expect(swissStartColumn(2, count, 4)).toBe(Math.max(0, 3 - count));
    expect(swissColumns(358, false)).toEqual({ count: 1, width: 322, gap: 12 });
  });
  it.each([[1146, 0], [786, 373]])('places the current third round at the rightmost visible column at%s', async (width, left) => {
    viewport(width);
    await h.mount(board(clone(swissFixture)));
    expect(q('[data-swiss-pages]')!.scrollLeft).toBe(left);
    expect(q('[data-swiss-round][data-active]')!.getAttribute('aria-label')).toBe('第 3 輪');
    expect(all('[data-carousel-arrows]')).toHaveLength(0);
    await pressText('表', byLabel('顯示方式')!);
    expect(all('[role="columnheader"]', byLabel('瑞士制排名')!).map((e) => e.textContent)).toEqual(['名次', '隊伍', '勝', 'BHN', '分差', '得分', '敗', '失分']);
  });
  it('moves columns with mouse arrows and keeps page dots passive', async () => {
    viewport(1146, true);
    await h.mount(board(clone(swissFixture)));
    const pages = q('[data-swiss-pages]')!;
    expect(byLabel('下一輪')).toBeNull();
    await press(byLabel('上一輪'));
    expect(pages.scrollLeft).toBe(0);
    expect(all('button', dots())).toHaveLength(0);
    expect(all('[data-page-dot]', dots()).map(dot => dot.getAttribute('aria-current'))).toEqual(['step', null, null]);
    await press(byLabel('下一輪'));
    expect(pages.scrollLeft).toBe(185);
    expect(byLabel('上一輪')).not.toBeNull();
    expect(byLabel('下一輪')).toBeNull();
  });
  it.each([786, 976, 1146, 1166])('allocates nonoverlapping44px arrow gutters inside%s pixels', (width) => {
    const inner = swissViewportWidth(width, true);
    const columns = swissColumns(inner, true);
    expect(inner).toBe(width - 112);
    const previous = { left: 8, right: 52 };
    const next = { left: width - 52, right: width - 8 };
    expect(previous.right).toBeLessThan(56);
    expect(next.left).toBeGreaterThan(width - 56);
    expect(columns.width * columns.count + (columns.count - 1) * columns.gap).toBeLessThanOrEqual(inner);
    expect(swissViewportWidth(width, false)).toBe(width);
  });
});
