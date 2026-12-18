// @vitest-environment jsdom
import { act, useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { harness, q } from './test-utils';
import { useNearestCardScroll } from './useNearestCardScroll';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(async () => { await h.cleanup(); vi.useRealTimers(); });
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) });

function Tree({ enabled = true }: { enabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useNearestCardScroll(ref, enabled, 'initial');
  return <div data-phone-bracket>
    <header data-phone-header /><div data-phone-division-row />
    <div data-bracket-controls><div><div /></div></div>
    <div ref={ref} data-bracket-tree tabIndex={0}><button data-bracket-match="off-column" /><button data-bracket-match="nearest" /><button data-bracket-match="farther" /></div>
    <div data-phone-dock />
  </div>;
}
async function setup({ enabled = true, visible = false, reduced = false, treeTop = 180, headingBottom = 0 } = {}) {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)' }));
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(580);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const scrollTop = (q('[data-bracket-tree]')?.scrollTop ?? 500) - 500;
    if (this.hasAttribute('data-bracket-tree')) return rect(16, treeTop, 358, 580);
    if (this.hasAttribute('data-phone-header')) return rect(0, 0, 390, 60);
    if (this.hasAttribute('data-phone-division-row')) return rect(0, 60, 390, 55);
    if (this.hasAttribute('data-phone-dock')) return rect(0, 790, 390, 54);
    if (this.parentElement?.parentElement?.hasAttribute('data-bracket-controls')) return rect(180, 115, 194, 44);
    const id = this.getAttribute('data-bracket-match');
    if (id === 'off-column') return rect(-300, 400, 140, 72); // A vertically visible card in an invisible column does not count.
    if (id === 'nearest') return rect(16, (visible ? 750 : 70) - scrollTop, 140, 72);
    if (id === 'farther') return rect(176, 1100 - scrollTop, 140, 72);
    return rect(0, 0, 0, 0);
  });
  const windowScroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  await h.mount(<Tree enabled={enabled} />);
  const tree = q('[data-bracket-tree]')!;
  if (headingBottom) {
    const heading = document.createElement('div');
    heading.setAttribute('data-tree-heading-row', '');
    heading.getBoundingClientRect = () => rect(16, headingBottom - 26, 358, 26);
    tree.prepend(heading);
  }
  tree.scrollTop = 500;
  const scroll = vi.fn((options: ScrollToOptions) => {
    tree.scrollTop = options.top ?? tree.scrollTop;
    tree.dispatchEvent(new Event('scroll'));
  });
  Object.defineProperty(tree, 'scrollTo', { configurable: true, value: scroll });
  // Prime the vertical position before measuring a horizontal stop.
  await act(async () => { tree.dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(200); });
  const horizontal = async (end = false) => act(async () => {
    tree.scrollLeft += 160;
    tree.dispatchEvent(new Event('scroll'));
    if (end) tree.dispatchEvent(new Event('scrollend'));
  });
  const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  return { tree, scroll, windowScroll, horizontal, advance };
}

describe('mobile elimination nearest-card scroll', () => {
  it('waits for a 150ms horizontal pause, then centers the nearest card in the visible columns', async () => {
    const { tree, scroll, windowScroll, horizontal, advance } = await setup();
    await horizontal();
    await advance(149);
    expect(scroll).not.toHaveBeenCalled();
    await advance(1);
    // The nearest visible-column card is above the viewport; the off-column card is ignored.
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 136, behavior: 'smooth' });
    expect(tree.scrollLeft).toBe(160);
    await advance(1000);
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it('uses native scrollend and ignores its own scroll events and repeated endings', async () => {
    const { tree, scroll, horizontal, advance } = await setup();
    await horizontal(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    await act(async () => { tree.dispatchEvent(new Event('scrollend')); tree.dispatchEvent(new Event('scrollend')); });
    await advance(2000);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('leaves the vertical position alone if even part of a card is already visible', async () => {
    const { scroll, horizontal, advance } = await setup({ visible: true });
    await horizontal(true);
    await advance(1000);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('jumps directly for reduced motion', async () => {
    const { scroll, horizontal } = await setup({ reduced: true });
    await horizontal(true);
    expect(scroll).toHaveBeenCalledWith({ top: expect.any(Number), behavior: 'instant' });
  });

  it('does not count a card hidden underneath the floating controls as visible', async () => {
    const { scroll, horizontal } = await setup({ treeTop: 100 });
    await horizontal(true);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 186.5, behavior: 'smooth' });
  });

  it('centers below the sticky round heading instead of beneath it', async () => {
    const { scroll, horizontal } = await setup({ headingBottom: 206 });
    await horizontal(true);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 123, behavior: 'smooth' });
  });

  it('does not attach automatic scrolling to the wide tree', async () => {
    const { scroll, windowScroll, horizontal, advance } = await setup({ enabled: false });
    await horizontal(true);
    await advance(1000);
    expect(scroll).not.toHaveBeenCalled();
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it('waits until the horizontal drag is released and never reacts to a vertical gesture', async () => {
    const { tree, scroll, horizontal, advance } = await setup();
    const touch = (type: string, x: number, y: number) => {
      const event = new Event(type);
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y }] });
      tree.dispatchEvent(event);
    };
    await act(async () => { touch('touchstart', 300, 300); touch('touchmove', 100, 300); });
    await horizontal(true);
    await advance(500);
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => { touch('touchend', 100, 300); });
    await advance(150);
    expect(scroll).toHaveBeenCalledTimes(1);
    await advance(500);
    scroll.mockClear();
    await act(async () => { touch('touchstart', 200, 300); touch('touchmove', 190, 100); });
    await horizontal(true);
    await act(async () => { touch('touchend', 190, 100); });
    await advance(1000);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('cancels a pending horizontal adjustment when the user vertically scrolls the page or wheels', async () => {
    const { tree, scroll, horizontal, advance } = await setup();
    await horizontal();
    await act(async () => { window.dispatchEvent(new Event('scroll')); });
    await advance(1000);
    expect(scroll).not.toHaveBeenCalled();
    await horizontal();
    await act(async () => { tree.dispatchEvent(new WheelEvent('wheel', { deltaY: 30 })); });
    await advance(1000);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('only supplements window scrolling if the centered card still lies outside the window', async () => {
    const { scroll, windowScroll, horizontal, advance } = await setup({ treeTop: 900, reduced: true });
    await horizontal(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    await advance(150);
    expect(windowScroll).toHaveBeenCalledExactlyOnceWith({ top: 715.5, behavior: 'instant' });
  });
  it('keeps nearest-card settling after a horizontal start turns diagonally', async () => {
    const { tree, scroll, horizontal, advance } = await setup();
    const touch = (type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y }] });
      tree.dispatchEvent(event);
    };
    await act(async () => { touch('touchstart', 300, 100); touch('touchmove', 260, 100); });
    await horizontal();
    await act(async () => { touch('touchmove', 200, 300); touch('touchend', 200, 300); });
    await advance(150);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

});
