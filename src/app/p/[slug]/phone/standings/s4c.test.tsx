// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { twoDivisions } from '@participant/__fixtures__/snapshots';
import { all, board, byLabel, harness, press, q } from '../bracket/test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => '/p/rank' }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);
function viewport(mouse: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width: 40rem)' || mouse && query === '(hover: hover) and (pointer: fine)', addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('innerHeight', 834);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.hasAttribute('data-phone-dock') ? 765 : this.hasAttribute('data-phone-division-row') ? 46 : 0;
    const height = this.hasAttribute('data-phone-division-row') ? 54 : this.hasAttribute('data-phone-dock') ? 69 : 44;
    return { top, bottom: top + height, height, width: 1194, left: 0, right: 1194, x: 0, y: top, toJSON() {} };
  });
}
describe('S4c wide ranking carousel', () => {
  it('uses title-only side cards and chip/swipe synchronization while touch has no arrows', async () => {
    viewport(false);
    await h.mount(board(twoDivisions(), { view: 'standings' }));
    expect(q('[data-carousel-arrows]')).toBeNull();
    expect(q('[data-rank-card="div-2"]')!.textContent).toContain('女子組');
    expect(all('[data-rank-card]')).toHaveLength(2);
    const body = q('[data-wide-ranks]')!;
    expect(Number.parseFloat(body.style.getPropertyValue('--rank-card-height'))).toBe(619);
    const track = byLabel('組別排名')!;
    Object.defineProperty(all('[class*="slide"]')[0], 'offsetWidth', { value: 654 });
    await press(all('button', byLabel('組別')!)[1]);
    expect(track.scrollLeft).toBe(654);
    expect(all('button', byLabel('組別')!)[1].getAttribute('aria-current')).toBe('true');
    expect(q('[data-rank-card="div-1"]')!.textContent).toContain('公開組');
    await act(async () => { track.scrollLeft = 0; track.dispatchEvent(new Event('scroll', { bubbles: true })); });
    expect(all('button', byLabel('組別')!)[0].getAttribute('aria-current')).toBe('true');
    await press(byLabel('選擇排名'));
    expect(Number.parseFloat(q('[role="dialog"]')!.style.width)).toBe(520);
    expect(q('[data-rank-filter-overlay]')!.className).toContain('wideFilterOverlay');
    await press(all('button', byLabel('階段')!)[1]);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(q('[role="dialog"]')).toBeNull();
    const css = readFileSync('src/app/p/[slug]/phone/standings/standings.module.css', 'utf8');
    expect(css).toContain('transform: scale(.95)');
    expect(css).not.toContain('rank-depth');
    expect(css).not.toContain('rotateY');
    expect(css).toMatch(/--card-w: min\(640px, calc\(100cqw - 14px\)\)/);
  });
  it('offers previous/next group arrows only for a mouse and changes cards with native buttons', async () => {
    viewport(true);
    await h.mount(board(twoDivisions(), { view: 'standings' }));
    Object.defineProperty(all('[class*="slide"]')[0], 'offsetWidth', { value: 654 });
    expect(byLabel('上一組')).toBeNull();
    expect(byLabel('下一組')!.tagName).toBe('BUTTON');
    await press(byLabel('下一組'));
    expect(byLabel('下一組')).toBeNull();
    expect(byLabel('上一組')).not.toBeNull();
    await press(byLabel('上一組'));
    expect(byLabel('上一組')).toBeNull();
  });
});
