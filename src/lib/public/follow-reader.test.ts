import { describe, expect, it, vi } from 'vitest';
import { createFollowReader, fetchFollowSnapshot, type FollowLive } from './follow-reader';
import type { PublicTournamentV1 } from './contract/v1';
import fixtures from './offline-fixtures.json';

vi.mock('./offline-snapshots', () => ({ saveSnapshot: vi.fn(), purgeSnapshot: vi.fn() }));
import { saveSnapshot } from './offline-snapshots';
const ok: FollowLive = { status: 'ok', snapshot: { tournament: { name: '公開賽' } } as PublicTournamentV1 };
function setup(read: (code: string) => Promise<FollowLive>) {
  const publish = vi.fn(), rename = vi.fn();
  return { reader: createFollowReader({ read, publish, rename }), publish, rename };
}
describe('S2 one follow summary reader', () => {
  it('captures requestedAt once before fetch and passes the same Date to saveSnapshot', async () => {
    const requestedAt = new Date(fixtures.now);
    const responseAt = new Date(requestedAt.getTime() + 30_000);
    let currentTime = requestedAt;
    const clock = vi.fn(function () { return currentTime; });
    const response = Response.json(fixtures.normal.snapshot);
    const fetch = vi.fn(async () => {
      expect(clock).toHaveBeenCalledExactlyOnceWith();
      expect(clock.mock.results[0].value).toBe(requestedAt);
      currentTime = responseAt;
      return response;
    });
    vi.mocked(saveSnapshot).mockClear();
    vi.stubGlobal('Date', clock);
    vi.stubGlobal('fetch', fetch);
    try {
      expect(await fetchFollowSnapshot('offline-cup')).toEqual({ status: 'ok', snapshot: fixtures.normal.snapshot });
      expect(fetch).toHaveBeenCalledOnce();
      expect(clock).toHaveBeenCalledExactlyOnceWith();
      expect(saveSnapshot).toHaveBeenCalledExactlyOnceWith(fixtures.normal.snapshot, undefined, requestedAt);
      expect(vi.mocked(saveSnapshot).mock.calls[0][2]).toBe(requestedAt);
    } finally { vi.unstubAllGlobals(); }
  });

  it('keeps temporary failures marked stale but clears withdrawn data on 404', async () => {
    const read = vi.fn().mockResolvedValueOnce(ok).mockResolvedValueOnce({ status: 'unavailable' }).mockResolvedValueOnce({ status: 'not_found' });
    const { reader, publish } = setup(read);
    await reader.refresh(['a']); await reader.refresh(['a']);
    expect(publish.mock.lastCall?.[0].a).toEqual({ ...ok, stale: true });
    await reader.refresh(['a']);
    expect(publish.mock.lastCall?.[0].a).toEqual({ status: 'not_found' });
  });
  it('ignores an old response after removal, including its name update', async () => {
    let resolve!: (value: FollowLive) => void;
    const { reader, publish, rename } = setup(() => new Promise((r) => { resolve = r; }));
    const old = reader.refresh(['a']); await reader.refresh([]); resolve(ok); await old;
    expect(publish).toHaveBeenCalledExactlyOnceWith({}); expect(rename).not.toHaveBeenCalled();
  });
  it('ignores pending responses after cleanup or a newer refresh', async () => {
    const resolvers: ((value: FollowLive) => void)[] = [];
    const { reader, publish } = setup(() => new Promise((r) => { resolvers.push(r); }));
    const first = reader.refresh(['a']), second = reader.refresh(['b']);
    resolvers[1](ok); await second; resolvers[0](ok); await first;
    expect(publish).toHaveBeenCalledExactlyOnceWith({ b: ok });
    const last = reader.refresh(['b']); reader.invalidate(); resolvers[2](ok); await last;
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
