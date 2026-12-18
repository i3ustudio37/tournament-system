import { starfieldFixture } from '../_fixtures/sample-event';

export function rosterPrintFixture(stress = false) {
  const { tournament, schedule, teams } = starfieldFixture();
  const division = schedule.divisions[0];
  const roster = teams.filter(team => team.divisionId === division.id).slice(0, 17).map((team, index) => ({
    ...team,
    org: ['星杏市石球協會', '星杉市體育會', '星雪市滾球委員會'][index % 3],
    leader: '風虹君',
    manager: index % 3 === 0 ? null : '王淑芬',
    coach: '風光君',
    member1: '海青君',
    member2: '海森君',
    member3: '風雪君',
    member4: index % 4 === 0 ? '風竹君' : null,
  }));
  const teamsToPrint = stress ? roster.map((team, index) => ({
    ...team,
    name: index === 0 ? 'NOVA Knights' : team.name,
    seed: index === 0 ? 1 : null,
    org: '星竹晨星聯隊',
    leader: 'Frederick Alessandro MacDonald',
    manager: 'Margaret Rosalind Montgomery',
    coach: 'Maximiliano Pascal Beaumont',
    member1: 'Jean-Baptiste Alexandre Dupont',
    member2: 'Christopher William Richardson',
    member3: 'Isabella Katherine MacKenzie',
    member4: 'Sebastian Nathaniel Schwarzenberg',
  })) : roster;
  return { tournamentName: tournament.name, divisionName: division.name, teams: teamsToPrint };
}
