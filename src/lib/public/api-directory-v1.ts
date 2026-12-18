import { CDN_CACHE_CONTROL } from './api-v1';
import type { PublicDirectoryErrorV1 } from './contract/v1-directory';
import { parseDirectoryQuery, readDirectoryResult, type DirectoryQuery } from './directory';

function json(status: number, body: unknown, cacheOnCdn = false): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Contract-Version': '1',
  };
  if (cacheOnCdn) headers['Vercel-CDN-Cache-Control'] = CDN_CACHE_CONTROL;
  return new Response(JSON.stringify(body), { status, headers });
}

export async function publicDirectoryV1Response(
  params: URLSearchParams,
  read: (query: DirectoryQuery) => Promise<unknown>,
): Promise<Response> {
  const query = parseDirectoryQuery(params);
  if (query === null) return json(400, { error: 'invalid_query' } satisfies PublicDirectoryErrorV1);
  try {
    return json(200, readDirectoryResult(await read(query), query), !query.includeRegistration);
  } catch {
    // 不記錄搜尋字或可能帶有輸入的資料庫例外。
    return json(503, { error: 'unavailable' } satisfies PublicDirectoryErrorV1);
  }
}
