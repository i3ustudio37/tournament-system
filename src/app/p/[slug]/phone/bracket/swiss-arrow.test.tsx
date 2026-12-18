// @vitest-environment jsdom
import { act, useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { harness, q } from './test-utils';
import { swissArrowCenter, useSwissArrowPosition } from './useSwissArrowPosition';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

it.each([
  ['long column', 200, 1200, 800, 731, 465.5],
  ['short column', 200, 500, 800, 731, 350],
  ['after scrolling down300', -100, 900, 800, 731, 365.5],
  ['viewport ends before dock', 200, 1200, 800, 850, 500],
  ['entirely above viewport', -500, -100, 800, 731, null],
  ['entirely below dock', 740, 1200, 800, 731, null],
] as const)('centers arrows within the visible%s', (_label, top, bottom, viewportHeight, dockTop, center) => {
  expect(swissArrowCenter(top, bottom, viewportHeight, dockTop)).toBe(center);
});

function Pager({ enabled = true }: { enabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useSwissArrowPosition(ref, enabled);
  return <><div ref={ref} data-swiss-pager /><div data-phone-dock /></>;
}

it('coalesces scroll events, measures again on resize, and cancels updates when disabled', async () => {
  let top = 200, bottom = 1200, dockTop = 731;
  vi.stubGlobal('innerHeight', 800);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { top: this.hasAttribute('data-phone-dock') ? dockTop : top, bottom } as DOMRect;
  });
  let pending: FrameRequestCallback | undefined;
  const request = vi.fn((callback: FrameRequestCallback) => { pending = callback; return 42; });
  const cancel = vi.fn();
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  await h.mount(<Pager />);
  const pager = q('[data-swiss-pager]')!;
  expect(parseFloat(pager.style.getPropertyValue('--swiss-arrow-center'))).toBe(265.5);
  top -= 300; bottom -= 300;
  window.dispatchEvent(new Event('scroll'));
  window.dispatchEvent(new Event('scroll'));
  expect(request).toHaveBeenCalledTimes(1);
  pending!(0);
  expect(parseFloat(pager.style.getPropertyValue('--swiss-arrow-center'))).toBe(465.5);
  dockTop = 631;
  window.dispatchEvent(new Event('resize'));
  pending!(0);
  expect(parseFloat(pager.style.getPropertyValue('--swiss-arrow-center'))).toBe(415.5);
  window.dispatchEvent(new Event('scroll'));
  await h.rerender(<Pager enabled={false} />);
  expect(cancel).toHaveBeenCalledWith(42);
  expect(pager.style.getPropertyValue('--swiss-arrow-center')).toBe('');
  expect(pager.hasAttribute('data-arrows-offscreen')).toBe(false);
  request.mockClear();
  await act(async () => { window.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize')); });
  expect(request).not.toHaveBeenCalled();
});
