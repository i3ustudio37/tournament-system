import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { requireUser } from '@/lib/supabase/auth';
import { posterSubtitle } from '@/lib/tournaments/publication-stats';
import { parseTournamentId } from '@/lib/tournaments/validate';

import { PosterSheet } from './PosterSheet';
import './poster.css';

export const metadata: Metadata = {
  title: 'QR 海報 · 賽事資訊',
};

export const dynamic = 'force-dynamic';

/** The printable QR poster. Owner-only like the rest of /t/[id]; it needs a public link, so an unpublished event goes back to 發布. */
export default async function PosterPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);

  if (id === null) notFound();

  const snapshot = await loadTournamentRenderSnapshot(id, user.id);

  if (snapshot === null) notFound();

  const { tournament, schedule } = snapshot;

  if (!tournament.isPublic) redirect(`/t/${id}/publish`);

  return <PosterSheet
    tournamentId={id}
    name={tournament.name}
    slug={tournament.publicSlug}
    subtitle={posterSubtitle(schedule.days.map((day) => day.date), tournament.venue)} />;
}
