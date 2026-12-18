import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureRulesJson } from '@/lib/public/contract-fixture';
import type { PublicBoard } from '@/lib/public/read';
import type { PublicRules } from '@/lib/public/rules';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/public', () => ({ createPublicClient: () => ({ rpc }) }));
vi.mock('../../_viewer/ViewerFrame', () => ({ ViewerFrame: ({ children }: { children: ReactNode }) => children }));
vi.mock('./OfflineSnapshot', () => ({ PurgeOfflineSnapshot: () => null }));
vi.mock('./PublicBoard', () => ({
  PublicBoard: ({ board, introPath }: { board: PublicBoard; introPath: string | null }) =>
    <main>{board.tournament.name}{introPath && <a href={introPath}>賽事介紹</a>}</main>,
}));
vi.mock('./PublicRulesMode', () => ({
  PublicRulesMode: ({ rules, introPath }: { rules: PublicRules; introPath: string | null }) =>
    <main>{rules.name}{introPath && <a href={introPath}>賽事介紹</a>}</main>,
}));

import PublicBoardPage from './page';

const slug = 'starfield-cup';
const tournament = { id: 't1', name: '比分正文', public_slug: slug, venue: null };
const board = {
  teams: [], stages: [], stage_entries: [], matches: [], divisions: [], event_days: [], courts: [],
  tie_resolutions: [], advancement_overrides: [], award_settings: [],
};
const rules = { ...fixtureRulesJson(), tournament: { code: slug, name: '規程正文', venue: null, units: {} } };
const intro = {
  code: slug, name: '星芽盃', venue: null, dates: [], divisionNames: [], units: {},
  rulesPublic: true, schedulePublished: true, hideAt: null, indexable: true,
  registration: {
    opensAt: null, opensImmediately: false, closesAt: null, url: null, entryFee: null,
    contacts: [], phase: 'none', open: false,
  },
};
const branches = [
  { label: '比分', publishedTournament: tournament, publicRules: null, body: tournament.name },
  { label: '規程', publishedTournament: null, publicRules: rules, body: rules.tournament.name },
];
const TOURNAMENT_RPC = 'get_public_tournament_v1';
const ANNOUNCEMENTS_RPC = 'public_announcements_v1';
const INTRO_RPC = 'get_public_tournament_intro_v1';
type RpcReply = { data: unknown; error?: unknown; delay?: number | 'pending' };

function mockRpcReplies(overrides: Record<string, RpcReply> = {}, defaultDelay = 0) {
  const replies: Record<string, RpcReply> = {
    [TOURNAMENT_RPC]: { data: tournament },
    get_public_board_v1: { data: board },
    get_public_rules_v1: { data: null },
    [ANNOUNCEMENTS_RPC]: { data: [] },
    [INTRO_RPC]: { data: intro },
    ...overrides,
  };
  const starts = new Map<string, number>();
  const signals = new Map<string, AbortSignal>();

  rpc.mockImplementation((name: string) => {
    const { data, error = null, delay = defaultDelay } = replies[name];
    starts.set(name, performance.now());
    const response = { data, error };

    function read(signal?: AbortSignal) {
      if (delay === 0) return Promise.resolve(response);

      return new Promise<typeof response>((resolve, reject) => {
        const timer = delay === 'pending' ? undefined : setTimeout(() => resolve(response), delay);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(signal.reason);
        }, { once: true });
      });
    }

    return {
      maybeSingle: () => read(),
      then(resolve: (value: typeof response) => unknown, reject: (reason: unknown) => unknown) {
        return read().then(resolve, reject);
      },
      abortSignal(signal: AbortSignal) {
        signals.set(name, signal);
        return read(signal);
      },
    };
  });
  return { starts, signals };
}

