// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WatchPanel } from '@/app/_home/WatchPanel';
import { emptyFollows, type FollowState } from './follows';
import type { FollowLive } from './follow-reader';
import type { PublicTournamentV1 } from './contract/v1';
import fixture from './contract/__snapshots__/v1-fixture.json';

const store = vi.hoisted(() => ({ state: null as FollowState | null, live: {} as Record<string, FollowLive>, updates: 0 }));
vi.mock('@/app/_home/useFollowSnapshots', () => ({ useFollowSnapshots: () => ({ state: store.state, live: store.live, refreshAll: vi.fn() }) }));
vi.mock('@/app/p/[slug]/follow-store', () => ({ updateFollows: (update: (current: FollowState) => FollowState) => { store.updates++; store.state = update(store.state!); } }));
vi.mock('@/app/_home/DirectoryList', () => ({ DirectoryList: () => null }));
vi.mock('@/app/_home/OfflineSnapshotRevalidation', () => ({ OfflineSnapshotRevalidation: () => null }));
vi.mock('@/components/RefreshControl', () => ({ RefreshControl: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...props }, children) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const entry = (code: string) => ({ code, name: code, teamIds: [], addedAt: '' });
const mount = () => act(async () => { root.render(createElement(WatchPanel)); });
const click = async (text: string) => {
  const button = [...document.querySelectorAll('button')].find((node) => node.textContent === text);
  expect(button, text).toBeDefined();
  await act(async () => { button!.click(); });
};
const check = async (code: string) => act(async () => { container.querySelector<HTMLInputElement>(`[data-follow-entry="${code}"] input`)!.click(); });

beforeEach(() => {
  store.state = { ...emptyFollows(), tournaments: [entry('first-cup'), entry('second-cup')] };
  store.live = {};
  store.updates = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe('home follow editing', () => {
  it('places the selection circle outside a persistent card when entering and leaving edit mode', async () => {
    await mount();
    const card = container.querySelector('[data-follow-card="first-cup"]')!;
    await click('編輯');
    const selection = container.querySelector<HTMLInputElement>('[data-follow-entry="first-cup"] input')!;
    expect(selection).not.toBeNull();
    expect(card.contains(selection)).toBe(false);
    expect(container.querySelector('[data-follow-card="first-cup"]')).toBe(card);
    await click('完成');
    expect(container.querySelector('[data-follow-card="first-cup"]')).toBe(card);
  });
  it('enters editing with native checkboxes and no links; card clicks and checkbox clicks toggle once', async () => {
    await mount();
    expect(container.querySelectorAll('[data-follow-card] a')).toHaveLength(2);
    await click('編輯');
    expect(container.querySelectorAll('input[type="checkbox"]:not(:disabled)')).toHaveLength(2);
    expect(container.querySelectorAll('[data-follow-card] a')).toHaveLength(0);
    expect([...container.querySelectorAll('button')].find((b) => b.textContent === '移除（0）')?.disabled).toBe(true);
    await act(async () => { container.querySelector<HTMLElement>('[data-follow-card="first-cup"] h3')!.click(); });
    expect(container.querySelector<HTMLInputElement>('[data-follow-entry="first-cup"] input')!.checked).toBe(true);
    await check('first-cup');
    expect(container.querySelector<HTMLInputElement>('[data-follow-entry="first-cup"] input')!.checked).toBe(false);
    await click('完成');
    await click('編輯');
    expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  });

  it('confirms two selections in one update against current state, retaining a concurrent addition', async () => {
    await mount();
    await click('編輯');
    await check('first-cup');
    await check('second-cup');
    await click('移除（2）');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('移除 2 場賽事？');
    store.state = { ...store.state!, tournaments: [...store.state!.tournaments, entry('third-cup')] };
    await click('移除');
    expect(store.updates).toBe(1);
    expect(store.state!.tournaments.map((t) => t.code)).toEqual(['third-cup']);
    await mount();
    expect(container.querySelectorAll('input[type="checkbox"]:not(:disabled)')).toHaveLength(0);
    expect(container.textContent).toContain('編輯');
  });

  it('cancels without removing and exits editing after all entries are removed', async () => {
    await mount();
    await click('編輯');
    await check('first-cup');
    await check('second-cup');
    await click('移除（2）');
    await click('取消');
    expect(store.updates).toBe(0);
    expect(store.state!.tournaments).toHaveLength(2);
    await click('移除（2）');
    await click('移除');
    await mount();
    expect(store.state!.tournaments).toHaveLength(0);
    await click('追蹤中');
    expect(container.textContent).toContain('還沒有加入賽事。');
    expect(container.textContent).not.toMatch(/編輯|完成|移除（/);
  });

  it('prunes vanished selections and leaves editing when another tab removes everything', async () => {
    await mount();
    await click('編輯');
    await check('first-cup');
    store.state = { ...store.state!, tournaments: [entry('second-cup')] };
    await mount();
    expect(container.textContent).toContain('移除（0）');
    store.state = { ...store.state!, tournaments: [entry('first-cup'), entry('second-cup')] };
    await mount();
    expect(container.querySelector<HTMLInputElement>('[data-follow-entry="first-cup"] input')!.checked).toBe(false);
    store.state = { ...store.state!, tournaments: [] };
    await mount();
    store.state = { ...store.state!, tournaments: [entry('first-cup')] };
    await mount();
    expect(container.textContent).toContain('編輯');
    expect(container.querySelector('input[type="checkbox"]:not(:disabled)')).toBeNull();
  });

  it('keeps the 404 removal only outside editing', async () => {
    store.live['first-cup'] = { status: 'not_found' };
    await mount();
    expect(container.textContent).toContain('這場賽事已取消公開或代碼已失效，無法顯示賽況。');
    expect([...container.querySelectorAll('button')].filter((b) => b.textContent === '移除')).toHaveLength(1);
    await click('編輯');
    const remove = [...container.querySelectorAll('button')].find((b) => b.textContent === '移除')!;
    expect(remove.hasAttribute('inert')).toBe(true);
    expect(remove.style.visibility).toBe('hidden');
    await click('完成');
    await click('移除');
    expect(store.state!.tournaments.map((t) => t.code)).toEqual(['second-cup']);
  });

  it('shows no navigation arrow or link on a withdrawn card while keeping other cards navigable', async () => {
    store.live['first-cup'] = { status: 'not_found' };
    store.live['second-cup'] = { status: 'ok', snapshot: structuredClone(fixture) as PublicTournamentV1 };
    await mount();
    const withdrawn = container.querySelector('[data-follow-card="first-cup"]')!;
    const available = container.querySelector('[data-follow-card="second-cup"]')!;
    expect(withdrawn.textContent).not.toContain('›');
    expect(withdrawn.querySelector('a')).toBeNull();
    expect(withdrawn.querySelector('[role="status"]')?.textContent).toContain('這場賽事已取消公開或代碼已失效');
    expect(available.querySelector('svg')).not.toBeNull();
    expect(available.querySelector('a')?.getAttribute('href')).toBe('/p/second-cup');
    await click('編輯');
    expect(container.querySelectorAll('[data-follow-card] a')).toHaveLength(0);
    expect(container.querySelector('[data-follow-card="second-cup"] [data-edit-accessory]')?.hasAttribute('inert')).toBe(true);
  });

  it('renders metadata as text, stale teams with clearing, and fixed problem states', async () => {
    const s = structuredClone(fixture) as PublicTournamentV1;
    s.schedule.days[0].date = '<img src=x>';
    s.tournament.venue = '<script>場地</script>';
    s.readAt = '2026-11-03T01:05:00Z';
    store.state!.tournaments[0].teamIds = ['11111111-1111-4111-8111-111111111111'];
    store.live['first-cup'] = { status: 'ok', snapshot: s, stale: true };
    store.live['second-cup'] = { status: 'unavailable' };
    await mount();
    expect(container.textContent).toContain('<img src=x>');
    expect(container.textContent).toContain('<script>場地</script>');
    expect(container.querySelector('img, script')).toBeNull();
    expect(container.textContent).toContain('離線，資料更新於 09:05');
    expect(container.textContent).toContain('暫時無法連線，請稍後再試。');
    expect(container.textContent).toContain('有 1 支追蹤的隊伍已不在名單中');
    await click('清除');
    expect(store.state!.tournaments[0].teamIds).toEqual([]);
    for (const path of ['src/lib/public/home-card.ts', 'src/app/_home/FollowList.tsx', 'src/app/_home/WatchPanel.tsx']) {
      expect(readFileSync(path, 'utf8')).not.toContain('dangerouslySetInnerHTML');
    }
  });
});
