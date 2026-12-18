import type { Division } from '@/lib/divisions/types';
import { placementSeedsForStageData } from '@/lib/stages/propagate';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { buildStageSections } from '../model';
import type { PrintBracketSheetsProps } from '../PrintBracketSheets';

type BuildBracketPrintInput = Pick<PrintBracketSheetsProps, 'tournamentName' | 'venue' | 'eventDates'> & {
  division: Pick<Division, 'id' | 'name'>;
  stageId?: string;
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly Pick<TeamRecord, 'id' | 'name' | 'divisionId' | 'teamNo'>[];
  entries?: Parameters<typeof placementSeedsForStageData>[0];
  now?: Date | null;
};

export function buildBracketPrint({
  division, stageId, stages, matches, teams, entries, now = null, tournamentName, venue, eventDates,
}: BuildBracketPrintInput): PrintBracketSheetsProps {
  const divisionStages = stages.filter(stage => stage.divisionId === division.id);
  const stageIds = new Set(divisionStages.map(stage => stage.id));
  const divisionMatches = matches.filter(match => stageIds.has(match.stageId));
  const divisionTeams = teams.filter(team => team.divisionId === division.id);
  // Earlier stages still resolve advancement sources for the selected stage.
  const sections = buildStageSections({
    stages: divisionStages,
    matches: divisionMatches,
    teamNames: new Map(divisionTeams.map(team => [team.id, team.name])),
    teamOrder: divisionTeams.map(team => team.id),
    placementSeedsByStage: entries && placementSeedsForStageData(
      entries.filter(entry => stageIds.has(entry.stageId)), divisionTeams,
    ),
  }, now, { includeRoundRobinCycles: true }).filter(section => stageId === undefined || section.stage.id === stageId);

  return {
    sections, matches: stageId === undefined ? divisionMatches : divisionMatches.filter(match => match.stageId === stageId), teams: divisionTeams,
    tournamentName, divisionName: division.name, venue, eventDates,
  };
}
