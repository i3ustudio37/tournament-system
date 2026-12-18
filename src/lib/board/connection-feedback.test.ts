// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { ConnectionStatus } from '@/app/(board)/board/[id]/ConnectionStatus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
const render = async (offline: boolean, time = '10:42') => act(async () => root.render(createElement(ConnectionStatus, { offline, time })));
beforeEach(() => { vi.useFakeTimers(); host = document.createElement('div'); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });
it('crossfades connection changes and removes old text after 120ms', async () => {
  await render(false); await render(true);
  expect(host.querySelector('span[aria-hidden=true]')?.textContent).toBe('已連線');
  expect(host.querySelector('[aria-live]')?.textContent).toContain('離線・資料停在 10:42');
  await act(async () => vi.advanceTimersByTime(120)); expect(host.querySelector('span[aria-hidden=true]')).toBeNull();
  await render(false); await act(async () => vi.advanceTimersByTime(120)); expect(host.textContent).toBe('已連線');
});
it('does not restart feedback for connected polling timestamps and clears timers', async () => {
  await render(false); await render(false, '10:43'); expect(host.querySelector('span[aria-hidden=true]')).toBeNull();
  await render(true); await render(false); await act(async () => root.render(null)); expect(vi.getTimerCount()).toBe(0);
});
