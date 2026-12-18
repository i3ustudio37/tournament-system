import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';

export const metadata: Metadata = { title: '競賽規程 · 賽事資訊' };

/** Reads the session cookie and redirects the owner to Step 1 (賽事設定 · 競賽規程). */
export const dynamic = 'force-dynamic';

export default async function RulesPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);

  if (id === null) notFound();

  const snapshot = await loadTournamentRenderSnapshot(id, user.id);

  if (snapshot === null) notFound();

  redirect(`/t/${id}?step=resources&sub=rules`);
}
