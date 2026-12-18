import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { SummaryView } from './SummaryView';

export const metadata: Metadata = {
  title: '賽制摘要 · 賽事資訊',
};

/** Reads the session cookie and the stages on every render. */
export const dynamic = 'force-dynamic';

/**
 * The 賽制摘要 the director prints and posts at the venue.
 *
 * Every word of it is generated from `stages.config` by
 * `buildTournamentSummary` — the same module the public scoreboard renders — so
 * the sheet on the wall and the page on a player's phone cannot disagree about
 * the points cap, the time limit or how many teams go through. A hand-written
 * summary is a second source of truth for the rules, and the day it drifts is
 * the day somebody is told the wrong thing at the piste.
 */
export default async function SummaryPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);

  if (id === null) notFound();

  const renderSnapshot = await loadTournamentRenderSnapshot(id, user.id);

  if (renderSnapshot === null) notFound();

  return <SummaryView renderSnapshot={renderSnapshot} />;
}
