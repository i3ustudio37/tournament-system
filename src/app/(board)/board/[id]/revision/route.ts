import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { getTournamentDetail } from '@/lib/teams/repository';
import { readScheduleRevision } from '@/lib/stages/repository';

export const dynamic = 'force-dynamic';
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id: rawId } = await params;
  const id = parseTournamentId(rawId);
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    if (id === null || await getTournamentDetail(id, user.id) === null) return Response.json({ error: 'not_found' }, { status: 404, headers });
    return Response.json({ revision: await readScheduleRevision(id) }, { headers });
  } catch { return Response.json({ error: 'unavailable' }, { status: 503, headers }); }
}