function renderPage() {
  return PublicBoardPage({
    params: Promise.resolve({ slug }),
    searchParams: Promise.resolve({}),
  }).then(renderToStaticMarkup);
}

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each(branches)('$label：選用賽事介紹入口', ({ publishedTournament, publicRules, body }) => {
  function mockIntroReply(reply: RpcReply) {
    return mockRpcReplies({
      [TOURNAMENT_RPC]: { data: publishedTournament },
      get_public_rules_v1: { data: publicRules },
      [INTRO_RPC]: reply,
    });
  }

  it('waits at most 3 seconds, aborts the RPC, and renders the body without the intro link', async () => {
    vi.useFakeTimers();
    const { signals } = mockIntroReply({ data: null, delay: 'pending' });

    let html: string | undefined;
    const rendering = renderPage().then((markup) => { html = markup; });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(2999);
    expect(rpc).toHaveBeenCalledWith(INTRO_RPC, { p_slug: slug });
    expect(html).toBeUndefined();
    expect(signals.get(INTRO_RPC)?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(html).toContain(body);
    expect(html).not.toContain('賽事介紹');
    expect(signals.get(INTRO_RPC)?.aborted).toBe(true);
    await rendering;
  });

  it('renders the body and intro link when the RPC succeeds', async () => {
    mockIntroReply({ data: intro });
    const html = await renderPage();
    expect(html).toContain(body);
    expect(html).toContain('<a href="/p/starfield-cup/intro">賽事介紹</a>');
  });

  it('renders the body without an intro link when the RPC fails', async () => {
    mockIntroReply({ data: null, error: { code: '08000' } });
    const html = await renderPage();
    expect(html).toContain(body);
    expect(html).not.toContain('賽事介紹');
  });

  it('omits the intro path when the intro is unpublished', async () => {
    mockIntroReply({ data: publishedTournament === null ? null : { redirect: true, code: slug } });
    const html = await renderPage();
    expect(html).toContain(body);
    expect(html).not.toContain(`/p/${slug}/intro`);
  });
});

describe('public page read timing', () => {
  it.each([
    { scenario: 'both optional reads hang', defaultDelay: 0, introDelay: 'pending', announcementsDelay: 'pending', expectedMs: 3000 },
    { scenario: 'every RPC takes 1700 ms', defaultDelay: 1700, introDelay: 1700, announcementsDelay: 1700, expectedMs: 3400 },
    { scenario: 'only the intro hangs', defaultDelay: 0, introDelay: 'pending', announcementsDelay: 0, expectedMs: 3000 },
    { scenario: 'only announcements hang', defaultDelay: 0, introDelay: 0, announcementsDelay: 'pending', expectedMs: 3000 },
  ] as const)('finishes within $expectedMs ms when $scenario', async ({ defaultDelay, introDelay, announcementsDelay, expectedMs }) => {
    vi.useFakeTimers();
    const { starts } = mockRpcReplies({
      [INTRO_RPC]: { data: intro, delay: introDelay },
      [ANNOUNCEMENTS_RPC]: { data: [], delay: announcementsDelay },
    }, defaultDelay);
    const start = performance.now();
    let renderedAt: number | undefined;
    const rendering = renderPage().then((html) => {
      renderedAt = performance.now() - start;
      return html;
    });

    // Let the dynamic import settle at each possible read boundary without advancing the clock.
    for (const time of [0, 1700, 3000, 3400, 5100, 6000]) {
      await vi.advanceTimersByTimeAsync(time - (performance.now() - start));
      await vi.dynamicImportSettled();
    }

    expect.soft(renderedAt).toBe(expectedMs);
    expect.soft(starts.get(INTRO_RPC)).toBe(starts.get(TOURNAMENT_RPC));
    expect(await rendering).toContain(tournament.name);
  });

  it.each([
    { outcome: '404', error: null, expected: { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' } },
    { outcome: 'read error', error: { code: '08000' }, expected: { message: '無法載入賽事資料。' } },
  ])('preserves the $outcome and cancels a pending intro read', async ({ error, expected }) => {
    vi.useFakeTimers();
    const { signals } = mockRpcReplies({
      [TOURNAMENT_RPC]: { data: null, error, delay: 100 },
      [INTRO_RPC]: { data: null, delay: 'pending' },
    });
    const result = expect(renderPage()).rejects.toMatchObject(expected);

    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    expect.soft(signals.get(INTRO_RPC)?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(100);

    await result;
    expect(signals.get(INTRO_RPC)?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
