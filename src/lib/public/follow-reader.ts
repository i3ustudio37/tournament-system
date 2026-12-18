import type { PublicTournamentV1 } from './contract/v1';
import { purgeSnapshot, saveSnapshot } from './offline-snapshots';

export type FollowLive =
  | { status: 'loading' }
  | { status: 'ok'; snapshot: PublicTournamentV1; stale?: boolean }
  | { status: 'not_found' }
  | { status: 'unavailable' };

export async function fetchFollowSnapshot(code: string): Promise<FollowLive> {
  try {
    const requestedAt = new Date();
    const response = await fetch(`/api/public/v1/tournaments/${encodeURIComponent(code.toLowerCase())}`, { credentials: 'omit', cache: 'no-store' });
    // 在回傳給 reader 的 generation 判斷之前完成刪除，舊請求的 404 也不能漏掉。
    if (response.status === 404) {
      await purgeSnapshot(code);
      return { status: 'not_found' };
    }
    if (response.status !== 200) return { status: 'unavailable' };
    const snapshot = await response.json() as PublicTournamentV1;
    if (snapshot?.contractVersion !== 1 || !Array.isArray(snapshot.teams) || !Array.isArray(snapshot.matches)) {
      return { status: 'unavailable' };
    }
    await saveSnapshot(snapshot, undefined, requestedAt);
    return { status: 'ok', snapshot };
  } catch { return { status: 'unavailable' }; }
}

/** Latest request wins. Removing a tournament or disposing invalidates in-flight responses. */
export function createFollowReader({ read = fetchFollowSnapshot, publish, rename }: {
  read?: (code: string) => Promise<FollowLive>;
  publish: (live: Record<string, FollowLive>) => void;
  rename: (code: string, name: string) => void;
}) {
  let generation = 0;
  let live: Record<string, FollowLive> = {};
  return {
    invalidate() { generation++; },
    async refresh(codes: readonly string[]) {
      const request = ++generation;
      const results = await Promise.all(codes.map(async (code) => [code, await read(code)] as const));
      if (request !== generation) return;
      const next: Record<string, FollowLive> = {};
      for (const [code, result] of results) {
        const previous = live[code];
        next[code] = result.status === 'unavailable' && previous?.status === 'ok' ? { ...previous, stale: true } : result;
      }
      live = next;
      publish(next);
      for (const [code, result] of results) if (result.status === 'ok') rename(code, result.snapshot.tournament.name);
    },
  };
}
