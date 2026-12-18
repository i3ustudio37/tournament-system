import 'server-only';

import { cache } from 'react';
import type { loadPreparationData } from '@/lib/preparation-data';
import { listCurrentDrawSnapshots } from '@/lib/stages/repository';
import { buildScheduleOverview } from '@/lib/stages/schedule-overview';

export const loadScheduleDrawSnapshots = cache(listCurrentDrawSnapshots);

export const loadScheduleOverview = cache(async (preparation: NonNullable<Awaited<ReturnType<typeof loadPreparationData>>>) => {
  const { tournament, teams, stages, matches, schedule } = preparation.snapshot;
  return buildScheduleOverview({
    tournamentId: tournament.id, teams, stages, matches, schedule, readiness: preparation.readiness,
    drawSnapshots: await loadScheduleDrawSnapshots(tournament.id),
  });
});
