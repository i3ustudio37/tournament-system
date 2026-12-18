/**
 * A tie the organizer settled by 抽籤 reads 「抽籤」 in the contract's `decidedBy`,
 * one settled by 加賽 still reads 「加賽」, and nothing else about the output changes.
 */
import { describe, expect, it } from 'vitest';

import { readTieResolutionRow } from '@/lib/stages/tie-resolution-records';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

import { fixtureBoard } from '../contract-fixture';
import { toPublicTournamentV1 } from './to-v1';

const id = (group: number, n: number) => `team-g${group}-${n}`;

let k = 0;
function game(group: number, a: number, b: number, score: [number, number]): MatchRecord {
  k += 1;
  return {
    id: `mlot-${k}`, stageId: 'stage-rr', matchKey: `rr:g${group}:r${k}:m1`, roundNo: k, groupNo: group,
    teamAId: id(group, a), teamBId: id(group, b), scoreA: score[0], scoreB: score[1],
    matchNo: 300 + k, courtNo: 1, scheduledAt: '2026-08-01T01:00:00.000Z', exactTime: true, conditional: false,
    status: 'done',
  };
}

function ordered(group: number): MatchRecord[] {
  const out: MatchRecord[] = [];
  for (let a = 1; a <= 5; a++) for (let b = a + 1; b <= 5; b++) out.push(game(group, a, b, [13, 5 + a]));
  return out;
}

/** 1 and 2 beat everyone; 3, 4, 5 go round in a perfect cycle and share 3rd. */
function cycleAtThird(group: number): MatchRecord[] {
  return [
    game(group, 1, 2, [13, 7]),
    ...[3, 4, 5].flatMap((n) => [game(group, 1, n, [13, 2]), game(group, 2, n, [13, 2])]),
    game(group, 3, 4, [13, 7]), game(group, 4, 5, [13, 7]), game(group, 5, 3, [13, 7]),
  ];
}

function board(records: ReturnType<typeof record>[]) {
  const base = fixtureBoard();
  const rr = base.stages.find((stage) => stage.id === 'stage-rr')!;
  const stage: StageRecord = {
    ...rr,
    config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 }, groupCount: 3, advanceCount: 8, tiebreakRule: 'h2h-ratio-v1' },
  };
  const teams = [1, 2, 3].flatMap((group) => [1, 2, 3, 4, 5].map((n) => ({
    id: id(group, n), divisionId: 'div-1', name: `${group}-${n} 隊`, org: null, seed: null, teamNo: group * 10 + n, ...EMPTY_TEAM_STAFF,
  })));
  return {
    ...base,
    stages: base.stages.map((entry) => entry.id === 'stage-rr' ? stage : entry),
    teams,
    entries: teams.map((team, index) => ({ stageId: 'stage-rr', teamId: team.id, groupNo: Math.floor(index / 5) + 1, seedInStage: (index % 5) + 1 })),
    matches: [
      ...cycleAtThird(1), ...ordered(2), ...ordered(3),
      ...base.matches.filter((match) => match.stageId !== 'stage-rr'),
    ],
    tieResolutions: records,
  };
}

const record = (method: 'lot' | 'playoff') => readTieResolutionRow({
  id: `tr-lot-${method}`, stage_id: 'stage-rr', group_no: 1, scope: 'group', team_ids: [id(1, 5), id(1, 3), id(1, 4)], method, created_at: '2026-08-01T08:00:00Z',
})!;

const groupOne = (method: 'lot' | 'playoff' | null) =>
  toPublicTournamentV1(board(method === null ? [] : [record(method)])).results.standings
    .find((table) => table.stageId === 'stage-rr' && table.rows.some((row) => row.teamId === id(1, 1)))!;

/** Every key path in an object, arrays folded into one `[]` step. */
function keyPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => keyPaths(item, `${prefix}[]`)))];
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => [`${prefix}.${key}`, ...keyPaths(child, `${prefix}.${key}`)]);
  }
  return [];
}

describe('public contract v1 — 抽籤 label on a recorded tie', () => {
  it('a tie settled by a lot record reads 抽籤 in decidedBy, never 加賽', () => {
    const rows = groupOne('lot').rows.filter((row) => row.tieResolution === 'lot');
    expect(rows).toHaveLength(3);
    // The last team of the tie carries whatever separates it from the next one; the others carry the record.
    expect(rows.filter((row) => row.decidedBy === '抽籤').length).toBeGreaterThanOrEqual(2);
    expect(rows.map((row) => row.decidedBy)).not.toContain('加賽');
  });

  it('the same tie settled by a playoff record still reads 加賽 in decidedBy', () => {
    const rows = groupOne('playoff').rows.filter((row) => row.tieResolution === 'playoff');
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.decidedBy === '加賽').length).toBeGreaterThanOrEqual(2);
    expect(rows.map((row) => row.decidedBy)).not.toContain('抽籤');
  });

  it('keeps tiePlayoffNotice true for lot and for playoff records', () => {
    expect(groupOne('lot').tiePlayoffNotice).toBe(true);
    expect(groupOne('playoff').tiePlayoffNotice).toBe(true);
  });

  it('adds no keys: the lot output has the same key paths as the playoff output', () => {
    const lot = toPublicTournamentV1(board([record('lot')]));
    const playoff = toPublicTournamentV1(board([record('playoff')]));
    expect(keyPaths(lot).sort()).toEqual(keyPaths(playoff).sort());
    expect(lot.contractVersion).toBe(playoff.contractVersion);
  });
});
