import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverdueWindow, StartTiming } from './start-timing';

// Node has no DOM renderer. Exercise React's SSR renderer and the external-store
// hydration contract (first render uses getServerSnapshot), then mount the real
// subscriptions/effects. Real DOM hydration is part of the main session's run.
const hooks = vi.hoisted(() => ({
  phase: 'server' as 'server' | 'hydration' | 'mounted',
  effects: [] as (() => void)[],
  stores: [] as { subscribe: (notify: () => void) => () => void; server: number; client: number }[],
  refresh: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: hooks.refresh }) }));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual,
    useEffect: (effect: () => void) => { if (hooks.phase === 'mounted') hooks.effects.push(effect); },
    useSyncExternalStore: (subscribe: (notify: () => void) => () => void, getSnapshot: () => number, getServerSnapshot: () => number) => {
      hooks.stores.push({ subscribe, server: getServerSnapshot(), client: getSnapshot() });
      return hooks.phase === 'server' ? actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
        : hooks.phase === 'hydration' ? getServerSnapshot() : getSnapshot();
    },
  };
});

const HOUR = 3_600_000;
const at = (clock: string) => Date.parse(`2026-10-03T${clock}+08:00`);
const iso = (ms: number) => new Date(ms).toISOString();
const interval = (after: number, before = at('24:00:00')): OverdueWindow => ({ after: iso(after), before: iso(before) });
let clock: typeof import('./server-clock');
let documentEvents: EventTarget & { visibilityState: string };
let windowEvents: EventTarget;
let cleanups: (() => void)[];

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  vi.setSystemTime(at('15:00:00'));
  documentEvents = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  windowEvents = new EventTarget();
  vi.stubGlobal('document', documentEvents);
  vi.stubGlobal('window', windowEvents);
  vi.stubGlobal('fetch', vi.fn());
  hooks.phase = 'server'; hooks.effects = []; hooks.stores = []; hooks.refresh.mockClear();
  cleanups = [];
  clock = await import('./server-clock');
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
function subscribe(window: OverdueWindow, notify = vi.fn()) {
  const cleanup = clock.subscribeOverdueWindow(window, notify);
  cleanups.push(cleanup);
  return cleanup;
}
function pageshow() { windowEvents.dispatchEvent(new Event('pageshow')); }

