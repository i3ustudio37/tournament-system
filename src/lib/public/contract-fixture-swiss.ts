/**
 * #67 契約測試用的瑞士制快照（plan §7）：共用樣本 `contract-fixture.ts` 的同一場
 * 賽事，只把階段換成兩個 5 隊 3 輪、每輪一隊輪空的瑞士制階段——
 *
 * - 第一階段：對手勝場制（`swiss-v1:ow.pd.pf.h2h;self=zero;opp=full`）；
 * - 第二階段：西洋棋式（`swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half`），出現 .5。
 *
 * 另開一份，不改共用樣本，所以凍結檔比對不受影響。
 */

import type { MatchRecord, StageRecord } from '@/lib/stages/types';

import { fixtureBoard } from './contract-fixture';
import type { PublicBoardSnapshot } from './contract/to-v1';

const STAGE_TIME = { mode: 'timed', minutes: 30, bufferMinutes: 10 } as const;

const SWISS_STAGES: StageRecord[] = [
  {
    id: 'stage-sw1',
    divisionId: 'div-1',
    stageOrder: 1,
    name: '瑞士制第一階段',
    format: 'swiss',
    config: {
      format: 'swiss', pointsToWin: 13, time: STAGE_TIME, advanceCount: null, roundCount: 3,
      tiebreakRule: 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full',
    },
    status: 'active',
  },
  {
    id: 'stage-sw2',
    divisionId: 'div-1',
    stageOrder: 2,
    name: '瑞士制第二階段',
    format: 'swiss',
    config: {
      format: 'swiss', pointsToWin: 13, time: STAGE_TIME, advanceCount: null, roundCount: 3,
      tiebreakRule: 'swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half',
    },
    status: 'active',
  },
];

let matchNo = 0;
function played(stageId: string, key: string, a: string, b: string | null, score: [number, number] | null): MatchRecord {
  const round = Number(/^swiss:r(\d+)/.exec(key)?.[1]);
  const isBye = b === null;
  if (!isBye) matchNo += 1;
  return {
    id: `m-${stageId}-${key}`,
    stageId,
    matchKey: key,
    roundNo: round,
    groupNo: null,
    teamAId: a,
    teamBId: b,
    scoreA: score?.[0] ?? null,
    scoreB: score?.[1] ?? null,
    matchNo: isBye ? null : matchNo,
    courtNo: isBye ? null : (matchNo % 2) + 1,
    scheduledAt: isBye ? null : new Date(Date.parse('2026-08-01T01:00:00Z') + round * 40 * 60_000).toISOString(),
    exactTime: true,
    conditional: false,
    status: score === null ? 'pending' : 'done',
  };
}

/** Five teams (team-1..team-5), three rounds, byes team-5, team-4, team-2. */
function stageMatches(stageId: string): MatchRecord[] {
  return [
    played(stageId, 'swiss:r1:m1', 'team-1', 'team-2', [13, 5]),
    played(stageId, 'swiss:r1:m2', 'team-3', 'team-4', [13, 7]),
    played(stageId, 'swiss:r1:m3', 'team-5', null, null),
    played(stageId, 'swiss:r2:m1', 'team-1', 'team-3', [13, 10]),
    played(stageId, 'swiss:r2:m2', 'team-5', 'team-2', [13, 9]),
    played(stageId, 'swiss:r2:m3', 'team-4', null, null),
    played(stageId, 'swiss:r3:m1', 'team-1', 'team-4', [13, 6]),
    played(stageId, 'swiss:r3:m2', 'team-3', 'team-5', [13, 12]),
    played(stageId, 'swiss:r3:m3', 'team-2', null, null),
  ];
}

export function fixtureSwissBoard(): PublicBoardSnapshot {
  matchNo = 0;
  const base = fixtureBoard();
  const teams = [
    ...base.teams.filter((team) => team.id !== 'team-orphan'),
    { ...base.teams.find((team) => team.id === 'team-4')!, id: 'team-5', teamNo: 5, name: '戊隊' },
  ];
  return {
    ...base,
    teams,
    stages: SWISS_STAGES,
    matches: [...stageMatches('stage-sw1'), ...stageMatches('stage-sw2')],
    entries: SWISS_STAGES.flatMap((stage) =>
      ['team-1', 'team-2', 'team-3', 'team-4', 'team-5'].map((teamId, index) => ({
        stageId: stage.id,
        teamId,
        groupNo: null,
        seedInStage: index + 1,
      })),
    ),
  };
}
