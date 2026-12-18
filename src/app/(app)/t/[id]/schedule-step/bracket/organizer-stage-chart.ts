import { buildCharts, type RoundRobinGroup, type StageChart } from '@participant/model/bracket';
import { buildLookup } from '@participant/model/view';
import { buildOpsView, type OpsData } from '@/lib/board/ops-model';
import { toBoardPublicSnapshot } from '@/lib/board/public-shape';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import type { PublicTournamentV1 } from '@/lib/public/contract/v1';
import { roundRobinCycles } from '../../bracket/round-robin-cycle-model';

export interface OrganizerRoundRobinCycles {
  defaultCycle: number;
  groupsByCycle: RoundRobinGroup[][];
}

export function buildOrganizerRoundRobinCycles(
  chart: Extract<StageChart, { kind: 'round_robin' }>,
  snapshot: PublicTournamentV1,
  cycles: NonNullable<ReturnType<typeof roundRobinCycles>>,
): OrganizerRoundRobinCycles {
  const stages = snapshot.stages.filter(stage => stage.id === chart.key);
  const lookup = buildLookup(snapshot);
  const matchesByCycle: PublicTournamentV1['matches'][] = Array.from({ length: cycles.cycleCount }, () => []);
  for (const match of snapshot.matches) {
    const cycle = cycles.byMatchId.get(match.id);
    if (cycle !== undefined) matchesByCycle[cycle - 1]?.push(match);
  }

  const playable = matchesByCycle.map(matches => matches.filter(match => !match.bye && !match.voided));
  const live = playable.findIndex(matches => matches.some(match => !match.reserved && match.status === 'playing'));
  const unfinished = playable.findIndex(matches => matches.length === 0 || matches.some(match => match.status !== 'done'));
  const defaultCycle = live >= 0 ? live + 1 : unfinished >= 0 ? unfinished + 1 : cycles.cycleCount;

  const groupsByCycle = matchesByCycle.map(matches => {
    const [cycleChart] = buildCharts({ ...snapshot, stages, matches }, lookup);
    const groups = cycleChart?.kind === 'round_robin' ? cycleChart.groups : [];
    // Keep the roster and order of the complete stage when a cycle has missing fixtures.
    return chart.groups.map(group => {
      const cycleGroup = groups.find(entry => entry.groupNo === group.groupNo);
      const indices = new Map(cycleGroup?.teams.map((team, index) => [team.teamId, index]));
      return {
        ...group,
        cells: group.teams.map(row => group.teams.map(column =>
          cycleGroup?.cells[indices.get(row.teamId) ?? -1]?.[indices.get(column.teamId) ?? -1] ?? null,
        )),
      };
    });
  });
  return { defaultCycle, groupsByCycle };
}

export function buildOrganizerStageChart(snapshot: TournamentRenderSnapshot, opsData: OpsData, stageId: string) {
  const stage = snapshot.stages.find(entry => entry.id === stageId);
  const cycles = stage?.format === 'round_robin'
    ? roundRobinCycles(stage, snapshot.matches.filter(match => match.stageId === stageId))
    : undefined;
  const publicSnapshot = cycles && toBoardPublicSnapshot(snapshot, opsData);
  const ops = buildOpsView(snapshot, opsData, undefined, publicSnapshot);
  const chart = ops.charts?.find(entry => entry.key === stageId);
  const multiCycle = chart?.kind === 'round_robin' && publicSnapshot && cycles
    ? buildOrganizerRoundRobinCycles(chart, publicSnapshot, cycles)
    : undefined;

  return { ops, chart, multiCycle };
}
