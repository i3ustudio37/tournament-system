// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { WatchPanel } from '@/app/_home/WatchPanel';
import type { FollowState } from './follows';
import type { FollowLive } from './follow-reader';
import fixture from './contract/__snapshots__/v1-fixture.json';
import type { PublicTournamentV1 } from './contract/v1';
const store = vi.hoisted(() => ({ state: { tournaments: [] } as unknown as FollowState, live: {} as Record<string, FollowLive> }));
vi.mock('@/app/_home/useFollowSnapshots', () => ({ useFollowSnapshots: () => ({ ...store, refreshAll: vi.fn() }) }));
vi.mock('@/app/p/[slug]/follow-store', () => ({ useFollows: () => store.state, updateFollows: vi.fn() }));
vi.mock('@/app/_home/OfflineSnapshotRevalidation', () => ({ OfflineSnapshotRevalidation: () => null }));
vi.mock('@/components/RefreshControl', () => ({ RefreshControl: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...props }, children) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
let fetcher: ReturnType<typeof vi.fn>;
const mount = async (signedIn = false) => act(async () => { root.render(createElement(WatchPanel, { signedIn })); });
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
const openSearch = () => act(async () => container.querySelector<HTMLButtonElement>('[aria-label="搜尋賽事"]')!.click());
const input = (value: string) => act(async () => {
  const node = container.querySelector('input[type="search"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
  node.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = () => act(async () => container.querySelector('input[type="search"]')!.closest('form')!.requestSubmit());
const queries = () => fetcher.mock.calls.map(([url]) => new URL(url, 'https://example.test').searchParams);
beforeEach(() => {
  store.state = { schemaVersion: 1, legacyMigrated: true, tournaments: [] }; store.live = {};
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  fetcher = vi.fn(async () => Response.json({ tournaments: [], nextOffset: null })); vi.stubGlobal('fetch', fetcher);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('defaults to ongoing without follows and exposes four pressed states', async () => {
  await mount(); expect(button('進行中').getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelectorAll('[aria-pressed="false"]')).toHaveLength(3);
  await click('追蹤中'); expect(container.textContent).toContain('還沒有加入賽事。'); expect(button('編輯')).toBeUndefined();
});
it('defaults to follows after storage hydration and filters names and venues locally', async () => {
  await mount();
  store.state = { ...store.state, tournaments: [{ code: 'summer-cup', name: '夏季', teamIds: [], addedAt: '' }, { code: 'winter-cup', name: '冬季', teamIds: [], addedAt: '' }] };
  const snapshot = structuredClone(fixture) as PublicTournamentV1; snapshot.tournament.venue = '高雄'; snapshot.tournament.name = '夏季';
  store.live = { 'summer-cup': { status: 'ok', snapshot } };
  await mount(); expect(button('追蹤中').getAttribute('aria-pressed')).toBe('true'); expect(button('編輯')).toBeDefined();
  const count = fetcher.mock.calls.length;
  await openSearch(); await input('高雄'); await submit();
  expect(container.querySelectorAll('[data-follow-card]')).toHaveLength(1); expect(fetcher).toHaveBeenCalledTimes(count);
  await input('冬季'); expect(container.querySelector('[data-follow-card="winter-cup"]')).not.toBeNull();
  await click('取消'); expect(container.querySelectorAll('[data-follow-card]')).toHaveLength(2);
  await click('即將開始'); expect(button('編輯')).toBeUndefined(); expect(queries().at(-1)?.get('q')).toBe('');
});
it('submits q only for the active directory tab, clears on switch and cancel', async () => {
  await mount(true); expect(container.textContent).not.toContain('主辦方登入');
  await openSearch(); expect(container.querySelector('input[type="search"]')?.getAttribute('maxlength')).toBe('100');
  await input('滾球'); expect(fetcher).toHaveBeenCalledTimes(1); await submit(); expect(queries().at(-1)?.get('q')).toBe('滾球');
  await click('即將開始'); expect(queries().at(-1)?.get('when')).toBe('upcoming'); expect(queries().at(-1)?.get('q')).toBe('');
  await input('台北'); await submit(); await click('取消'); expect(queries().at(-1)?.get('q')).toBe(''); expect(container.querySelector('input[type="search"]')).toBeNull();
  await openSearch(); expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('');
});
