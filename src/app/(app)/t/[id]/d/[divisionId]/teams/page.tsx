import type { Metadata } from 'next';
import { readRosterConfirmations } from '@/lib/teams/roster-confirmation';
import { resolveDivisionRoute } from '../../../division-routing';
import { DivisionTeamsView } from './DivisionTeamsView';

export const metadata: Metadata = { title: '隊伍名單 · 賽事資訊' };

/** Session and roster data are read for every request. */
export const dynamic = 'force-dynamic';

export default async function DivisionTeamsPage({ params }: {
  params: Promise<{ id: string; divisionId: string }>;
}) {
  const context = await resolveDivisionRoute(params);
  const rosterConfirmations = await readRosterConfirmations(context.tournament.id);
  return <DivisionTeamsView {...context} rosterConfirmations={rosterConfirmations} />;
}
