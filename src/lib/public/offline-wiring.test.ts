import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixtures from './offline-fixtures.json';

// 沿用 node 環境與 server render；收集掛載 effects，明確執行 client 接線。
const client = vi.hoisted(() => ({
  pathname: '/p/offline-cup', refresh: vi.fn(),
  effects: [] as { run: () => void | (() => void); deps?: readonly unknown[] }[],
  subscribe: null as null | ((status: string) => void),
}));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => { client.effects.push({ run, deps }); },
}));
vi.mock('next/navigation', () => ({ usePathname: () => client.pathname, useRouter: () => ({ refresh: client.refresh }) }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => {
  const channel = {
    on: () => channel,
    subscribe: (callback: (status: string) => void) => { client.subscribe = callback; return channel; },
  };
  return { channel: () => channel, removeChannel: vi.fn() };
} }));
vi.mock('./offline-snapshots', () => ({ saveSnapshot: vi.fn(), purgeSnapshot: vi.fn() }));
vi.mock('./offline-revalidation', () => ({ revalidateOfflineSnapshots: vi.fn() }));

import { purgeSnapshot, saveSnapshot } from './offline-snapshots';
import { revalidateOfflineSnapshots } from './offline-revalidation';
import { BoardOfflineSnapshot, NotFoundOfflineSnapshot, PurgeOfflineSnapshot } from '@/app/p/[slug]/OfflineSnapshot';
import { LiveStatus } from '@/app/p/[slug]/LiveStatus';
import { OfflineSnapshotRevalidation } from '@/app/_home/OfflineSnapshotRevalidation';

beforeEach(() => {
  vi.resetAllMocks();
  client.effects = [];
  client.pathname = '/p/offline-cup';
  client.subscribe = null;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function mountEffects() {
  return client.effects.map(({ run }) => run()).filter((cleanup): cleanup is () => void => typeof cleanup === 'function');
}
const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8');

describe('S2 public board snapshot client', () => {
  it.each([200, 404])('background fetch handles %i on mount', async (status) => {
    const fetch = vi.fn().mockResolvedValue(status === 200 ? Response.json(fixtures.normal.snapshot) : new Response(null, { status }));
    vi.stubGlobal('fetch', fetch);
    expect(renderToStaticMarkup(createElement(BoardOfflineSnapshot, { code: 'offline-cup', readAt: fixtures.now }))).toBe('');
    expect(fetch).not.toHaveBeenCalled();
    mountEffects();
    await vi.waitFor(() => expect(status === 200 ? saveSnapshot : purgeSnapshot).toHaveBeenCalledTimes(1));
    expect(fetch).toHaveBeenCalledWith('/api/public/v1/tournaments/offline-cup', { credentials: 'omit', cache: 'no-store' });
  });

  it('fetches again for the new readAt delivered by a successful board refresh', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json(fixtures.normal.snapshot));
    vi.stubGlobal('fetch', fetch);
    renderToStaticMarkup(createElement(BoardOfflineSnapshot, { code: 'offline-cup', readAt: fixtures.now }));
    expect(client.effects[0].deps).toEqual(['offline-cup', fixtures.now]);
    mountEffects();
    await vi.waitFor(() => expect(saveSnapshot).toHaveBeenCalledTimes(1));
    client.effects = [];
    const nextReadAt = '2026-10-14T04:01:00.000Z';
    renderToStaticMarkup(createElement(BoardOfflineSnapshot, { code: 'offline-cup', readAt: nextReadAt }));
    expect(client.effects[0].deps).toEqual(['offline-cup', nextReadAt]);
    mountEffects();
    await vi.waitFor(() => expect(saveSnapshot).toHaveBeenCalledTimes(2));
  });

  it('is wired with the public slug and readAt, excluding organizer previews', () => {
    expect(source('../../app/p/[slug]/PublicBoard.tsx')).toContain('{!preview && !unpublished && <BoardOfflineSnapshot code={tournament.publicSlug} readAt={board.readAt} />}');
  });
});

describe('S2 withdrawal client mounts', () => {
  it('purges rules mode immediately without fetching', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    renderToStaticMarkup(createElement(PurgeOfflineSnapshot, { code: 'offline-cup' }));
    mountEffects();
    expect(purgeSnapshot).toHaveBeenCalledExactlyOnceWith('offline-cup');
    expect(fetch).not.toHaveBeenCalled();
    expect(source('../../app/p/[slug]/page.tsx')).toContain('<PurgeOfflineSnapshot code={slug} /><PublicRulesMode');
  });

  it.each(['/p/offline-cup', '/p/OFFLINE-CUP', '/p/offline-cup/'])('purges the valid not-found path %s on mount', (pathname) => {
    client.pathname = pathname;
    renderToStaticMarkup(createElement(NotFoundOfflineSnapshot));
    mountEffects();
    expect(purgeSnapshot).toHaveBeenCalledExactlyOnceWith('offline-cup');
    expect(source('../../app/p/[slug]/not-found.tsx')).toContain('<NotFoundOfflineSnapshot />');
  });

  it.each(['/p/short', '/p/bad_code', '/p/%3Cscript%3E', `/p/${'a'.repeat(65)}`, '/t/offline-cup', '/'])('does not purge invalid or unrelated path %s', (pathname) => {
    client.pathname = pathname;
    renderToStaticMarkup(createElement(NotFoundOfflineSnapshot));
    mountEffects();
    expect(purgeSnapshot).not.toHaveBeenCalled();
  });
});

describe('S2 LiveStatus HEAD withdrawal', () => {
  it('waits for HEAD 404 purge before router.refresh()', async () => {
    vi.useFakeTimers();
    const win = Object.assign(new EventTarget(), { location: { pathname: '/p/offline-cup', search: '?view=schedule' } });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    let completePurge!: () => void;
    vi.mocked(purgeSnapshot).mockImplementation(() => new Promise<void>((done) => { completePurge = done; }));
    renderToStaticMarkup(createElement(LiveStatus, { code: 'offline-cup', readAt: fixtures.now, active: false }));
    const cleanups = mountEffects();
    client.subscribe?.('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(400);
    expect(purgeSnapshot).toHaveBeenCalledExactlyOnceWith('offline-cup');
    expect(client.refresh).not.toHaveBeenCalled();
    completePurge();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.refresh).toHaveBeenCalledTimes(1);
    cleanups.forEach((cleanup) => cleanup());
  });
});

describe('S2 homepage online revalidation mount', () => {
  it('revalidates on mount and online, removing the listener at unmount', () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    renderToStaticMarkup(createElement(OfflineSnapshotRevalidation));
    const cleanups = mountEffects();
    expect(revalidateOfflineSnapshots).toHaveBeenCalledTimes(1);
    win.dispatchEvent(new Event('online'));
    expect(revalidateOfflineSnapshots).toHaveBeenCalledTimes(2);
    cleanups.forEach((cleanup) => cleanup());
    win.dispatchEvent(new Event('online'));
    expect(revalidateOfflineSnapshots).toHaveBeenCalledTimes(2);
    expect(source('../../app/_home/WatchPanel.tsx')).toContain('<OfflineSnapshotRevalidation />');
  });
});
