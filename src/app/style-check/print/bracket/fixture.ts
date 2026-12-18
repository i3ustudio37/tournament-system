import { generateSingleElimination } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import { eventTimestamp } from '@/lib/stages/mapping';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import type { TeamRecord } from '@/lib/teams/repository';

const date = '2026-12-07';
const roundTimes = [590, 640, 690, 780, 790, 990];
const teamPrefixes = ['溪光', '藍灣', '晴川', '星港', '田野', '松林', '青禾', '稻浪', '海風', '山嵐', '石橋', '北投', '竹風', '鹿港'];

export function bracketPrintFixture(size: number) {
  const stage: StageRecord = {
    id: 'open-elimination', divisionId: 'open', stageOrder: 1, name: '單敗淘汰',
    format: 'single_elim', status: 'active',
    config: { ...defaultStageConfig('single_elim'), placementScope: 4 },
  };
  const teams: TeamRecord[] = Array.from({ length: size }, (_, index) => ({
    ...EMPTY_TEAM_STAFF, id: `open-${index + 1}`, divisionId: 'open', seed: index + 1, teamNo: index + 1, org: null,
    name: index === 7
      ? '北海岸跨校社區全民體育石球聯合代表隊冬季交流錦標賽挑戰組'
      : `${teamPrefixes[index % teamPrefixes.length]}${String(index + 1).padStart(2, '0')}隊`,
  }));
  const winners = new Map<string, string>();
  const draw = generateSingleElimination(teams, stage.config).matches;
  const bracketMatches = draw.filter(match => match.side !== 'placement');
  const matches: MatchRecord[] = draw.map((match, index) => {
    const teamId = (slot: typeof match.a) => slot.kind === 'team' ? slot.teamId
      : slot.kind === 'winner_of' ? winners.get(slot.matchKey) ?? null : null;
    const [teamAId, teamBId] = [teamId(match.a), teamId(match.b)];
    const score = index === 0 ? [13, 6] : index === 1 ? [11, 13] : null;
    const winner = score && (score[0] > score[1] ? teamAId : teamBId);
    if (winner) winners.set(match.key, winner);
    const final = match.key === bracketMatches.at(-1)?.key;
    const third = match.key === 'pl:p3-4';
    const minute = final || third ? roundTimes[Math.log2(size) - 1] : roundTimes[match.round - 1];
    const base = size === 16 ? 50 : 0;
    return {
      id: match.key, stageId: stage.id, matchKey: match.key, roundNo: match.round, groupNo: null,
      teamAId, teamBId, scoreA: score?.[0] ?? null, scoreB: score?.[1] ?? null,
      matchNo: base + (final ? size : third ? size - 1 : index + 1),
      courtNo: final ? 1 : third ? 2 : index % 10 + 1,
      scheduledAt: eventTimestamp(date, minute), exactTime: true, conditional: false, status: score ? 'done' : 'pending',
    };
  });
  return {
    stages: [stage], matches, teams, tournamentName: '星芽盃全國石球錦標賽',
    division: { id: stage.divisionId, name: '公開組' }, stageId: stage.id, venue: null, eventDates: [date],
  };
}
