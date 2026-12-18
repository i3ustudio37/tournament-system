import { starfieldFixture } from '../_fixtures/sample-event';

export function swissPrintFixture() {
  const { tournament, schedule, teams, stages, matches, entries } = starfieldFixture();
  const swiss = stages.find(stage => stage.format === 'swiss')!;
  const swissMatches = matches.filter(match => match.stageId === swiss.id);
  const wins = new Map<string, number>();
  for (const match of swissMatches) {
    if (match.roundNo >= 3 || match.scoreA === null || match.scoreB === null) continue;
    const winner = match.scoreA > match.scoreB ? match.teamAId : match.teamBId;
    if (winner) wins.set(winner, (wins.get(winner) ?? 0) + 1);
  }

  // Float a pair across two records in the last round so the sample exercises both marked B cells.
  const roundThree = swissMatches.filter(match => match.roundNo === 3);
  const recordB = (match: (typeof roundThree)[number]) => wins.get(match.teamBId ?? '') ?? 0;
  const high = roundThree.find(match => recordB(match) === 2);
  const low = roundThree.find(match => recordB(match) === 1);
  const printedMatches = swissMatches.map(match => match === high && low ? { ...match, teamBId: low.teamBId }
    : match === low && high ? { ...match, teamBId: high.teamBId } : match);

  return {
    division: schedule.divisions[0], stageId: swiss.id, stages: [swiss], matches: printedMatches, teams, entries,
    tournamentName: tournament.name, venue: tournament.venue, eventDates: schedule.days.map(day => day.date),
  };
}
