import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { parseTournamentId } from '@/lib/tournaments/validate';

export function sameIntroOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  const host = request.headers.get('Host');
  const forwarded = request.headers.get('X-Forwarded-Proto');
  const protocol = forwarded === 'https' || forwarded === 'http' ? `${forwarded}:` : new URL(request.url).protocol;
  return host !== null && origin === `${protocol}//${host}` && (site === null || site === 'same-origin');
}

export async function authorizedIntroRequest(rawId: string) {
  const id = parseTournamentId(rawId);
  if (!id) return null;
  const db = await createClient();
  const { data: session } = await db.auth.getSession();
  const token = session.session?.access_token;
  if (!token) return null;
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error || !user) return null;
  const { data: event, error: eventError } = await db.from('tournaments').select('id').eq('id', id).eq('owner_id', user.id).maybeSingle();
  return eventError || !event ? null : { db, id, token };
}

export function introUploadResult(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
