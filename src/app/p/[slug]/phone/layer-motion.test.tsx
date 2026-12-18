// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhoneLayer } from './PhoneLayer';

vi.mock('./PhoneChrome', () => ({ usePhoneOverlay: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function touch(layer: HTMLElement, type: string, x: number, time: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    touches: { value: [{ clientX: x, clientY: 30 }] },
    changedTouches: { value: [{ clientX: x, clientY: 30 }] },
    timeStamp: { value: time },
  });
  await act(async () => { layer.dispatchEvent(event); });
}
it('finishes a reduced-motion swipe back synchronously without transitionend or transform transition', async () => {
  const back = vi.fn();
  await act(async () => root.render(<PhoneLayer open title="Test" onBack={back}>Content</PhoneLayer>));
  const layer = container.querySelector<HTMLElement>('[data-phone-layer]')!;
  const transition = vi.spyOn(layer.style, 'transition', 'set');
  await touch(layer, 'touchstart', 10, 100);
  await touch(layer, 'touchmove', 400, 1000);
  await touch(layer, 'touchend', 400, 1100);
  expect(back).toHaveBeenCalledTimes(1);
  expect(layer.style.transform).toBe('translateX(100%)');
  expect(transition.mock.calls.flat().some(value => value.includes('transform'))).toBe(false);
  await act(async () => { layer.dispatchEvent(new Event('transitionend')); });
  expect(back).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<PhoneLayer open={false} title="Test" onBack={back}>Content</PhoneLayer>));
  expect(container.querySelector('[data-phone-layer]')).toBeNull();
});
it.each(['touchend', 'touchcancel'])('restores a cancelled reduced-motion swipe synchronously on %s', async type => {
  const back = vi.fn();
  await act(async () => root.render(<PhoneLayer open title="Test" onBack={back}>Content</PhoneLayer>));
  const layer = container.querySelector<HTMLElement>('[data-phone-layer]')!;
  await touch(layer, 'touchstart', 10, 100);
  await touch(layer, 'touchmove', 50, 1000);
  // eslint-disable-next-line no-restricted-syntax -- Asserts the actual touch displacement.
  expect(layer.style.transform).toBe('translateX(40px)');
  expect(layer.style.animation).toBe('none');
  await touch(layer, type, 50, 1100);
  expect(back).not.toHaveBeenCalled();
  expect(layer.style.transform).toBe('');
  expect(layer.style.animation).toBe('');
  expect(layer.style.transition).toBe('');
});
