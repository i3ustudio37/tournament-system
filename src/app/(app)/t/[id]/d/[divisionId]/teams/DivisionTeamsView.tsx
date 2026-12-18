import { teamCapWarning } from '@/lib/divisions/details-draft';
import { nextStepForDivisionStep, type OrganizerFlowDivision } from '@/lib/organizer-flow';
import { teamsNextStepVisible } from '@/lib/teams/flow';
import { type readRosterConfirmations, rosterConfirmedFor } from '@/lib/teams/roster-confirmation';
import { MAX_TEAMS, MAX_EVENT_TEAMS } from '@/lib/teams/types';
import { PrintRosterSheet } from '../../../teams/PrintRosterSheet';
import { TeamsStepWorkspace } from '../../../teams/TeamsStepWorkspace';

import type { DivisionRouteContext } from '../../../division-routing';

export function DivisionTeamsView({
  tournament, division, divisions, snapshot, rosterConfirmations, specimenMode = false,
}: DivisionRouteContext & { rosterConfirmations: Awaited<ReturnType<typeof readRosterConfirmations>>; specimenMode?: boolean }) {
  const divisionsWithStages = divisions.filter((item) => item.stageCount > 0).map((item) => item.name);
  const teams = snapshot.teams.filter((team) => team.divisionId === division.id);
  const atLimit = teams.length >= MAX_TEAMS || tournament.teamCount >= MAX_EVENT_TEAMS;
  // 規程的隊數上限只提醒，不擋新增（#14 計畫 §2.2）。
  const teamCap = snapshot.schedule.divisions.find((entry) => entry.id === division.id)?.details?.teamCap;
  const overCap = teamCapWarning(division.name, teams.length, teamCap);

  const flowDivisions: OrganizerFlowDivision[] = divisions.map((item) => {
    const confirmed = rosterConfirmedFor(rosterConfirmations, item.id);
    return {
      id: item.id,
      divisionOrder: item.divisionOrder,
      name: item.name,
      teamCount: snapshot.teams.filter((team) => team.divisionId === item.id).length,
      stageCount: item.stageCount,
      matchCount: 0,
      completedMatchCount: 0,
      ...(confirmed !== undefined ? { rosterConfirmed: confirmed } : {}),
    };
  });

  const nextTarget = teamsNextStepVisible({ published: tournament.isPublic })
    ? nextStepForDivisionStep('teams', tournament.id, flowDivisions, division.id, {
        rosterConfirmationReadable: rosterConfirmations.readable,
      })
    : null;

  const currentConfirmed = rosterConfirmedFor(rosterConfirmations, division.id) === true;

  return (
    <>
      <TeamsStepWorkspace
        specimenMode={specimenMode}
        tournamentId={tournament.id}
        division={{ id: division.id, name: division.name, stageCount: division.stageCount }}
        teams={teams}
        totalTournamentTeamCount={tournament.teamCount}
        divisionsWithStages={divisionsWithStages}
        overCap={overCap}
        atLimit={atLimit}
        isPublished={tournament.isPublic}
        rosterConfirmed={currentConfirmed}
        rosterConfirmationReadable={rosterConfirmations.readable}
        nextTarget={nextTarget}
      />
      <PrintRosterSheet tournamentName={tournament.name} divisionName={division.name} teams={teams} />
    </>
  );
}
