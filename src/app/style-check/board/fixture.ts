import { callModeReducer, emptyCallMode, type CallModeState } from '@/lib/board/call-mode';
import type { BoardInitialUi } from '@/app/(board)/board/[id]/Board';
import { matchTitle } from '@participant/model/match-title';
import { scoreFeedback } from '@/lib/board/score-feedback';
import { propagationBlockMessage } from '@/lib/stages/propagate';
import { buildBoardData, findTeams, type BoardData, type BoardMatch } from '@/lib/board/model';
import { NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import type { StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

export const fixtureNow = Date.parse('2026-11-12T10:42:00+08:00');
export function boardFixture(courtCount: number, now = fixtureNow): BoardData {
  const courts = Array.from({ length: courtCount }, (_, index) => index + 1);
  let serial = 0;
  const make = (court: number, a: string, b: string, status: BoardMatch['boardStatus'], minute = '10:00', divisionOrder = 1, round = 3): BoardMatch => {
    serial++;
    const stageName = divisionOrder === 1 ? '預賽' : '';
    const title = matchTitle({ stageName, format: 'swiss', roundNo: round });
    return {
      id: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`, stageId: `stage-${divisionOrder}`,
      matchKey: `swiss:r${round}:m${serial}`, teamAId: `team-${a}`, teamBId: `team-${b}`,
      divisionId: `division-${divisionOrder}`, divisionOrder, divisionName: ['公開組', '國小組', '長青組'][divisionOrder - 1],
      divisionLabel: null, stageName, stageOrder: 1,
      matchNo: serial, matchNoLabel: `#${serial}`, label: `第 ${round} 輪`, fullLabel: `第 ${round} 輪 · #${serial}`,
      teamA: a, teamB: b, timeLabel: minute, scheduledAt: `2026-11-12T${minute}:00+08:00`, exactTime: true,
      actualStartedAt: status === 'lv' ? new Date(now - (court === 1 ? 34 : court === 2 ? 28 : court === 5 ? 41 : court === 8 ? 19 : 37) * 60_000).toISOString() : null,
      court, minute: 600, mode: 'open', pointsToWin: 13, endsLimit: 0,
      scoreA: status === 'dn' ? 6 : null, scoreB: status === 'dn' ? 13 : null, endScores: null,
      status: status === 'dn' ? 'done' : status === 'lv' ? 'playing' : 'pending', conditional: false,
      availability: { kind: status === 'dn' ? 'done' : 'ready' },
      boardStatus: status, roundLabel: title.title, startRoundLabel: title.round ?? title.title,
      callGroupKey: `division-${divisionOrder}-${`${stageName} R${round}`.trim()}`,
      allowedCourts: courts, allowDraws: false,
    };
  };
  const matches = [
    ...Array.from({ length: 8 }, (_, index) => make(index % courtCount + 1, `晨光${index + 1}隊`, `星河${index + 1}隊`, 'dn', '09:00', index < 4 ? 1 : 2, 1)),
    ...Array.from({ length: 6 }, (_, index) => make(index % courtCount + 1, `青山${index + 1}隊`, `遠峰${index + 1}隊`, 'dn', '09:30', index < 3 ? 1 : 2, 2)),
    make(1, '雲葉市飛鷹滾球俱樂部', '星泉星河運動社', 'lv'),
    make(2, '旋風隊', '金鋼隊', 'lv'), make(3, '赤焰隊', '白浪隊', 'wt'), make(5, '銀狐隊', '北辰隊', 'lv'),
    ...(courtCount >= 8 ? [make(7, '雲夏國小', '雲藍國小', 'dn', '10:00', 2, 2), make(8, '雲冬國小', '星雲國小', 'lv', '10:00', 2, 2)] : []),
    ...(courtCount >= 10 ? [make(10, '星海國小', '星夏國小', 'wt', '10:00', 2, 2)] : []),
    ...(courtCount >= 14 ? [make(14, '仁愛隊', '安和隊', 'lv', '10:20', 3, 2)] : []),
    ...[[4, '雷霆隊', '曙光隊'], [6, '青峰隊', '戊辰隊'], [9, '天鷹隊', '鐵球隊'], [16, '海風隊', '銀狐隊'], [12, '金沙灣滾球隊', '松濤山滾球隊'], [7, '雲泉國小', '星冬國小'], [15, '雲藍國小', '雲冬國小'], [13, '雲夏國小', '星虹國小']].filter(([court]) => Number(court) <= courtCount).map(([court, a, b]) => make(Number(court), String(a), String(b), 'no', '10:50', Number(court) >= 7 && [7, 15, 13].includes(Number(court)) ? 2 : 1, [7, 15, 13].includes(Number(court)) ? 3 : 4)),
    ...[[15, '百齡隊', '常青隊'], [16, '晚晴隊', '康寧隊'], [3, '福壽隊', '頤年隊']].filter(([court]) => Number(court) <= courtCount).map(([court, a, b]) => make(Number(court), String(a), String(b), 'no', '11:20', 3, 3)),
  ];
  return {
    tournamentId: 'synthetic', name: '第 12 屆星芽盃全國滾球錦標賽', published: true, revision: 1,
    renderedAt: now, days: ['2026-11-12', '2026-11-13'], courts: courts.map((courtNo) => ({ courtNo, disabled: false })),
    divisions: ['公開組', '國小組', '長青組'].map((name, index) => ({ id: `division-${index + 1}`, name, divisionOrder: index + 1 })),
    matches: matches.map((match) => {
      const labels: Record<string, number> = { '雲葉市飛鷹滾球俱樂部': 17, '旋風隊': 18, '赤焰隊': 19, '銀狐隊': 20, '雲夏國小': match.boardStatus === 'dn' ? 9 : 15, '雲冬國小': 10, '星海國小': 11, '仁愛隊': 6, '雷霆隊': 25, '青峰隊': 26, '天鷹隊': 27, '海風隊': 28, '金沙灣滾球隊': 29, '雲泉國小': 13, '雲藍國小': 14, '百齡隊': 9, '晚晴隊': 10, '福壽隊': 11 };
      const matchNo = labels[match.teamA] ?? match.matchNo;
      return { ...match, matchNo, matchNoLabel: `#${matchNo}` };
    }),
  };
}

/** O5 sample: live semifinal and two concurrent medal matches, plus called Swiss matches. */
export function boardTitleFixture(): BoardData {
  const base = boardFixture(16);
  const [live, called, final, bronze] = ['旋風隊', '赤焰隊', '雷霆隊', '青峰隊']
    .map((name) => base.matches.find(({ teamA }) => teamA === name)!);
  const swiss: StageRecord = { id: 'swiss', divisionId: 'division-1', stageOrder: 1, name: '預賽', format: 'swiss', config: { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE }, status: 'active' };
  const elimination = { ...swiss, id: 'elimination', stageOrder: 2, name: '淘汰賽', format: 'single_elim' as const, config: defaultStageConfig('single_elim') };
  const matches = [
    { match: live, stage: elimination, matchKey: 'se:r3:m1', roundNo: 3 },
    { match: called, stage: swiss, matchKey: 'swiss:r2:m1', roundNo: 2 },
    { match: final, stage: elimination, matchKey: 'se:r4:m1', roundNo: 4 },
    { match: bronze, stage: elimination, matchKey: 'pl:p3-4', roundNo: 4 },
  ].map(({ match, stage, matchKey, roundNo }) => ({
    id: match.id, stageId: stage.id, matchKey, roundNo, groupNo: null, teamAId: match.teamAId, teamBId: match.teamBId,
    scoreA: match.scoreA, scoreB: match.scoreB, matchNo: match.matchNo, courtNo: match.court,
    scheduledAt: match.scheduledAt, actualStartedAt: match.actualStartedAt, endScores: null, exactTime: true,
    conditional: false, status: match.status,
  }));
  const roster = [live, called, final, bronze].flatMap((match) => [match.teamA, match.teamB]);
  const snapshot = {
    tournament: { id: base.tournamentId, name: base.name, venue: null, publicSlug: 'synthetic', isPublic: false, publishedAt: '2026-11-12T00:00:00+08:00', createdAt: '2026-11-12T00:00:00+08:00', units: {}, teamCount: roster.length, stageCount: 2 },
    revision: base.revision,
    schedule: {
      days: [{ id: 'day', date: base.days[0], dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }],
      courts: base.courts.map(({ courtNo }) => ({ id: String(courtNo), courtNo, name: null })),
      divisions: [{ ...base.divisions[0], courtNos: base.courts.map(({ courtNo }) => courtNo), dayIndexes: [0], dayWindows: [] }],
    },
    stages: [swiss, elimination],
    teams: roster.map((name, i) => ({ ...EMPTY_TEAM_STAFF, id: `team-${name}`, divisionId: swiss.divisionId, name, org: null, seed: null, teamNo: i + 1 })),
    matches,
  };
  return buildBoardData(snapshot, [{
    tournamentId: base.tournamentId, matchId: called.id, divisionId: swiss.divisionId, courtNo: called.court!,
    originalCourtNo: null, batchId: 'fixture', calledAt: called.scheduledAt!, calledBy: 'fixture',
  }], fixtureNow);
}

/** Fixed canvas states. Six courts changes only the court list, as in board 172. */
function canvasFixture(courtCount = 16): BoardData {
  const data = boardFixture(16);
  return { ...data, courts: data.courts.slice(0, courtCount).map((court) => ({ ...court, disabled: court.courtNo === 11 })) };
}
function callFixture(board: number): { data: BoardData; initialUi: { callMode: CallModeState; scheduleScrollTop: number } } {
  const data = canvasFixture();
  const byTeam = (team: string) => data.matches.find((m) => m.teamA === team)!;
  let callMode = callModeReducer(emptyCallMode, { type: 'enter', source: board === 254 ? 'court' : 'batch', courtNo: 4, day: '2026-11-12' }, data);
  const toggle = (team: string) => { callMode = callModeReducer(callMode, { type: 'toggle', matchId: byTeam(team).id }, data); };
  const pick = (team: string, courtNo: number) => {
    callMode = callModeReducer(callMode, { type: 'pick', matchId: byTeam(team).id }, data);
    callMode = callModeReducer(callMode, { type: 'court', courtNo, day: '2026-11-12' }, data);
  };
  if ([174, 255, 266, 267, 258].includes(board)) {
    for (const team of ['雷霆隊', '青峰隊', '雲泉國小', '天鷹隊', '雲夏國小', '金沙灣滾球隊']) {
      // The finished school match shares a name with the later pending one.
      const match = data.matches.find((m) => m.teamA === team && m.boardStatus === 'no')!;
      callMode = callModeReducer(callMode, { type: 'toggle', matchId: match.id }, data);
    }
    pick('金沙灣滾球隊', 16);
    if ([255, 266, 267].includes(board)) callMode = callModeReducer(callMode, { type: 'pick', matchId: byTeam('天鷹隊').id }, data);
    if ([266, 267].includes(board)) callMode = callModeReducer(callMode, { type: 'court', courtNo: 3, day: '2026-11-12' }, data);
    if (board === 267) callMode = callModeReducer(callMode, { type: 'confirm-swap' }, data);
  }
  if (board === 256) {
    for (const team of ['雷霆隊', '青峰隊', '海風隊', '金沙灣滾球隊']) toggle(team);
    callMode = { ...callMode, entries: callMode.entries.map((e) => e.matchId === byTeam('金沙灣滾球隊').id ? { ...e, courtNo: null } : e) };
  }
  return { data, initialUi: { callMode, scheduleScrollTop: 470 } };
}
function panelFixture(board: number, forfeitWinScore?: number, forfeitLoseScore?: number): { data: BoardData; initialUi: BoardInitialUi } {
  const data = canvasFixture();
  const court = [177, 183, 184, 188].includes(board) ? 3 : [181, 182].includes(board) ? 8 : [185, 186, 187, 190].includes(board) ? 7 : 1;
  const match = data.matches.find((m) => m.court === court && m.scheduledAt?.includes('10:00'))!;
  if (forfeitWinScore !== undefined) match.forfeitWinScore = forfeitWinScore;
  if (forfeitLoseScore !== undefined) match.forfeitLoseScore = forfeitLoseScore;
  const ui: NonNullable<BoardInitialUi['panel']>['ui'] = {
    view: board === 181 ? 'forfeit' : board === 182 ? 'forfeit-confirm' : board === 183 ? 'move' : board === 184 ? 'move-confirm' : board === 188 ? 'cancel' : board === 190 ? 'rollback' : [186, 187].includes(board) ? 'score' : undefined,
    ...([178, 179, 189, 209].includes(board) ? { a: 13, b: [179, 209].includes(board) ? 8 : null } : {}),
    ...(board === 180 ? { a: 9, b: 9 } : {}),
    ...([186, 187, 190].includes(board) ? { a: 13, b: 6 } : {}),
    ...(board === 184 ? { targetCourt: 9 } : {}),
    ...(board === 187 ? { error: propagationBlockMessage(data.matches.filter((candidate) => ['雲泉國小', '雲藍國小'].includes(candidate.teamA) && candidate.boardStatus === 'no').map((candidate) => ({ stageName: candidate.divisionName ?? '國小組', matchKey: candidate.matchKey }))) } : {}),
  };
  return { data, initialUi: { panel: { matchId: match.id, ui }, offline: board === 209 } };
}
function savedFixture(): { data: BoardData; initialUi: BoardInitialUi } {
  const data = canvasFixture();
  const match = { ...data.matches.find((m) => m.teamA === '赤焰隊')!, boardStatus: 'lv' as const, status: 'playing' as const };
  const saved = scoreFeedback(match, 13, 7, fixtureNow, data.revision);
  data.matches = data.matches.map((m) => m.id === match.id ? saved.match : m);
  return { data, initialUi: { feedback: [saved], freezeFeedback: true } };
}
function searchFixture(board: number): { data: BoardData; initialUi: BoardInitialUi } {
  const data = canvasFixture();
  let searchResults = findTeams(data.matches, '北').filter((team) => ['北辰隊', '星雲國小'].includes(team.name));
  if (board === 227) {
    const base = data.matches.find((m) => m.teamA === '雷霆隊')!;
    // Canvas 227 supplies a search result whose fixture is outside the visible schedule.
    searchResults = findTeams([...data.matches, { ...base, id: '00000000-0000-4000-8000-999999999999', teamAId: 'team-星星國小', teamA: '星星國小', teamBId: null, teamB: '待定', divisionName: '國小組', divisionId: 'division-2', court: 4 }], '北').filter((team) => ['北辰隊', '星雲國小', '星星國小'].includes(team.name));
  }
  return { data, initialUi: { search: '北', searchOpen: true, searchResults, searchWidth: board === 175 ? 340 : 400, ...(board === 175 ? { highlight: 5 } : {}) } };
}
function startFixture(): { data: BoardData; initialUi: BoardInitialUi } {
  const data = canvasFixture();
  const startMatches = data.matches.filter((m) => m.boardStatus === 'wt' || (m.boardStatus === 'no' && [4, 6, 9].includes(m.court!)))
    .map((m) => ({ ...m, boardStatus: 'wt' as const, status: 'pending' as const })).sort((a, b) => a.court! - b.court!);
  return { data, initialUi: { startMatches, startSelected: startMatches.filter((m) => m.court !== 9).map((m) => m.id) } };
}
function liveFixture(): { data: BoardData; initialUi: BoardInitialUi } {
  const data = canvasFixture(5);
  const teams = ['雲葉市飛鷹滾球俱樂部', '旋風隊', '赤焰隊', '雲冬國小', '仁愛隊'];
  data.matches = teams.map((team, i) => ({ ...data.matches.find((m) => m.teamA === team)!, court: i + 1, boardStatus: i === 0 || i === 3 ? 'lv' : i === 1 ? 'wt' : 'no', actualStartedAt: i === 3 ? new Date(fixtureNow - 12 * 60000).toISOString() : data.matches.find((m) => m.teamA === team)!.actualStartedAt }));
  return { data, initialUi: { courtsOnly: true } };
}
export const boardStates: Record<number, { data: BoardData; initialUi: BoardInitialUi }> = {
  215: { data: canvasFixture(), initialUi: {} },
  172: { data: canvasFixture(6), initialUi: {} },
  173: { data: canvasFixture(), initialUi: {} },
  263: { data: canvasFixture(), initialUi: { divisionId: 'division-1' } },
  265: { data: canvasFixture(), initialUi: {} },
  254: callFixture(254), 174: callFixture(174), 255: callFixture(255), 266: callFixture(266),
  267: callFixture(267), 256: callFixture(256), 257: callFixture(257), 258: callFixture(258),
  ...Object.fromEntries([177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 209].map((board) => [board, panelFixture(board)])),
  282: panelFixture(182, 7, 3),
  175: searchFixture(175), 227: searchFixture(227), 176: liveFixture(),
  260: savedFixture(), 269: savedFixture(), 192: startFixture(),
  208: { data: canvasFixture(), initialUi: { offline: true } },
};
