import type { DatabaseClient } from '@/lib/supabase/server';
import type { PublicAnnouncementV1 } from './contract/v1';

/** Match M13's btrim and PostgreSQL char_length; do not use JavaScript trim. */
export function normalizeAnnouncementBody(body: string): string {
  return body.replace(/\r\n?/g, '\n').replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');
}

/** Undefined means unavailable; an empty array means a successful read with no announcements. */
export async function listPublicAnnouncements(
  tournamentId: string,
  client: DatabaseClient,
  signal?: AbortSignal,
): Promise<PublicAnnouncementV1[] | undefined> {
  try {
    const query = client.rpc('public_announcements_v1', { p_tournament_id: tournamentId });
    const { data, error } = await (signal ? query.abortSignal(signal) : query);
    if (error || data === null) throw new Error('unavailable');
    // The RPC orders by created_at desc, id desc and limits the result to 20.
    return data.map(({ id, body, created_at }) => ({ id, body, createdAt: created_at }));
  } catch {
    console.error('[public] announcements unavailable');
    return undefined;
  }
}

export function announcementPublishedAtLabel(value: string): string | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const taipei = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${taipei.getUTCFullYear()}/${pad(taipei.getUTCMonth() + 1)}/${pad(taipei.getUTCDate())} ${pad(taipei.getUTCHours())}:${pad(taipei.getUTCMinutes())}`;
}

