/**
 * `GET /api/public/v1/tournaments/{code}` 的回應 —— 參賽者 App 讀賽況的唯一入口。
 *
 * Route Handler（`src/app/api/public/v1/tournaments/[code]/route.ts`）只負責把
 * `params` 與形狀選擇交到這裡；回應怎麼組放在 `src/lib`。
 *
 * 拒絕路徑（規格 §3.1）：
 * - 代碼格式不符、查無、存在但未公開 → **逐位元組相同**的 404。和 `/p/[slug]` 的
 *   `notFound()` 同一個理由：區分它們，就等於告訴猜代碼的人這場賽事存在。格式不符
 *   不打資料庫。
 * - 資料庫或網路錯誤、或資料轉換失敗 → 503。`readPublicBoard` 失敗時會 throw，不能被吞成 404，
 *   否則一條壞掉的授權會讓每一場賽事在 App 上都「找不到」。
 *
 * 比分經 `readPublicPage` 讀（board＝`readPublicBoard`，`is_public = true` 條件與欄位
 * 白名單只維護一處）。#14：規程模式只在網站——board 為 null（未發布）時一律 404，即使
 * 規程已公開（ADR 0006 不變）；已發布時規程讀取失敗由 `readPublicPage` 降級成
 * `rules: null`，不回 503。
 */

import { isPublicSlug } from './board';
import { introPath } from '@/lib/intro/model';
import {
  PUBLIC_CONTRACT_VERSION,
  type PublicErrorV1,
  type PublicMatchV1,
  type PublicStandingsTableV1,
  type PublicTournamentJoinV1,
  type PublicTournamentV1,
} from './contract/v1';
import { toPublicTournamentV1 } from './contract/to-v1';
import type { PublicPage } from './page-data';

/**
 * 快取（#54、ADR 0015）：沒有介紹入口的比分 200 讓 Vercel CDN 快取，TTL 硬上限 5 秒。
 * - 可以快取的前提是回應不帶 `Set-Cookie`：資料讀取（`readPublicPage`）只用無 cookie
 *   的 anon client（`@/lib/supabase/public`），不讀也不寫 request cookie；proxy 也不
 *   經過這條路徑。帶不帶登入 cookie，回應標頭都相同。
 * - `Vercel-CDN-Cache-Control` 只給 Vercel CDN 看，且優先於 `Cache-Control`；不加
 *   `stale-while-revalidate`／`stale-if-error`，所以取消公開後最多仍被讀到 5 秒。
 * - 給瀏覽器／App 的 `Cache-Control: no-store`：用戶端不儲存。
 * - 404／503 一律 `no-store`、不帶 CDN 標頭（錯誤不可被快取）。
 */
export const CDN_CACHE_CONTROL = 'max-age=5';

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Contract-Version': String(PUBLIC_CONTRACT_VERSION),
} as const;

function json(status: number, body: unknown, cacheOnCdn = false): Response {
  const headers: Record<string, string> =
    cacheOnCdn ? { ...BASE_HEADERS, 'Vercel-CDN-Cache-Control': CDN_CACHE_CONTROL } : { ...BASE_HEADERS };

  return new Response(JSON.stringify(body), { status, headers });
}

const NOT_FOUND: PublicErrorV1 = { error: 'not_found' };
const UNAVAILABLE: PublicErrorV1 = { error: 'unavailable' };

/** 去頭尾空白、轉小寫。不做模糊比對。 */
export function normalizeTournamentCode(raw: string): string {
  return raw.trim().toLowerCase();
}

function compatibleStage(
  matches: PublicMatchV1[],
  tables: PublicStandingsTableV1[],
  cycles: number,
) {
  let maxGroupNo = 0;
  for (const { groupNo } of matches) {
    if (groupNo === null || !Number.isSafeInteger(groupNo) || groupNo < 1) return;
    maxGroupNo = Math.max(maxGroupNo, groupNo);
  }

  const groupByMatch = new Map<PublicMatchV1, number>();
  const virtualGroups = new Map<number, { cycleNo: number; originalGroupNo: number; outstanding: number }>();
  const pairs = new Set<string>();
  for (const match of matches) {
    const { cycleNo, groupNo, teamAId, teamBId } = match;
    if (cycleNo === undefined || !Number.isSafeInteger(cycleNo) || cycleNo < 1 || cycleNo > cycles || groupNo === null) return;

    const nextGroupNo = cycleNo === 1 ? groupNo : (cycleNo - 1) * maxGroupNo + groupNo;
    if (cycleNo > 1) {
      if (!Number.isSafeInteger(nextGroupNo) || nextGroupNo <= maxGroupNo) return;
      const group = virtualGroups.get(nextGroupNo) ?? { cycleNo, originalGroupNo: groupNo, outstanding: 0 };
      if (group.cycleNo !== cycleNo || group.originalGroupNo !== groupNo) return;
      if (match.status !== 'done') group.outstanding += 1;
      virtualGroups.set(nextGroupNo, group);
      groupByMatch.set(match, nextGroupNo);
    }

    // The App indexes the chart in both directions for each known pairing.
    if (!match.bye && teamAId !== null && teamBId !== null) {
      const pair = JSON.stringify([nextGroupNo, ...[teamAId, teamBId].sort()]);
      if (pairs.has(pair)) return;
      pairs.add(pair);
    }
  }
  if (virtualGroups.size === 0) return;

  const originalTableByGroup = new Map(tables.map((table) => [table.groupNo, table]));
  const single = maxGroupNo === 1 && tables.length === 1 && tables[0].groupNo === null ? tables[0] : undefined;
  const virtualTables: PublicStandingsTableV1[] = [];
  for (const [groupNo, { cycleNo, originalGroupNo, outstanding }] of [...virtualGroups].sort(([a], [b]) => a - b)) {
    const original = single ?? originalTableByGroup.get(originalGroupNo);
    if (!original) return;
    virtualTables.push({
      stageId: original.stageId,
      groupNo,
      groupLabel: `第 ${cycleNo} 循環 ${original.groupLabel ?? 'A'}`,
      rows: [],
      outstanding,
      guaranteedPlaces: null,
      tiebreakers: [],
    });
  }
  return { groupByMatch, virtualTables, single, last: tables[tables.length - 1] };
}

