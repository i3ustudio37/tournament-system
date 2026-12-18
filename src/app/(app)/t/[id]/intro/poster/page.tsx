import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { readOwnerIntro } from '@/lib/intro/owner-read';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { buildDivisionSummaries, buildTournamentSummary } from '@/lib/stages/summary';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { IntroPosterSheet } from './IntroPosterSheet';
import '../../publish/poster/poster.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '列印宣傳單 · 賽事資訊', robots: { index: false, follow: false } };

export default async function IntroPosterPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const id = parseTournamentId(rawId);
  if (id === null) notFound();
  const owner = await readOwnerIntro(id);
  if (owner === null) notFound();
  if (!owner.public) redirect(`/t/${id}?step=resources&sub=intro`);
  const snapshot = await loadTournamentRenderSnapshot(id, user.id);
  if (!snapshot) notFound();

  const { stages, schedule } = snapshot;
  const summaries = schedule.divisions.length === 0
    ? [{ ...buildTournamentSummary(stages), divisionName: '' }]
    : buildDivisionSummaries(schedule.divisions, stages);
  const stageSummaries = summaries.flatMap(({ divisionName, stages }) =>
    stages.map(({ id, name, displayFormatLabel, formatLine, webFormatLine }) => ({
      id,
      name: summaries.length > 1 ? `${divisionName} · ${name}` : name,
      displayFormatLabel,
      formatLine: webFormatLine ?? formatLine,
    })),
  );

  return <IntroPosterSheet tournamentId={id} intro={owner.intro} stageSummaries={stageSummaries} />;
}
