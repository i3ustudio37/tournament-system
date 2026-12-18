import { notFound, redirect } from 'next/navigation';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { legacyScheduleTarget } from '@/lib/stages/legacy-schedule-routing';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import type { ScheduleQuery } from './model';

export default async function LegacySchedulePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ScheduleQuery>;
}) {
  const [user, { id: rawId }, query] = await Promise.all([requireUser(), params, searchParams]);
  const id = parseTournamentId(rawId);
  if (id === null) notFound();

  const snapshot = await loadTournamentRenderSnapshot(id, user.id);
  if (snapshot === null) notFound();

  const { tournament, schedule } = snapshot;
  redirect(legacyScheduleTarget(tournament.id, query, schedule.days, schedule.divisions));
}
