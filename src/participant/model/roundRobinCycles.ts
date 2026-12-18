import type { PublicMatchV1, PublicTournamentV1 } from '@contract/v1';
import { buildCharts, type RoundRobinGroup, type StageChart } from './bracket';
import type { Lookup } from './view';

export interface RoundRobinCycles {
  cycleCount: number;
  defaultCycle: number;
  groupsByCycle: RoundRobinGroup[][];
}

export function roundRobinCycles(snapshot: PublicTournamentV1, lookup: Lookup, chart: StageChart): RoundRobinCycles | null {
  const stage = lookup.stages.get(chart.key);
  if (chart.kind !== 'round_robin' || stage?.format !== 'round_robin') return null;
  const cycleCount = stage.cycles;
  if (cycleCount === undefined || !Number.isInteger(cycleCount) || cycleCount < 2 || cycleCount > 4) return null;

  const matchesByCycle: PublicMatchV1[][] = Array.from({ length: cycleCount }, () => []);
  for (const match of snapshot.matches) {
    if (match.stageId !== stage.id || match.bye) continue;
    const cycle = match.cycleNo;
    if (cycle === undefined || !Number.isInteger(cycle) || cycle < 1 || cycle > cycleCount) return null;
    matchesByCycle[cycle - 1].push(match);
  }
  const playable = matchesByCycle.map(matches => matches.filter(match => !match.voided));
  const live = playable.findIndex(matches => matches.some(match => !match.reserved && match.status === 'playing'));
  const unfinished = playable.findIndex(matches => matches.length === 0 || matches.some(match => match.status !== 'done'));
  const defaultCycle = live >= 0 ? live + 1 : unfinished >= 0 ? unfinished + 1 : cycleCount;

  const groupsByCycle = matchesByCycle.map(matches => {
    const [cycleChart] = buildCharts({ ...snapshot, stages: [stage], matches }, lookup);
    const cycleGroups = cycleChart?.kind === 'round_robin' ? cycleChart.groups : [];
    // Match by group number and team ID so incomplete cycles keep the full stage roster and order.
    return chart.groups.map(group => {
      const cycleGroup = cycleGroups.find(entry => entry.groupNo === group.groupNo);
      const index = new Map(cycleGroup?.teams.map((team, i) => [team.teamId, i]));
      const order = group.teams.map(team => index.get(team.teamId) ?? -1);
      return { ...group, cells: order.map(a => order.map(b => cycleGroup?.cells[a]?.[b] ?? null)) };
    });
  });
  return { cycleCount, defaultCycle, groupsByCycle };
}