describe('server clock lower bound and boundary scheduler', () => {
  it('parses each interval once and avoids mounting broadcasts for 500 subscribers', () => {
    const window = interval(at('22:00:00'));
    const renderedAt = at('15:00:00');
    const parse = vi.spyOn(Date, 'parse');
    const notify = vi.fn();
    clock.observeServerTime(renderedAt);
    for (let index = 0; index < 500; index++) subscribe(window, notify);
    expect(parse).toHaveBeenCalledTimes(1_000);
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    pageshow();
    expect(notify).toHaveBeenCalledTimes(500);
    expect(parse).toHaveBeenCalledTimes(1_000);
  });

  it('publishes a boundary crossed while subscribers are still mounting', () => {
    clock.observeServerTime(at('15:00:00'));
    const notify = vi.fn();
    subscribe(interval(at('15:01:00')), notify);
    vi.advanceTimersByTime(60_001); // The +1s timeout has not fired yet.
    expect(notify).not.toHaveBeenCalled();
    subscribe(interval(at('22:00:00')));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(clock.getServerNow()).toBe(at('15:01:00') + 1);
  });

  it('ignores device Date.now jumps and never leads the real server', () => {
    const renderedAt = at('15:00:00');
    const dateNow = vi.spyOn(Date, 'now');
    const perfNow = vi.spyOn(performance, 'now');
    clock.observeServerTime(renderedAt);
    subscribe(interval(at('22:00:00')));
    for (const jump of [600_000, -600_000]) {
      vi.setSystemTime(renderedAt + jump);
      pageshow();
      expect(clock.getServerNow()).toBe(renderedAt);
    }
    for (const elapsed of [1, 999, 60_000, HOUR]) {
      vi.advanceTimersByTime(elapsed);
      pageshow();
      expect(clock.getServerNow()).toBe(renderedAt + performance.now());
      expect(clock.getServerNow()!).toBeLessThanOrEqual(renderedAt + 30_000 + performance.now());
    }
    expect(dateNow).not.toHaveBeenCalled();
    expect(perfNow).toHaveBeenCalled();
  });

  it('reduces a 30s snapshot age to 1s and ignores an older observation', () => {
    const realServer = at('15:00:30');
    clock.observeServerTime(realServer - 30_000);
    vi.advanceTimersByTime(10_000);
    clock.observeServerTime(realServer + 10_000 - 1_000);
    expect(clock.getServerNow()).toBe(realServer + 9_000);
    clock.observeServerTime(realServer - 60_000);
    expect(clock.getServerNow()).toBe(realServer + 9_000);
    subscribe(interval(at('22:00:00')));
    vi.advanceTimersByTime(500);
    pageshow();
    expect(clock.getServerNow()).toBe(realServer + 9_500);
  });

  it('renews hourly for a boundary seven hours away, including exact after', async () => {
    const { inOverdueWindow } = await import('./start-timing');
    const window = interval(at('22:00:00'));
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    clock.observeServerTime(at('15:00:00'));
    subscribe(window);
    for (let hour = 1; hour <= 7; hour++) {
      vi.advanceTimersByTime(HOUR);
      expect(clock.getServerNow()).toBe(at('15:00:00') + hour * HOUR);
      expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(false);
      expect(vi.getTimerCount()).toBe(1);
    }
    vi.advanceTimersByTime(999);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(true);
    vi.advanceTimersByTime(2 * HOUR - 1_001);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(true);
    vi.advanceTimersByTime(1_001);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(false);
    expect(clock.getServerNow()).toBe(at('24:00:00') + 1_000);
    expect(vi.getTimerCount()).toBe(0);
    for (const [, delay] of timeouts.mock.calls) expect(delay).toBeLessThanOrEqual(HOUR);
  });

  it('does not skip 22:00 → 23:00 → midnight when hourly renewals land exactly', async () => {
    const { inOverdueWindow } = await import('./start-timing');
    const window = interval(at('22:00:00'));
    clock.observeServerTime(at('22:00:00'));
    subscribe(window);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(true);
    vi.advanceTimersByTime(HOUR - 1_000);
    pageshow(); // Rebase the remaining hourly segment at exactly 23:00.
    expect(clock.getServerNow()).toBe(at('23:00:00'));
    vi.advanceTimersByTime(HOUR - 1);
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(clock.getServerNow()).toBe(at('24:00:00'));
    expect(inOverdueWindow(window, clock.getServerNow()!)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('chooses the earliest subscriber boundary and updates immediately on resume', () => {
    clock.observeServerTime(at('15:00:00'));
    const notify = vi.fn();
    const later = subscribe(interval(at('22:00:00')));
    const earlier = subscribe(interval(at('15:01:00')), notify);
    vi.advanceTimersByTime(61_000);
    expect(clock.getServerNow()).toBe(at('15:01:01'));
    documentEvents.visibilityState = 'hidden';
    vi.advanceTimersByTime(500);
    const count = notify.mock.calls.length;
    documentEvents.dispatchEvent(new Event('visibilitychange'));
    expect(notify).toHaveBeenCalledTimes(count);
    documentEvents.visibilityState = 'visible';
    documentEvents.dispatchEvent(new Event('visibilitychange'));
    expect(clock.getServerNow()).toBe(at('15:01:01') + 500);
    vi.advanceTimersByTime(500);
    pageshow();
    expect(clock.getServerNow()).toBe(at('15:01:02'));
    earlier(); later();
  });

  it('removes the single timeout and both listeners with the last subscriber', () => {
    const docRemove = vi.spyOn(documentEvents, 'removeEventListener');
    const winRemove = vi.spyOn(windowEvents, 'removeEventListener');
    clock.observeServerTime(at('15:00:00'));
    const first = subscribe(interval(at('22:00:00')));
    const last = subscribe(interval(at('23:00:00')));
    first();
    expect(vi.getTimerCount()).toBe(1);
    expect(docRemove).not.toHaveBeenCalled();
    last();
    expect(vi.getTimerCount()).toBe(0);
    expect(docRemove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(winRemove).toHaveBeenCalledWith('pageshow', expect.any(Function));
    const previous = clock.getServerNow();
    vi.advanceTimersByTime(HOUR); pageshow();
    expect(clock.getServerNow()).toBe(previous);
  });
});

async function badgeTree(timing: StartTiming, window: OverdueWindow | null, renderedAt: string) {
  const { createElement } = await import('react');
  const { renderToString } = await import('react-dom/server');
  const { StartTimingBadge } = await import('@/components/StartTimingBadge');
  const { StartTimingClockProvider } = await import('@/components/StartTimingClockProvider');
  const tree = createElement(StartTimingClockProvider, { renderedAt,
    children: createElement(StartTimingBadge, { timing, overdueWindow: window }) });
  return () => renderToString(tree);
}

describe('StartTimingBadge SSR, hydration contract and fixed snapshot updates', () => {
  it('keeps the cross-table accessible name linked to the changing badge text', async () => {
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    const { CrossTableView } = await import('@/app/(app)/t/[id]/bracket/CrossTableView');
    const { StartTimingClockProvider } = await import('@/components/StartTimingClockProvider');
    const { buildStageSections } = await import('@/app/(app)/t/[id]/bracket/model');
    const { defaultStageConfig } = await import('@/lib/stages/config');
    const renderedAt = iso(at('15:00:00'));
    const [section] = buildStageSections({
      stages: [{ id: 'stage', divisionId: 'division', stageOrder: 1, name: '循環',
        format: 'round_robin', config: defaultStageConfig('round_robin'), status: 'active' }],
      matches: [{ id: 'match', stageId: 'stage', matchKey: 'rr:g1:r1:m1', roundNo: 1,
        groupNo: 1, teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null,
        matchNo: 1, courtNo: 1, scheduledAt: iso(at('22:00:00')), exactTime: true,
        conditional: false, status: 'pending' }],
      teamNames: new Map([['a', '甲隊'], ['b', '乙隊']]), teamOrder: ['a', 'b'],
    }, new Date(renderedAt));
    if (section.kind !== 'round_robin') throw new Error('Expected round robin');
    const tree = createElement(StartTimingClockProvider, { renderedAt,
      children: createElement(CrossTableView, { table: section.tables[0] }) });
    const render = () => renderToString(tree);
    // aria-labelledby overrides the static fallback aria-label and includes the
    // status span containing the client badge, so its name follows that text.
    const statusNames = (html: string) => [...html.matchAll(/<span id="([^"]+-status)"[\s\S]*?<\/span><small/g)].map(([match, id]) => {
      expect(html).toContain(`aria-labelledby="${id.replace(/-status$/, '-teams')} ${id} ${id.replace(/-status$/, '-meta')}"`);
      return match.replace(/<[^>]*>/g, '').replace(/<!--.*?-->/g, '');
    });
    hooks.phase = 'mounted';
    let html = render();
    const stores = [...hooks.stores];
    for (const store of stores) cleanups.push(store.subscribe(() => { html = render(); }));
    for (const effect of hooks.effects.splice(0)) effect();
    expect(statusNames(html)).toHaveLength(2);
    expect(statusNames(html).every((name) => !name.includes('已過預定時間'))).toBe(true);
    vi.advanceTimersByTime(7 * HOUR + 1_000);
    expect(statusNames(html).every((name) => name.includes('已過預定時間'))).toBe(true);
    vi.advanceTimersByTime(2 * HOUR);
    expect(statusNames(html).every((name) => !name.includes('已過預定時間'))).toBe(true);
  });

  it.each(['15:00:00', '22:00:01'])('uses renderedAt on SSR and the first hydration render (%s)', async (renderedAt) => {
    const render = await badgeTree(renderedAt === '15:00:00' ? null : 'overdue', interval(at('22:00:00')), iso(at(renderedAt)));
    clock.observeServerTime(at('23:00:00')); // Another mounted snapshot already advanced the store.
    const server = render();
    hooks.phase = 'hydration';
    expect(render()).toBe(server);
    expect(hooks.stores.at(-1)?.server).toBe(at(renderedAt));
    expect(hooks.stores.at(-1)?.client).toBe(at('23:00:00'));
    hooks.phase = 'mounted';
    expect(render()).toContain('已過預定時間');
  });

  it('crosses after and before with the same model/renderedAt and no network calls', async () => {
    const { buildMatchViews } = await import('@/app/(app)/t/[id]/schedule/model');
    const { defaultStageConfig } = await import('@/lib/stages/config');
    const renderedAt = iso(at('15:00:00'));
    const [model] = buildMatchViews({
      stages: [{ id: 'stage', divisionId: 'division', stageOrder: 1, name: '決賽',
        format: 'single_elim', config: defaultStageConfig('single_elim'), status: 'active' }],
      matches: [{ id: 'match', stageId: 'stage', matchKey: 'se:r1:m1', roundNo: 1,
        groupNo: null, teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null,
        matchNo: 1, courtNo: 1, scheduledAt: iso(at('22:00:00')), exactTime: true,
        conditional: false, status: 'pending' }],
      teamNames: new Map([['a', '甲隊'], ['b', '乙隊']]),
      eventDate: '2026-10-03', conflictRefs: new Set(),
    }, new Date(renderedAt));
    expect(model.overdueWindow).toEqual(interval(at('22:00:00')));
    const render = await badgeTree(model.timing, model.overdueWindow, renderedAt);
    expect(render()).toBe('');
    hooks.phase = 'hydration'; expect(render()).toBe('');
    hooks.phase = 'mounted';
    let html = render();
    const notify = vi.fn(() => { html = render(); });
    cleanups.push(hooks.stores.at(-1)!.subscribe(notify));
    for (const effect of hooks.effects.splice(0)) effect();
    vi.advanceTimersByTime(7 * HOUR);
    expect(html).toBe('');
    vi.advanceTimersByTime(1_000);
    expect(html).toContain('已過預定時間');
    expect(html).toContain('data-start-timing="true"');
    vi.advanceTimersByTime(2 * HOUR - 1_001);
    expect(html).toContain('已過預定時間'); // before - 1 ms, still visible
    vi.advanceTimersByTime(1_001);
    expect(html).toBe(''); // before + 1 second
    expect(notify).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(hooks.refresh).not.toHaveBeenCalled();
  });

  it.each(['early', 'late', 'overdue', null] as const)('keeps null-window %s markup identical to unit A without subscribing', async (timing) => {
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    const { StatusBadge } = await import('@/components/StatusBadge');
    const previous = timing === null ? '' : renderToString(createElement('span', { 'data-start-timing': true }, createElement(StatusBadge, { status: timing })));
    const render = await badgeTree(timing, null, iso(at('15:00:00')));
    expect(render()).toBe(previous);
    hooks.phase = 'mounted'; expect(render()).toBe(previous);
    expect(hooks.stores).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses static timing without subscriptions for invalid readAt', async () => {
    const render = await badgeTree(null, interval(at('22:00:00')), 'invalid');
    expect(render()).toBe('');
    hooks.phase = 'mounted'; expect(render()).toBe('');
    for (const effect of hooks.effects) effect();
    expect(hooks.stores).toHaveLength(0);
    expect(clock.getServerNow()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('contains no network or server-action entry points in the three P4 client files', () => {
    for (const path of ['src/lib/ui/server-clock.ts', 'src/components/StartTimingBadge.tsx', 'src/components/StartTimingClockProvider.tsx']) {
      const source = readFileSync(path, 'utf8');
      expect(source).not.toMatch(/\bfetch\s*\(|\.refresh\s*\(|next\/navigation|use server/);
      expect(source).not.toMatch(/Date\.now\s*\(/);
    }
  });
});
