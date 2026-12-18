import { cycleOfRound, cycleRounds } from '@/lib/engine/round-robin-cycles';
import { readStageConfig } from '@/lib/stages/config';
import { isPlaceholderTeamId, type MatchRecord, type StageRecord } from '@/lib/stages/types';

export function roundRobinCycles(stage: StageRecord, matches: readonly MatchRecord[]) {
  const cycleCount = readStageConfig(stage.config, stage.format).cycleCount ?? 1;
  if (cycleCount === 1) return undefined;

  const teamsByGroup = new Map<number, Set<string>>();
  let maxRound = 0;
  for (const match of matches) {
    maxRound = Math.max(maxRound, match.roundNo);
    const groupNo = match.groupNo ?? 1;
    const teams = teamsByGroup.get(groupNo) ?? new Set<string>();
    for (const id of [match.teamAId, match.teamBId]) {
      if (id !== null && !isPlaceholderTeamId(id)) teams.add(id);
    }
    teamsByGroup.set(groupNo, teams);
  }

  const rounds = cycleRounds(cycleCount, Array.from(teamsByGroup.values(), teams => teams.size), maxRound);
  const byMatchId = new Map(matches.map(match => [match.id, cycleOfRound(match.roundNo, rounds)]));
  return { cycleCount, byMatchId };
}
