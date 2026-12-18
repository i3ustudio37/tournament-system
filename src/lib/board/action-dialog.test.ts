// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoardActionDialog } from '@/app/(board)/board/[id]/BoardActionDialog';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function mount(tag: string, type?: string) {
  const close = vi.fn(), confirm = vi.fn();
  await act(async () => root.render(createElement(BoardActionDialog, {
    open: true, title: '整隊退賽', onClose: close,
    footer: createElement('button', { onClick: confirm }, '確定'),
  }, createElement(tag, { ...(type ? { type } : {}), ...(tag === 'div' ? { contentEditable: true } : {}), 'data-control': true }))));
  const control = host.querySelector<HTMLElement>('[data-control]')!;
  control.focus();
  return { control, close, confirm };
}
async function key(control: HTMLElement, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => control.dispatchEvent(event));
  return event;
}
it.each(['checkbox', 'radio'])('blocks Enter from %s while preserving Escape and Space', async (type) => {
  const { control, close, confirm } = await mount('input', type);
  expect((await key(control, 'Enter')).defaultPrevented).toBe(true);
  expect((await key(control, ' ')).defaultPrevented).toBe(false);
  expect(confirm).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
  await act(async () => control.click());
  expect((control as HTMLInputElement).checked).toBe(true);
  expect((await key(control, 'Escape')).defaultPrevented).toBe(true);
  expect(close).toHaveBeenCalledOnce(); expect(confirm).not.toHaveBeenCalled();
});
it.each(['input', 'textarea', 'select', 'div'])('keeps Escape and Enter guarded while editing %s', async (tag) => {
  const { control, close, confirm } = await mount(tag);
  expect((await key(control, 'Escape')).defaultPrevented).toBe(false);
  expect((await key(control, 'Enter')).defaultPrevented).toBe(false);
  expect(close).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
});

it.each(['checkbox', 'radio'])('leaves composing Enter on %s alone', async (type) => {
  const { control, close, confirm } = await mount('input', type);
  const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  await act(async () => control.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(close).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
});

it('forwards compact switches and disables the close button while pending', async () => {
  const close = vi.fn();
  const renderDialog = (pending: boolean, closeDisabled?: boolean) => act(async () => root.render(createElement(BoardActionDialog, {
    open: true, title: '抽下一輪', onClose: close, pending, compactClose: true, footerCompact: true, closeLabel: '關閉', closeDisabled,
    footer: createElement('button', { type: 'button', disabled: pending }, '抽下一輪'),
  })));
  await renderDialog(false);
  const closeButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!;
  expect(parseInt(closeButton().style.width, 10)).toBe(28);
  expect(parseInt(closeButton().style.height, 10)).toBe(28);
  expect(closeButton().querySelector('svg')?.getAttribute('width')).toBe('20');
  expect(closeButton().disabled).toBe(false);
  expect(host.querySelector('[data-footer-compact]')).not.toBeNull();
  await renderDialog(true);
  expect(closeButton().disabled).toBe(true);
  await act(async () => closeButton().click());
  expect(close).not.toHaveBeenCalled();
  await renderDialog(false, true);
  expect(closeButton().disabled).toBe(true);
  await renderDialog(false, false);
  expect(closeButton().disabled).toBe(false);
  await act(async () => closeButton().click());
  expect(close).toHaveBeenCalledOnce();
});
