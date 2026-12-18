import { afterEach, describe, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ effects: [] as (() => (() => void) | undefined)[] }));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: () => [{}, () => {}],
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => (() => void) | undefined) => hooks.effects.push(fn),
}));
vi.mock('@/app/p/[slug]/follow-store', () => ({
  useFollows: () => ({ tournaments: [{ code: 'a', name: '甲賽事', teamIds: [] }, { code: 'b', name: '乙賽事', teamIds: [] }] }),
  updateFollows: () => {},
}));
import { useFollowSnapshots } from '@/app/_home/useFollowSnapshots';
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); hooks.effects = []; });
function setup() {
  hooks.effects = [];
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const fetch = vi.fn().mockResolvedValue({ status: 503, ok: false });
  vi.stubGlobal('document', doc); vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('window', { setInterval, clearInterval });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Controlled hook harness mocks React effects and subscriptions.
  useFollowSnapshots();
  const cleanup = hooks.effects[0]();
  return { doc, fetch, cleanup };
}
describe('homepage follow polling ownership', () => {
  it('has one timer, pauses in background and cleans up', async () => {
    const e = setup();
    expect(e.fetch).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000); expect(e.fetch).toHaveBeenCalledTimes(4);
    e.doc.visibilityState = 'hidden'; await vi.advanceTimersByTimeAsync(60_000); expect(e.fetch).toHaveBeenCalledTimes(4);
    e.doc.visibilityState = 'visible'; e.doc.dispatchEvent(new Event('visibilitychange')); expect(e.fetch).toHaveBeenCalledTimes(6);
    e.cleanup?.(); expect(vi.getTimerCount()).toBe(0);
    e.doc.dispatchEvent(new Event('visibilitychange')); expect(e.fetch).toHaveBeenCalledTimes(6);
  });
});
