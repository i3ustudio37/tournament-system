import { summaryFixture } from '../summary/fixture';

const division = summaryFixture.schedule.divisions[0];
export const stageSummaryFixture = {
  divisionId: division.id,
  divisionName: division.name,
  tournamentName: summaryFixture.tournament.name,
  rosterCount: summaryFixture.teams.filter(({ divisionId }) => divisionId === division.id).length,
  stages: summaryFixture.stages.filter(({ divisionId }) => divisionId === division.id).map(({ id, name, config }) => ({
    clientKey: id, existingStageId: id, name, config,
  })),
};
