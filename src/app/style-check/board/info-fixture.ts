import type { InfoView } from '@/lib/board/info-model';
import type { BoardProps } from '@/app/(board)/board/[id]/Board';
import { buildBoardFormat } from '@/lib/board/format-model';
import { buildBoardData } from '@/lib/board/model';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { toBoardPublicSnapshot } from '@/lib/board/public-shape';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { opsBoardFixture, opsFixture } from './ops-fixture';
import { boardStates } from './fixture';

const groups = [
  { divisionId: 'open', divisionName: '公開組', names: ['雷霆隊', '北辰隊', '銀狐隊', '曙光隊', '旋風隊', '白浪隊', '金鋼隊', '赤焰隊'] },
  { divisionId: 'senior', divisionName: '長青組', names: ['仁愛隊', '安和隊', '福壽隊', '常青隊', '百齡隊', '晚晴隊', '康寧隊', '頤年隊'] },
  { divisionId: 'junior', divisionName: '國小組', names: ['雲夏國小', '雲泉國小', '雲冬國小'] },
];
const teams = groups.map(({ names, ...group }) => ({ ...group, teams: names.map((name) => ({ id: name, name, withdrawn: false })) }));
const info: InfoView = {
  teams,
  pages: Object.fromEntries(teams.flatMap((group) => group.teams.map((team) => [team.id, { withdrawn: false, id: team.id, name: team.name, divisionId: group.divisionId, label: `${group.divisionName} 預賽 B 組`, record: { won: 0, drawn: 0, lost: 1 }, pointsFor: 6, pointsAgainst: 13,
    matches: [
      { matchId: 'senior-5', matchNo: 5, stageLabel: '預賽 B 組', opponentName: '百齡隊', state: 'dn', score: { own: 6, other: 13 }, result: '負' },
      { matchId: 'senior-16', matchNo: 16, stageLabel: '預賽 B 組', opponentName: '康寧隊', state: 'no', score: null, result: null },
      { matchId: 'senior-17', matchNo: 17, stageLabel: '預賽 B 組', opponentName: '頤年隊', state: 'no', score: null, result: null },
    ], next: { matchId: 'senior-16', matchNo: 16, stageLabel: '預賽 B 組', opponentName: '康寧隊', state: 'no', score: null, result: null },
  }]))),
  awards: [
    { divisionId: 'open', divisionName: '公開組', state: 'done', rows: ['雷霆隊', '赤焰隊', '曙光隊', '旋風隊'].map((teamName, i) => ({ place: i + 1, teamName })) },
    { divisionId: 'junior', divisionName: '國小組', state: 'done', rows: ['雲夏國小', '雲藍國小', '雲冬國小'].map((teamName, i) => ({ place: i + 1, teamName })) },
    { divisionId: 'senior', divisionName: '長青組', state: 'playing', rows: ['—', '—', '—', '—', '頤年隊', '康寧隊', '常青隊', '晚晴隊'].map((teamName, i) => ({ place: i + 1, teamName })) },
  ],
};
export function infoFixture(board: string): Pick<BoardProps, 'data' | 'info' | 'ops' | 'initialUi'> | null {
  if (board === 'format-forfeit' || board === 'format-default') {
    const { snapshot, ops } = organizerFixture(fixtureBracketBoard());
    const stage = snapshot.stages[0];
    if (board === 'format-forfeit') {
      snapshot.stages = [{ ...stage, config: { ...stage.config, forfeitWinScore: 7 } }, ...snapshot.stages.slice(1)];
    }
    return {
      data: buildBoardData(snapshot, [], Date.parse(ops.readAt)),
      info: { teams: [], pages: {}, awards: [], format: buildBoardFormat(snapshot, toBoardPublicSnapshot(snapshot, ops)) },
      initialUi: { tab: 'info', divisionId: stage.divisionId },
    };
  }
  if (!['222', '225', '227'].includes(board)) return null;
  const data = board === '227' ? structuredClone(boardStates[227]?.data ?? boardStates[176].data) : opsBoardFixture();
  data.divisions = groups.map((group, i) => ({ id: group.divisionId, name: group.divisionName, divisionOrder: i + 1 }));
  if (board === '227') {
    const fixture = boardStates[227];
    for (const result of fixture.initialUi.searchResults ?? []) {
      const group = teams.find((group) => group.divisionName === result.divisionName)!;
      const base = info.pages['晚晴隊']!;
      info.pages[result.id] = { ...base, id: result.id, name: result.name, divisionId: group.divisionId };
    }
    return { data: fixture.data, info, ops: opsFixture, initialUi: fixture.initialUi };
  }
  return { data, info, ops: opsFixture, initialUi: { tab: 'info', infoTeam: '晚晴隊', infoView: board === '225' ? 'awards' : 'team' } };
}
