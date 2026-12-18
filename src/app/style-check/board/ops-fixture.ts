import type { OpsView, StageListRow } from '@/lib/board/ops-model';
import { boardStates } from './fixture';

const stage = (stageId: string, divisionName: string, stageName: string, played: number, total: number, extra: Partial<StageListRow> = {}): StageListRow => ({
  divisionId: divisionName, stageId, divisionName, stageName, played, total, format: stageName === '瑞士制' ? 'swiss' : 'round_robin',
  state: played === 0 ? 'idle' : played === total ? 'done' : 'playing', pending: false, submitted: false, nextStageId: null, nextRound: null, finishedRound: null, ...extra,
});
export const opsFixture: OpsView = {
  list: { today: { played: 112, total: 180 }, stages: [
    stage('open-final', '公開組', '決賽', 5, 7),
    stage('swiss', '國小組', '瑞士制', 14, 30),
    stage('senior-rr', '長青組', '預賽', 18, 18, { pending: true, nextStageId: 'senior-final' }),
    stage('senior-final', '長青組', '名次賽', 0, 12),
    stage('open-rr', '公開組', '預賽', 40, 40, { submitted: true, nextStageId: 'open-final' }),
  ] },
  standings: { 'senior-rr': { showPoints: true, allowDraws: false, tables: [{ group: null, advanceCount: 2, notes: ['安和隊、福壽隊比序相同'], rows: [
    { teamId: 'a', name: '仁愛隊', rank: 1, won: 3, lost: 0, drawn: 0, points: 6, pointsDiff: 21, tied: false },
    { teamId: 'b', name: '安和隊', rank: 2, won: 1, lost: 2, drawn: 0, points: 2, pointsDiff: 2, tied: true },
    { teamId: 'c', name: '福壽隊', rank: 2, won: 1, lost: 2, drawn: 0, points: 2, pointsDiff: 2, tied: true },
    { teamId: 'd', name: '常青隊', rank: 4, won: 1, lost: 2, drawn: 0, points: 2, pointsDiff: -25, tied: false },
  ] }] } },
};
export function opsBoardFixture() { return boardStates[215].data; }
