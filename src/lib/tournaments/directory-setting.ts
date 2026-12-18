import 'server-only';

import { createClient } from '@/lib/supabase/server';

/** 只在後台讀，擁有者條件與 RLS 同時限制；公開代碼讀取不需要這個欄位。 */
export async function readDirectorySetting(id: string, ownerId: string): Promise<boolean> {
  const { data, error } = await (await createClient())
    .from('tournaments')
    .select('listed_in_directory')
    .eq('id', id)
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (error || !data) throw new Error('無法載入賽事列表設定。');
  return data.listed_in_directory;
}
