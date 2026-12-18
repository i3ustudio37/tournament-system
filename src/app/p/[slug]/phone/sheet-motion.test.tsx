// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { BottomSheet } from './BottomSheet';
import { harness, q, press } from './bracket/test-utils';
const h = harness();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(h.cleanup);
function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: x, clientY: y, button: 0, pointerType: 'mouse' });
  target.dispatchEvent(event);
}
it('retains a closing sheet until its own reverse animation ends', async () => {
  const close = vi.fn();
  await h.mount(<BottomSheet title="測試" onClose={close}>內容</BottomSheet>);
  await press(q('dialog button'));
  expect(close).toHaveBeenCalledOnce();
});
it('drags at the top, fades its scrim, springs back, and dismisses past a third', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const close = vi.fn();
  await h.mount(<BottomSheet title="測試" onClose={close}><div data-content>內容</div></BottomSheet>);
  const panel = q('[data-sheet-panel]')!;
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ height: 300 } as DOMRect);
  const content = q('[data-content]')!;
  let scroll = 30;
  Object.defineProperties(content, { scrollTop: { get: () => scroll }, scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
  await act(async () => { pointer(content, 'pointerdown', 10, 20); pointer(window, 'pointermove', 10, 100); });
  expect(panel.style.getPropertyValue('--sheet-drag')).toBe('');
  scroll = 0;
  await act(async () => pointer(window, 'pointermove', 10, 120));
  expect(panel.style.getPropertyValue('--sheet-drag')).toBe(`${20}px`);
  expect(Number(q('[data-sheet-host]')!.style.getPropertyValue('--sheet-scrim'))).toBeCloseTo(.9333);
  await act(async () => window.dispatchEvent(new Event('touchcancel')));
  // Release after a pause removes flick velocity; a short distance restores.
  vi.spyOn(performance, 'now').mockReturnValue(5000);
  await act(async () => pointer(window, 'pointerup', 10, 120));
  expect(panel.style.getPropertyValue('--sheet-drag')).toBe(`${0}px`);
  await act(async () => { pointer(content, 'pointerdown', 10, 20); pointer(window, 'pointermove', 10, 140); pointer(window, 'pointerup', 10, 140); });
  expect(q('[data-sheet-host]')!.hasAttribute('data-leaving')).toBe(true);
  expect(close).not.toHaveBeenCalled();
  await act(async () => panel.dispatchEvent(new Event('animationend', { bubbles: true })));
  expect(close).toHaveBeenCalledOnce();
});
