// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectoryList, type DirectoryListHandle } from '@/app/_home/DirectoryList';
import type { PublicTournamentDirectoryV1 } from './contract/v1-directory';

const followed = vi.hoisted(() => ({ tournaments: [{ code: 'joined-cup' }] }));
vi.mock('@/app/p/[slug]/follow-store', () => ({ useFollows: () => followed }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) =>
  createElement('a', { ...props, href, 'data-next-link': '' }, children) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (code: string) => ({ code, name: '<img src=x onerror=alert(1)>', startDate: '2026-11-03', endDate: '2026-11-04', venue: '<script>場地</script>', status: 'ongoing' as const });
const result = (codes: string[] = [], nextOffset: number | null = null): PublicTournamentDirectoryV1 => ({ contractVersion: 1, timeZone: 'Asia/Taipei', tournaments: codes.map(item), nextOffset });
let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
const ref = createRef<DirectoryListHandle>();

beforeEach(() => {
  currentWhen = 'ongoing'; currentQuery = '';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  fetchMock = vi.fn().mockImplementation(async () => Response.json(result()));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
let currentWhen: 'ongoing' | 'upcoming' | 'recent' = 'ongoing';
let currentQuery = '';
const mount = () => act(async () => { root.render(createElement(DirectoryList, { ref, when: currentWhen, query: currentQuery })); });
const click = async (label: string) => {
  if (label === '即將開始' || label === '最近結束') { currentWhen = label === '即將開始' ? 'upcoming' : 'recent'; await mount(); return; }
  const button = [...container.querySelectorAll('button')].find((node) => node.textContent === label)!;
  await act(async () => { button.click(); });
};
const search = async (text: string, submit = true) => { if (submit) { currentQuery = text.trim(); await mount(); } };
const params = (index: number) => new URL(fetchMock.mock.calls[index][0], 'https://example.test').searchParams;

describe('home directory', () => {
  it('loads ongoing without credentials, submits search only on demand, and retains it across periods', async () => {
    await mount();
    expect(Object.fromEntries(params(0))).toEqual({ when: 'ongoing', q: '', limit: '20', offset: '0' });
    expect(fetchMock.mock.calls[0][1]).toEqual({ credentials: 'omit' });
    await search('台北 & q=secret+#', false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await search('台北 & q=secret+#');
    expect(params(1).get('q')).toBe('台北 & q=secret+#');
    await click('即將開始');
    expect(params(2).get('when')).toBe('upcoming');
    expect(params(2).get('includeRegistration')).toBe('1');
    expect(params(2).get('q')).toBe('台北 & q=secret+#');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('找不到符合的即將開始賽事。');
  });

  it('renders the three L-7 cards, gap dates, joined badge and corresponding links', async () => {
    currentWhen = 'upcoming';
    const upcoming = (code: string, schedulePublished: boolean, registrationOpen: boolean) => ({
      ...item(code), status: 'upcoming' as const, startDate: '2026-12-20', endDate: '2026-12-27',
      dates: ['2026-12-20', '2026-12-27'], introPath: registrationOpen ? `/p/${code}/intro` : null,
      schedulePublished, registrationOpen,
    });
    fetchMock.mockResolvedValue(Response.json({ ...result(), tournaments: [
      upcoming('draft-cup', false, true), upcoming('joined-cup', true, true), upcoming('score-cup', true, false),
    ] }));
    await mount();
    const rows = [...container.querySelectorAll('li')];
    expect(rows.map((row) => row.querySelector('a')?.getAttribute('href'))).toEqual([
      '/p/draft-cup/intro', '/p/joined-cup/intro', '/p/score-cup',
    ]);
    expect(rows.map((row) => row.querySelector('a')?.hasAttribute('data-next-link'))).toEqual([false, false, true]);
    expect(rows.map((row) => [...row.querySelectorAll('[data-status]')].map((badge) => badge.textContent))).toEqual([
      ['報名中'], ['即將開始', '報名中'], ['即將開始'],
    ]);
    expect(rows[1].textContent).toContain('12/20、12/27');
    expect(rows[1].textContent).toContain('已加入');
  });

  it.each(['ongoing', 'recent'] as const)('keeps an open registration on the normal scoreboard in %s', async (when) => {
    currentWhen = when;
    fetchMock.mockResolvedValue(Response.json({ ...result(), tournaments: [{
      ...item('joined-cup'), status: when === 'recent' ? 'finished' : 'ongoing',
      registrationOpen: true, schedulePublished: true, introPath: '/p/joined-cup/intro',
    }] }));
    await mount();
    expect(params(0).has('includeRegistration')).toBe(false);
    expect(container.querySelector('a[data-next-link]')?.getAttribute('href')).toBe('/p/joined-cup');
    expect(container.textContent).toContain(when === 'recent' ? '已結束' : '進行中');
    expect(container.textContent).toContain('已加入');
    expect(container.textContent).not.toContain('報名中');
  });

  it('renders an old 200 on the upgraded upcoming view after refreshing', async () => {
    currentWhen = 'upcoming';
    const old = { ...item('joined-cup'), status: 'upcoming' };
    fetchMock.mockResolvedValueOnce(Response.json({ ...result(), tournaments: [{
      ...old, registrationOpen: true, schedulePublished: true, introPath: '/p/joined-cup/intro',
    }] })).mockResolvedValueOnce(Response.json({ ...result(), tournaments: [old] }));
    await mount();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/p/joined-cup/intro');
    expect(container.querySelector('a[data-next-link]')).toBeNull();
    await act(async () => { await ref.current!.refresh(); });
    expect(params(1).get('includeRegistration')).toBe('1');
    expect(container.querySelector('a[data-next-link]')?.getAttribute('href')).toBe('/p/joined-cup');
    expect(container.textContent).toContain('即將開始');
    expect(container.textContent).toContain('2026/11/03–11/04');
    expect(container.textContent).toContain('已加入');
    expect(container.textContent).not.toContain('報名中');
  });

  it.each([
    ['closed', { registrationOpen: false, introPath: '/p/joined-cup/intro' }],
    ['hidden', { registrationOpen: false, introPath: null }],
    ['external destination', { introPath: 'https://example.test/p/joined-cup/intro' }],
    ['different tournament', { introPath: '/p/other-cup/intro' }],
    ['missing publication state', { schedulePublished: undefined }],
  ] as const)('uses the scoreboard link for %s', async (_reason, fields) => {
    currentWhen = 'upcoming';
    fetchMock.mockResolvedValue(Response.json({ ...result(), tournaments: [{
      ...item('joined-cup'), status: 'upcoming',
      registrationOpen: true, schedulePublished: true, introPath: '/p/joined-cup/intro',
      ...fields,
    }] }));
    await mount();
    expect(container.querySelector('a[data-next-link]')?.getAttribute('href')).toBe('/p/joined-cup');
    expect(container.textContent).toContain('即將開始');
    expect(container.textContent).not.toContain('報名中');
  });

  it.each(['ongoing', 'upcoming', 'recent'] as const)('formats dates consistently in %s', async (when) => {
    currentWhen = when;
    fetchMock.mockResolvedValue(Response.json(result(['cup'])));
    await mount();
    expect(container.querySelector('li')?.textContent).toContain('2026/11/03–11/04 · <script>場地</script>');
  });

  it('appends offset pages and retries the failed page without losing existing rows', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result(['joined-cup'], 20)))
      .mockRejectedValueOnce(new Error('private-search'))
      .mockResolvedValueOnce(Response.json(result(['other-cup'])));
    await mount();
    await click('載入更多');
    expect(params(1).get('offset')).toBe('20');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('暫時無法連線，請稍後再試。');
    expect(container.querySelector('[role="status"]')?.textContent).not.toContain('private-search');
    await click('重試');
    expect(params(2).get('offset')).toBe('20');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect([...container.querySelectorAll('button')].some((node) => node.textContent === '載入更多')).toBe(false);
  });

  it('links the whole row by code, escapes names and venues, and marks only joined entries', async () => {
    fetchMock.mockResolvedValue(Response.json(result(['joined-cup', 'other-cup'])));
    await mount();
    const rows = container.querySelectorAll('li');
    expect(rows[0].querySelector('a')?.getAttribute('href')).toBe('/p/joined-cup');
    expect(rows[1].querySelector('a')?.getAttribute('href')).toBe('/p/other-cup');
    expect(rows[0].textContent).toContain('已加入');
    expect(rows[1].textContent).not.toContain('已加入');
    expect(rows[0].textContent).toContain('進行中');
    expect(rows[0].textContent).toContain('2026/11/03–11/04');
    expect(rows[0].textContent).toContain('<script>場地</script>');
    expect(container.querySelector('img, script')).toBeNull();
  });

  it('uses fixed empty and failure messages without echoing the search or server error', async () => {
    await mount();
    expect(container.querySelector('[role="status"]')?.textContent).toBe('目前沒有進行中的賽事。');
    await search('不應回顯');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('找不到符合的進行中賽事。');
    fetchMock.mockResolvedValueOnce(new Response('不應回顯', { status: 503 }));
    await click('最近結束');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('暫時無法連線，請稍後再試。重試');
    await click('重試');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('找不到符合的最近結束賽事。');
  });

  it('refreshes from offset zero and exposes loading without a polling timer', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result(['joined-cup'], 20)))
      .mockResolvedValueOnce(Response.json(result(['other-cup'])));
    await mount();
    await click('載入更多');
    let resolve!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; }));
    let refresh!: Promise<void>;
    act(() => { refresh = ref.current!.refresh(); });
    expect(container.querySelector('[role="status"]')?.textContent).toBe('載入中…');
    expect(params(2).get('offset')).toBe('0');
    await act(async () => { resolve(Response.json(result(['fresh-cup']))); await refresh; });
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/p/fresh-cup');
  });

  it('ignores a late response after switching periods', async () => {
    let resolve!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; }))
      .mockResolvedValueOnce(Response.json(result(['upcoming-cup'])));
    await mount();
    await click('即將開始');
    await act(async () => { resolve(Response.json(result(['stale-cup']))); });
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/p/upcoming-cup');
  });

  it('keeps request encoding and safe text output in source and refreshes the entire watch scope', () => {
    const source = readFileSync('src/app/_home/DirectoryList.tsx', 'utf8');
    expect(source).toContain('new URLSearchParams');
    expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML|setInterval|updateFollows/);
    const watch = readFileSync('src/app/_home/WatchPanel.tsx', 'utf8');
    expect(watch).toContain('data-home-watch data-refresh-scope');
    expect(watch).toContain('pullScope="[data-home-watch]"');
    expect(watch).toContain('Promise.all([refreshAll(), directory.current?.refresh()])');
    expect(watch).not.toContain('home-code-hint');
    expect(watch).toContain('label="賽事分頁"');
    expect(readFileSync('src/components/SegmentFilter.tsx', 'utf8')).toContain('role="group" aria-label={label}');
    expect(watch).toContain('<DirectoryList ref=');
  });
});
