import 'server-only';

import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { parseOwnerIntro } from './model';

export const readOwnerIntro = cache(async (id: string) => {
  const db = await createClient();
  const [{ data, error }, { data: assetCount }] = await Promise.all([
    db.rpc('get_tournament_intro_preview_v1', { p_tournament_id: id }),
    db.rpc('count_tournament_intro_assets_v1', { p_tournament_id: id }),
  ]);
  if (error) throw new Error('無法載入落地頁設定。', { cause: error });
  const owner = parseOwnerIntro(data);
  if (owner === null) return null;
  return { ...owner, assetCount: assetCount ?? undefined };
});
