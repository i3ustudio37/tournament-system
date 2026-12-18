/* Source: src/app/(board)/board/[id]/charts/StageChart.tsx @ d96ea36a */
'use client';

import type { StageChart as Chart } from '@participant/model/bracket';
import type { RankGroup } from '@participant/model/rankView';
import type { StandingsView } from '@/lib/board/ops-model';
import { EliminationChart } from './EliminationChart';
import { RoundRobinChart } from './RoundRobinChart';
import type { OrganizerRoundRobinCycles } from './organizer-stage-chart';
import { SwissChart } from './SwissChart';

export interface ChartInitialUi { round?: number; region?: string; scrollTop?: number; mode?: string; page?: number; previewMatchId?: string }

export function StageChart({ chart, bronzeId, rankGroups, standings, nextRound, initialUi, multiCycle, preview = false }: { preview?: boolean;
  multiCycle?: OrganizerRoundRobinCycles; rankGroups?: RankGroup[]; initialUi?: ChartInitialUi; chart?: Chart; bronzeId?: string; standings?: StandingsView; nextRound: number | null;
}) {
  if (!chart) return null;
  if (chart.kind === 'elimination') return <EliminationChart preview={preview} rankGroups={rankGroups} initialUi={initialUi} chart={chart} bronzeId={bronzeId} />;
  if (chart.kind === 'round_robin') return <RoundRobinChart key={chart.key} initialUi={initialUi} stageId={chart.key} groups={chart.groups} multiCycle={multiCycle} />;
  return <SwissChart initialUi={initialUi} rounds={chart.rounds} standings={standings} nextRound={nextRound} />;
}
