import { generateGroupDoubleElimination, type Slot } from '@/lib/engine';
import { defaultStageConfig } from '@/lib/stages/config';
import { eventTimestamp } from '@/lib/stages/mapping';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const date = '2026-12-07';
const prefixes = ['溪光', '藍灣', '晴川', '星港', '田野', '松林', '青禾', '稻浪', '海風', '山嵐', '石橋', '北投', '竹風', '鹿港'];

export function groupDoubleElimPrintFixture() {
  const stage: StageRecord = {
    id: 'open-groups', divisionId: 'open', stageOrder: 1, name: '預賽',
    format: 'group_double_elim', status: 'active',
    config: { ...defaultStageConfig('group_double_elim'), groupCount: 8, placementScope: 2, advanceCount: 16 },
  };
  const teams: TeamRecord[] = Array.from({ length: 32 }, (_, index) => ({
    ...EMPTY_TEAM_STAFF, id: `open-${index + 1}`, divisionId: 'open', seed: index + 1, teamNo: index + 1, org: null,
    name: index === 7
      ? '北海岸跨校社區全民體育石球聯合代表隊冬季交流錦標賽挑戰組'
      : `${prefixes[index % prefixes.length]}${String(index + 1).padStart(2, '0')}隊`,
  }));
  const draw = generateGroupDoubleElimination(teams, stage.config);
  const entries = (draw.placementSeeds ?? []).map(seed => ({
    stageId: stage.id, teamId: seed.teamId, seedInStage: seed.seedInStage, groupNo: seed.group ?? null,
  }));
  const resolved = new Map<string, { winner: string; loser: string }>();
  const teamId = (slot: Slot) => slot.kind === 'team' ? slot.teamId
    : slot.kind === 'winner_of' ? resolved.get(slot.matchKey)?.winner ?? null
    : slot.kind === 'loser_of' ? resolved.get(slot.matchKey)?.loser ?? null : null;

  const matches: MatchRecord[] = draw.matches.map((match, index) => {
    const groupNo = match.group ?? 1;
    const matchIndex = index % 5;
    const [teamAId, teamBId] = [teamId(match.a), teamId(match.b)];
    const played = groupNo <= 2 || (groupNo === 3 && matchIndex < 2) || (groupNo === 4 && matchIndex === 0);
    const scoreA = played ? (matchIndex % 2 === 0 ? 13 : 9) : null;
    const scoreB = played ? (scoreA === 13 ? 6 : 13) : null;
    if (scoreA !== null && scoreB !== null && teamAId && teamBId) {
      const result = scoreA > scoreB ? { winner: teamAId, loser: teamBId } : { winner: teamBId, loser: teamAId };
      resolved.set(match.key, result);
    }
    return {
      id: match.key, stageId: stage.id, matchKey: match.key, roundNo: match.round, groupNo,
      teamAId, teamBId, scoreA, scoreB, matchNo: index + 1,
      courtNo: 2 * groupNo - (matchIndex % 2 === 0 ? 1 : 0),
      scheduledAt: eventTimestamp(date, matchIndex <= 1 ? 540 : matchIndex <= 3 ? 590 : 640),
      exactTime: true, conditional: false, status: played ? 'done' : 'pending',
    };
  });
  return {
    division: { id: stage.divisionId, name: '公開組' }, stageId: stage.id, stages: [stage], matches, teams, entries,
    tournamentName: '星芽盃全國石球錦標賽', venue: null, eventDates: [date],
  };
}
