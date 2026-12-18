import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail } from '@/lib/teams/repository';
import { readOwnerIntro } from '@/lib/intro/owner-read';
import { readDirectorySetting } from '@/lib/tournaments/directory-setting';
import { loadPublishOverview } from '@/lib/tournaments/publication-overview';
import { parseTournamentId } from '@/lib/tournaments/validate';

import { updateDirectorySetting } from '../actions';
import { cancelTournament, publishTournament, renameTournamentSlug } from './actions';
import { PublishControls } from './PublishControls';

export const metadata: Metadata = {
  title: '發布 · 賽事資訊',
};

export const dynamic = 'force-dynamic';

export default async function PublishPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);

  if (id === null) notFound();

  const [tournament, overview, listedInDirectory, intro] = await Promise.all([
    getTournamentDetail(id, user.id),
    loadPublishOverview(id, user.id),
    readDirectorySetting(id, user.id).catch(() => null),
    readOwnerIntro(id).catch(() => null),
  ]);

  if (tournament === null || overview === null) notFound();

  return (
    <PublishControls
      key={id}
      tournamentId={id}
      tournamentName={tournament.name}
      overview={overview}
      listedInDirectory={listedInDirectory}
      introPublic={intro?.public ?? null}
      publish={publishTournament}
      cancel={cancelTournament}
      renameSlug={renameTournamentSlug}
      saveDirectory={updateDirectorySetting}
    />
  );
}
