/**
 * GET /api/public/v1/tournaments/{code} — 已公開賽事的唯讀快照（公開資料契約 v1）。
 *
 * 給參賽者 App 用，不需登入或 API key：這是公開頁 `/p/{code}` 同一份資料。回應
 * 形狀見 `@/lib/public/contract/v1`，拒絕路徑見 `@/lib/public/api-v1`。只有
 * `GET`；其他方法由框架回 405。
 *
 * 沒有賽事介紹入口的 200 由 Vercel CDN 快取 5 秒（ADR 0015）。
 * 含介紹入口的 200 與 404／503 一律不快取。
 *
 * 不會有 `Set-Cookie`：proxy 不匹配 `/api/public/`，而資料讀取全部經
 * `createPublicClient()`（anon、不碰 request cookie）。不要在這條路徑上呼叫
 * `@/lib/supabase/server` 的 `createClient()`：它在 Route Handler 裡會寫回 session
 * cookie，讓可被 CDN 快取的 200 帶上某個人的 `Set-Cookie`。
 */

import { publicTournamentV1Response } from '@/lib/public/api-v1';
import { readPublicBoardIntroPath } from '@/lib/public/intro-read';
import { readPublicPage } from '@/lib/public/page-data';

/** 動態路由：每次未命中 CDN 都現讀資料庫；5 秒的 CDN 快取由回應標頭決定。 */
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  const shapes = new URL(request.url).searchParams.getAll('shape');

  return publicTournamentV1Response(
    code, (slug) => readPublicPage(slug, { rulesOnlyWhenPublished: true }), readPublicBoardIntroPath,
    shapes.length === 1 && shapes[0] === 'cycles',
  );
}
