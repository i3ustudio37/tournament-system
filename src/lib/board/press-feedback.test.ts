// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Button, IconButton } from '@/ds';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
beforeEach(() => { host = document.createElement('div'); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); });
for (const [name, element] of [
  ['Button', createElement(Button, { 'aria-label': 'test' })],
  ['IconButton', createElement(IconButton, { 'aria-label': 'test' })],
] as const) {
  it(`${name} responds on pointerdown and resets on release, cancel and leave`, async () => {
    await act(async () => root.render(element));
    const button = host.querySelector('button')!;
    for (const end of ['pointerup', 'pointercancel', 'pointerout']) {
      await act(async () => button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
      expect(button.dataset.pressed).toBe('true');
      await act(async () => button.dispatchEvent(new MouseEvent(end, { bubbles: true })));
      expect(button.dataset.pressed).toBeUndefined();
    }
  });
}
it('preserves button text, click behavior and loading lock', async () => {
  const click = vi.fn();
  await act(async () => root.render(createElement(Button, { onClick: click }, '儲存')));
  await act(async () => host.querySelector('button')!.click()); expect(click).toHaveBeenCalledOnce();
  await act(async () => root.render(createElement(Button, { onClick: click, loading: true }, '儲存')));
  const button = host.querySelector('button')!;
  expect(button.textContent).toBe('儲存'); expect(button.disabled).toBe(true); expect(button.getAttribute('aria-busy')).toBe('true');
  await act(async () => button.click()); expect(click).toHaveBeenCalledOnce();
});
