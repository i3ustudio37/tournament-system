/**
 * 公開規程的讀取（#14 計畫 §5.3、§7.1）。
 *
 * 唯一入口是 `get_public_rules_v1(p_slug)`：SECURITY DEFINER，只在主辦方公開規程時
 * 回傳白名單 JSON（依可見章節過濾），不看 `is_public`，所以發布前也能讀；查無、
 * 未公開、格式錯一律 `null`（與 board 同一個 404）。這裡和 `./read` 一樣用
 * `createPublicClient()`（`@/lib/supabase/public`）：永遠是 anon、不讀也不寫 request
 * cookie，所以公開頁與公開 API 不會帶出 `Set-Cookie`（#54、ADR 0015）。主辦方的
 * 公開頁預覽（`/t/[id]/public`）也走這裡，看到的正是觀眾那一份。整個 app 沒有
 * service role。
 *
 * 不讀任何資料表：名單、賽程、場次、隊數都不在這條路上。
 */

import 'server-only';

import { cache } from 'react';

import { deriveAutoBlocks } from '@/lib/rules/derive';
import { parsePublicRulesJson, type PublicRulesInput } from '@/lib/rules/public-input';
import { buildRenderedRules, type RenderedRules } from '@/lib/rules/render-model';
import { createPublicClient } from '@/lib/supabase/public';

import { isPublicSlug } from './board';

/** What the public side knows about one tournament's published rules. */
export interface PublicRules extends PublicRulesInput {
  /** Visible chapters with their auto lines; the public side has no organizer extras. */
  rendered: RenderedRules;
}

export async function readPublicRulesUncached(
  slug: string,
  signal?: AbortSignal,
  options?: { rejectUnreadablePayload?: boolean },
): Promise<PublicRules | null> {
  if (!isPublicSlug(slug)) return null;

  const supabase = createPublicClient();
  const query = supabase.rpc('get_public_rules_v1', { p_slug: slug });
  const { data, error } = await (signal ? query.abortSignal(signal) : query);

  if (error) {
    console.error('[public] rules lookup failed:', error.code, error.message);
    throw new Error('無法載入競賽規程。');
  }

  if (data === null || data === undefined) return null;

  const input = parsePublicRulesJson(data);

  if (input === null) {
    // Shape drift between the RPC and this parser: show nothing rather than a half page.
    console.error('[public] rules payload unreadable');
    if (options?.rejectUnreadablePayload) throw new Error('無法載入競賽規程。');
    return null;
  }

  return {
    ...input,
    rendered: buildRenderedRules({
      document: input.document,
      auto: deriveAutoBlocks(input.source),
      title: input.name,
      updatedAt: input.updatedAt,
      awardRule: input.source.awardRule,
    }),
  };
}

/**
 * The published rules behind a slug, or `null`. Throws on an RPC error.
 *
 * Memoised per request (React `cache`), so `generateMetadata` and the page share
 * one RPC call; outside a render it is a plain call.
 */
export const readPublicRules = cache(readPublicRulesUncached);
