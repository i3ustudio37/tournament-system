/**
 * #135 契約測試用的淘汰制快照：共用樣本 `contract-fixture.ts` 的同一場賽事，換成三個
 * 組別、各一個淘汰制階段，場次由真正的產生器產生——
 *
 * - 單敗組：4 隊單敗淘汰、決定到第 4 名（含季殿軍名次賽 `pl:p3-4`）；
 * - 雙敗組：4 隊雙敗淘汰、冠軍賽可重賽（`de:gf:1`、`de:gf:2`）；
 * - 分組雙敗組：12 隊分 2 組雙敗淘汰、各組決定到第 6 名（含組內名次賽 `gde:g*:pl:p5-6`）。
 *
 * 每個組別第一場已打完，所以「晉級最遠的隊伍走過的路線」（`onLeaderPath`）有值。
 * 另開一份，不改共用樣本，所以凍結檔比對不受影響。
 */

import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  type GeneratedBracket,
  type StageConfig,
  type Team,
} from '@/lib/engine';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

import { fixtureBoard } from './contract-fixture';
import type { PublicBoardSnapshot } from './contract/to-v1';

const STAGE_TIME = { mode: 'timed', minutes: 30, bufferMinutes: 10 } as const;

interface DivisionPlan {
  divisionId: string;
  name: string;
  stage: StageRecord;
  teamCount: number;
  generate: (teams: Team[], config: StageConfig) => GeneratedBracket;
}

const PLANS: DivisionPlan[] = [
  {
    divisionId: 'div-se',
    name: '單敗組',
    teamCount: 4,
    generate: generateSingleElimination,
    stage: {
      id: 'stage-se', divisionId: 'div-se', stageOrder: 1, name: '單敗淘汰', format: 'single_elim', status: 'active',
      config: { format: 'single_elim', pointsToWin: 13, time: STAGE_TIME, advanceCount: null, placementScope: 4, tieMode: 'playoff' },
    },
  },
  {
    divisionId: 'div-de',
    name: '雙敗組',
    teamCount: 4,
    generate: generateDoubleElimination,
    stage: {
      id: 'stage-de', divisionId: 'div-de', stageOrder: 1, name: '雙敗淘汰', format: 'double_elim', status: 'active',
      config: {
        format: 'double_elim', pointsToWin: 13, time: STAGE_TIME, advanceCount: null,
        grandFinal: 'reset', placementRule: 'band', placementScope: 2, tieMode: 'playoff',
      },
    },
  },
  {
    divisionId: 'div-gde',
    name: '分組雙敗組',
    teamCount: 12,
    generate: generateGroupDoubleElimination,
    stage: {
      id: 'stage-gde', divisionId: 'div-gde', stageOrder: 1, name: '分組雙敗', format: 'group_double_elim', status: 'active',
      config: {
        format: 'group_double_elim', pointsToWin: 13, time: STAGE_TIME, advanceCount: null,
        groupCount: 2, groupMethod: 'seed', sameUnit: 'allow', placementRule: 'band', placementScope: 6, tieMode: 'playoff',
      },
    },
  },
];

function teamsOf(plan: DivisionPlan): Team[] {
  return Array.from({ length: plan.teamCount }, (_unused, index) => ({
    id: `${plan.divisionId}-team-${index + 1}`,
    name: `${plan.name} ${index + 1} 號`,
    org: null,
    seed: index + 1,
  }));
}

function matchesOf(plan: DivisionPlan, teams: Team[], firstMatchNo: number): MatchRecord[] {
  const generated = plan.generate(teams, plan.stage.config).matches;

  return generated.map((match, index) => {
    const teamAId = match.a.kind === 'team' ? match.a.teamId : null;
    const teamBId = match.b.kind === 'team' ? match.b.teamId : null;
    // The first contested match is over, so the leader's route has a first step.
    const played = index === generated.findIndex((entry) => entry.a.kind === 'team' && entry.b.kind === 'team');

    return {
      id: `m-${plan.stage.id}-${match.key}`,
      stageId: plan.stage.id,
      matchKey: match.key,
      roundNo: match.round,
      groupNo: match.group ?? null,
      teamAId,
      teamBId,
      scoreA: played ? 13 : null,
      scoreB: played ? 6 : null,
      matchNo: firstMatchNo + index,
      courtNo: (index % 2) + 1,
      scheduledAt: new Date(Date.parse('2026-08-01T01:00:00Z') + match.round * 40 * 60_000).toISOString(),
      actualStartedAt: played ? '2026-08-01T01:40:00.000Z' : null,
      exactTime: true,
      conditional: match.conditional === true,
      status: played ? 'done' : 'pending',
    };
  });
}

export function fixtureBracketBoard(): PublicBoardSnapshot {
  const base = fixtureBoard();
  const [division] = base.schedule.divisions;
  let matchNo = 1;
  const built = PLANS.map((plan) => {
    const teams = teamsOf(plan);
    const matches = matchesOf(plan, teams, matchNo);
    matchNo += matches.length;
    return { plan, teams, matches };
  });

  return {
    ...base,
    stages: built.map(({ plan }) => plan.stage),
    matches: built.flatMap(({ matches }) => matches),
    teams: built.flatMap(({ plan, teams }) => teams.map((team, index) => ({
      id: team.id,
      divisionId: plan.divisionId,
      name: team.name,
      org: null,
      seed: team.seed ?? null,
      teamNo: index + 1,
      ...EMPTY_TEAM_STAFF,
    }))),
    entries: built.flatMap(({ plan, teams }) => teams.map((team, index) => ({
      stageId: plan.stage.id,
      teamId: team.id,
      groupNo: null,
      seedInStage: index + 1,
    }))),
    schedule: {
      ...base.schedule,
      divisions: PLANS.map((plan, index) => ({
        ...division!,
        id: plan.divisionId,
        divisionOrder: index + 1,
        name: plan.name,
      })),
    },
  };
}
