import type { AwardCard } from '@/lib/board/info-model';
import { starfieldFixture } from '../_fixtures/sample-event';

export function awardsPrintFixture() {
  const { tournament, teams } = starfieldFixture();
  const open = teams.filter(team => team.divisionId === 'open').slice(0, 4);
  const cards: AwardCard[] = [
    { divisionId: 'open', divisionName: '公開組', awardPlaces: 4, state: 'done',
      rows: open.map(({ name }, index) => ({ place: index + 1, teamName: name })) },
    { divisionId: 'women', divisionName: '女子組', awardPlaces: 3, state: 'done',
      rows: ['月影21隊', '花蓮22隊', '竹風25隊'].map((teamName, index) => ({ place: index + 1, teamName })) },
    { divisionId: 'u13', divisionName: '青少年組', awardPlaces: 3, state: 'playing', rows: [] },
    { divisionId: 'senior', divisionName: '長青組', awardPlaces: 4, state: 'playing', rows: [] },
  ];
  return { tournamentName: tournament.name, cards };
}
