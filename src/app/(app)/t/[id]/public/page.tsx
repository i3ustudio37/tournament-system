import { notFound } from 'next/navigation';
import { PublicPreviewView } from './PublicPreviewView';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { readPublicRules, type PublicRules } from '@/lib/public/rules';
import { listStageEntries, readScheduleRevision } from '@/lib/stages/repository';
import type { PublicBoard as PublicBoardData } from '@/lib/public/read';
import { listManualRankings } from '@/lib/stages/manual-rankings';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import { listAdvancementOverrides } from '@/lib/stages/advancement-overrides';
import { listDivisionAwardSettings } from '@/lib/divisions/award-settings';

export const dynamic = 'force-dynamic';

export default async function OrganizerPublicPage({ params, searchParams }: {
  params: Promise<{id:string}>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const [user, {id:rawId}, query] = await Promise.all([requireUser(), params, searchParams]);
  const id = parseTournamentId(rawId);
  if (id === null) notFound();
  const snapshot = await loadTournamentRenderSnapshot(id, user.id);
  if (!snapshot) notFound();
  const {tournament} = snapshot;
  // #14: before publishing, spectators see 規程模式 when the rules are public; after
  // publishing, the 資訊 tab gains 競賽規程. Read
  // through the same anonymous-equivalent RPC the public page uses, so the preview
  // shows exactly the whitelisted chapters (never the owner's hidden ones).
  let previewRules: PublicRules | null = null;
  if (tournament.publicSlug) {
    try {
      previewRules = await readPublicRules(tournament.publicSlug);
    } catch {
      // The board preview below still says 尚未發布; the rules page shows its own error.
      previewRules = null;
    }
  }
  // Same inputs as the public reader (overrides without reasons, award settings),
  // so the preview shows what spectators see.
  const [entries, tieResolutions, advancementOverrides, awardSettings, manualRankings] = await Promise.all([
    listStageEntries(id), listTieResolutions(id), listAdvancementOverrides(id), listDivisionAwardSettings(id), listManualRankings(id),
  ]);
  const consistent = await readScheduleRevision(id) === snapshot.revision;
  const renderedAt = new Date();
  // The common presenter receives only the same projection as the public reader.
  // This route's owner authentication never changes the public reader's policy.
  const board: PublicBoardData = {
    tournament: {
      id, name: tournament.name, venue: tournament.venue, publicSlug: tournament.publicSlug,
      units: tournament.units,
    },
    teams: snapshot.teams, stages: snapshot.stages, matches: snapshot.matches,
    entries, tieResolutions, advancementOverrides, awardSettings, manualRankings, schedule: snapshot.schedule, readAt: renderedAt.toISOString(),
  };
  return <PublicPreviewView id={id} tournament={tournament} query={query} board={board}
    previewRules={previewRules} consistent={consistent} renderedAt={renderedAt} />;
}
