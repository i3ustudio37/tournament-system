// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { useDelayedFlag } from './use-delayed-flag';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
function Harness({ flag }: { flag: boolean }) { return createElement('span', null, String(useDelayedFlag(flag, { delay: 150, min: 300 }))); }
const render = async (flag: boolean) => act(async () => root.render(createElement(Harness, { flag })));
const advance = async (ms: number) => act(async () => vi.advanceTimersByTime(ms));
beforeEach(() => { vi.useFakeTimers(); host = document.createElement('div'); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });
it('does not show requests shorter than 150ms', async () => {
  await render(true); await advance(149); expect(host.textContent).toBe('false');
  await render(false); await advance(500); expect(host.textContent).toBe('false');
});
it('shows at 150ms and stays visible for at least 300ms', async () => {
  await render(true); await advance(150); expect(host.textContent).toBe('true');
  await advance(20); await render(false); await advance(279); expect(host.textContent).toBe('true');
  await advance(1); expect(host.textContent).toBe('false');
});
it('cancels obsolete show/hide timers across consecutive requests', async () => {
  await render(true); await advance(100); await render(false); await advance(20);
  await render(true); await advance(149); expect(host.textContent).toBe('false');
  await advance(1); await render(false); await advance(100); await render(true);
  await advance(300); expect(host.textContent).toBe('true');
  await render(false); await advance(0); expect(host.textContent).toBe('false');
  await render(true); await advance(149); expect(host.textContent).toBe('false');
  await advance(1); expect(host.textContent).toBe('true');
});
it('cleans timers up on unmount', async () => {
  await render(true); await act(async () => root.render(null)); expect(vi.getTimerCount()).toBe(0);
});
