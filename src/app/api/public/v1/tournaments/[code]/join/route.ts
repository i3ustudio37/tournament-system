import { publicTournamentJoinV1Response } from '@/lib/public/api-v1';
import { createPublicClient } from '@/lib/supabase/public';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  return publicTournamentJoinV1Response(code, async (slug) => {
    const { data, error } = await createPublicClient().rpc('get_public_tournament_join_v1', { p_slug: slug });
    if (error) throw new Error('無法載入賽事加入摘要。');
    return data;
  });
}
