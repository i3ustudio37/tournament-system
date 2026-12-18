// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhoneTabLoading, type TabLoad } from './PhoneTabLoading';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
const overlay = () => host.querySelector('[data-phone-tab-loader]')!;
const caption = () => overlay().querySelector('[role="status"] > :last-child')?.textContent;

async function render(request: TabLoad | null, pending: boolean) {
  await act(async () => root?.render(<PhoneTabLoading request={request} pending={pending} />));
}

async function tick(ms: number) {
  await act(async () => vi.advanceTimersByTime(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
  vi.useRealTimers();
});

it('starts at zero, ticks every tenth and restarts without replacing the overlay', async () => {
  await render(null, false);
  const layer = overlay();
  expect(layer.hasAttribute('data-pending')).toBe(false);

  await render({ startedAt: performance.now() }, true);
  expect(layer.hasAttribute('data-pending')).toBe(true);
  expect(caption()).toBe('載入中… 0.0 s');
  await tick(99);
  expect(caption()).toBe('載入中… 0.0 s');
  await tick(1);
  expect(caption()).toBe('載入中… 0.1 s');
  await tick(100);
  expect(caption()).toBe('載入中… 0.2 s');

  const next = { startedAt: performance.now() };
  await render(next, true);
  expect(overlay()).toBe(layer);
  expect(layer.hasAttribute('data-pending')).toBe(true);
  expect(caption()).toBe('載入中… 0.0 s');
  await tick(100);
  expect(caption()).toBe('載入中… 0.1 s');

  await render(next, false);
  expect(layer.hasAttribute('data-pending')).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  await tick(500);
  expect(caption()).toBe('載入中… 0.1 s');
});

it('clears a pending timer when unmounted', async () => {
  await render({ startedAt: performance.now() }, true);
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => root?.unmount());
  root = undefined;
  expect(vi.getTimerCount()).toBe(0);
});