/** Retain a separate chart per cycle for clients that index games by group and team pair. */
function appCompatibleSnapshot(snapshot: PublicTournamentV1): PublicTournamentV1 {
  if (!snapshot.stages.some((stage) => stage.cycles !== undefined)) return snapshot;

  const matchesByStage = Map.groupBy(snapshot.matches, (match) => match.stageId);
  const tablesByStage = Map.groupBy(snapshot.results.standings, (table) => table.stageId);
  const projections = new Map<string, NonNullable<ReturnType<typeof compatibleStage>>>();
  const stages = snapshot.stages.map((stage) => {
    if (stage.cycles === undefined) return stage;
    const { cycles, ...original } = stage;
    const projection = compatibleStage(matchesByStage.get(stage.id) ?? [], tablesByStage.get(stage.id) ?? [], cycles);
    if (projection) projections.set(stage.id, projection);
    return original;
  });

  return {
    ...snapshot,
    stages,
    matches: snapshot.matches.map((match) => {
      if (match.cycleNo === undefined) return match;
      const { cycleNo, ...original } = match;
      const groupNo = cycleNo > 1 ? projections.get(match.stageId)?.groupByMatch.get(match) : undefined;
      return groupNo === undefined ? original : { ...original, groupNo };
    }),
    results: {
      ...snapshot.results,
      standings: snapshot.results.standings.flatMap((table) => {
        const projection = projections.get(table.stageId);
        if (projection?.last !== table) return [table];
        const original = table === projection.single ? { ...table, groupNo: 1, groupLabel: 'A' } : table;
        return [original, ...projection.virtualTables];
      }),
    },
  };
}

export async function publicTournamentV1Response(
  rawCode: string,
  read: (slug: string) => Promise<PublicPage>,
  readIntroPath?: (tournamentId: string, slug: string) => Promise<string | null>,
  includeCycles = false,
): Promise<Response> {
  const code = normalizeTournamentCode(rawCode);

  if (!isPublicSlug(code)) return json(404, NOT_FOUND);

  let page: PublicPage;

  try {
    page = await read(code);
  } catch (error) {
    console.error('[public-api] board read failed:', error instanceof Error ? error.message : error);
    return json(503, UNAVAILABLE);
  }

  // Unpublished = 404 whether or not the rules are public: rules mode is a web page only.
  if (page.board === null) return json(404, NOT_FOUND);

  try {
    const tournament = page.board.tournament;
    let path: string | null = null;
    if (readIntroPath && tournament.publicSlug === code) {
      try {
        const candidate = await readIntroPath(tournament.id, code);
        if (candidate === introPath(code)) path = candidate;
      } catch {
        // The optional link does not affect the scoreboard response.
      }
    }
    const snapshot = toPublicTournamentV1(page.board, page.rules, path);
    return json(200, includeCycles ? snapshot : appCompatibleSnapshot(snapshot), path === null);
  } catch (error) {
    console.error('[public-api] contract conversion failed:', error instanceof Error ? error.message : error);
    return json(503, UNAVAILABLE);
  }
}

export async function publicTournamentJoinV1Response(
  rawCode: string,
  read: (slug: string) => Promise<unknown>,
): Promise<Response> {
  const code = normalizeTournamentCode(rawCode);
  if (!isPublicSlug(code)) return json(404, NOT_FOUND);

  try {
    const data = await read(code);
    if (data === null) return json(404, NOT_FOUND);
    if (typeof data !== 'object' || Array.isArray(data)) return json(503, UNAVAILABLE);
    const row = data as Record<string, unknown>;
    const { name, introPath: path, registrationOpen, schedulePublished } = row;
    if (row.code !== code || typeof name !== 'string' || name.length === 0 ||
        (path !== null && path !== introPath(code)) ||
        typeof registrationOpen !== 'boolean' || typeof schedulePublished !== 'boolean' ||
        (registrationOpen && path === null) || (!schedulePublished && !registrationOpen)
    ) return json(503, UNAVAILABLE);

    return json(200, {
      contractVersion: PUBLIC_CONTRACT_VERSION, code, name, introPath: path, registrationOpen, schedulePublished,
    } satisfies PublicTournamentJoinV1);
  } catch {
    return json(503, UNAVAILABLE);
  }
}
