import { notFound, redirect } from 'next/navigation';
import { legacyDivisionBracketTarget } from '@/lib/stages/legacy-schedule-routing';
import { resolveDivisionRoute } from '../../../division-routing';

export default async function LegacyDivisionBracketPage({ params }: {
  params: Promise<{ id: string; divisionId: string }>;
}) {
  const { tournament, division, divisions } = await resolveDivisionRoute(params);
  const href = legacyDivisionBracketTarget(tournament.id, division.id, divisions);
  if (href === null) notFound();
  redirect(href);
}
