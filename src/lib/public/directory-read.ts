import 'server-only';

import { createPublicClient } from '@/lib/supabase/public';
import type { DirectoryQuery } from './directory';

/** 無 cookie 的 anon 連線；SQL RPC 執行列入／發布過濾及日期、搜尋、分頁。 */
export async function readPublicDirectory(query: DirectoryQuery): Promise<unknown> {
  const client = createPublicClient();
  const args = {
    p_when: query.when,
    p_limit: query.limit,
    p_offset: query.offset,
  };
  const { data, error } = await (query.includeRegistration
    ? client.rpc('list_tournament_directory_v2', { ...args, p_query: query.q, p_include_registration: true })
    : client.rpc('list_tournament_directory_v1', { ...args, p_q: query.q }));
  // DB message/details 可能含搜尋輸入，不記錄也不轉送。
  if (error) throw new Error('Directory unavailable');
  return data;
}
