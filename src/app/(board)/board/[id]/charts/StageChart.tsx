'use client';

import type { RankGroup } from '@participant/model/rankView';
import type { BoardStageChart, StandingsView } from '@/lib/board/ops-model';
import { EliminationChart } from './EliminationChart';
import { RoundRobinChart } from './RoundRobinChart';
import { SwissChart } from './SwissChart';

export interface ChartInitialUi { round?: number; region?: string; scrollTop?: number; mode?: string; page?: number }

export function StageChart({ chart, bronzeId, rankGroups, standings, nextRound, onMatch, onDrawNext, initialUi, preview = false }: { preview?: boolean;
  rankGroups?: RankGroup[]; initialUi?: ChartInitialUi; chart?: BoardStageChart; bronzeId?: string; standings?: StandingsView; nextRound: number | null;
  onMatch: (id: string) => void; onDrawNext: (round: number) => void;
}) {
  if (!chart) return null;
  if (chart.kind === 'elimination') return <EliminationChart preview={preview} rankGroups={rankGroups} initialUi={initialUi} chart={chart} bronzeId={bronzeId} onMatch={onMatch} />;
  if (chart.kind === 'round_robin') return <RoundRobinChart key={chart.key} initialUi={initialUi} stageId={chart.key} groups={chart.groups} cycles={chart.cycles} onMatch={onMatch} />;
  return <SwissChart initialUi={initialUi} rounds={chart.rounds} standings={standings} nextRound={nextRound} onMatch={onMatch} onDrawNext={onDrawNext} />;
}
