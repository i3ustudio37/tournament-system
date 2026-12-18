// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AnnouncementItem } from '@participant/push/announcements';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item: AnnouncementItem = {
  id: 'a',
  body: '最新公告',
  createdAt: '2026-10-30T02:00:00Z',
  timeLabel: '2026/10/30 10:00',
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function mount(node: ReactNode) {
  if (!root) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => { root!.render(node); });
}

async function unmount() {
  await act(async () => { root?.unmount(); });
  container?.remove();
  root = undefined;
  container = undefined;
}

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.resetModules();
});

const button = (label: string) => container?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const open = () => button('查看公告');
const close = () => button('關閉公告');

it('persists dismissal after reload and scopes it by tournament code and announcement ID', async () => {
  const { NowAnnouncement } = await import('./NowAnnouncement');
  const onOpen = vi.fn();
  await mount(<NowAnnouncement code="x" item={item} onOpen={onOpen} />);
  expect(close()?.parentElement).toBe(open()?.parentElement);
  await act(async () => { open()!.click(); });
  expect(onOpen).toHaveBeenCalledTimes(1);
  await act(async () => { close()!.click(); });
  expect(open()).toBeNull();
  expect(onOpen).toHaveBeenCalledTimes(1);

  await unmount();
  vi.resetModules();
  const { NowAnnouncement: ReloadedAnnouncement } = await import('./NowAnnouncement');
  await mount(<ReloadedAnnouncement code="x" item={item} onOpen={onOpen} />);
  expect(open()).toBeNull();
  await mount(<ReloadedAnnouncement code="y" item={item} onOpen={onOpen} />);
  expect(open()).not.toBeNull();
  await mount(<ReloadedAnnouncement code="x" item={item} onOpen={onOpen} />);
  expect(open()).toBeNull();
  const newer = { ...item, id: 'newer', body: '新公告', createdAt: '2026-10-30T02:01:00Z', timeLabel: '2026/10/30 10:01' };
  await mount(<ReloadedAnnouncement code="x" item={newer} onOpen={onOpen} />);
  expect(open()?.textContent).toBe('公告 · 10:01新公告');
});

it('keeps dismissal in memory when localStorage reads and writes throw', async () => {
  const { NowAnnouncement } = await import('./NowAnnouncement');
  const unavailable = () => { throw new Error('storage unavailable'); };
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(unavailable);
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(unavailable);
  const onOpen = vi.fn();
  await mount(<NowAnnouncement code="x" item={item} onOpen={onOpen} />);
  expect(read).toHaveBeenCalled();
  expect(open()).not.toBeNull();
  await act(async () => { close()!.click(); });
  expect(write).toHaveBeenCalled();
  expect(open()).toBeNull();

  await unmount();
  await mount(<NowAnnouncement code="x" item={item} onOpen={onOpen} />);
  expect(open()).toBeNull();
  await unmount();
  vi.restoreAllMocks();
  vi.resetModules();
  const { NowAnnouncement: ReloadedAnnouncement } = await import('./NowAnnouncement');
  await mount(<ReloadedAnnouncement code="x" item={item} onOpen={onOpen} />);
  expect(open()).not.toBeNull();
});
