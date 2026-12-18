import { describe, expect, it } from 'vitest';
import { provisionalNote } from './provisional-note';
import { buildStageStandings } from './results';
import { swissDrawnMatchesFinished } from './swiss';
import type { MatchRecord, StageRecord } from './types';

const stage: StageRecord = {
  id: 's1', divisionId: 'd1', stageOrder: 1, name: '瑞士制', format: 'swiss', status: 'active',
  config: {
    format: 'swiss', roundCount: 3, pointsToWin: 13,
    time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
  },
};
const pendingRounds = '這個階段還有輪次沒有抽籤，下面的名次是依照已完成的輪次計算的';
const pendingMatches = '這個階段還有比賽沒有結束，下面的名次是依照目前已完成的比賽計算的，會隨著成績輸入而改變';

function match(overrides: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id: 'm1', stageId: stage.id, matchKey: 'swiss:r1:m1', roundNo: 1, groupNo: null,
    teamAId: 't1', teamBId: 't2', scoreA: 13, scoreB: 8, matchNo: 1,
    courtNo: 1, scheduledAt: '2026-10-28T09:00:00+08:00',
    exactTime: false, conditional: false, status: 'done', ...overrides,
  };
}

const finished = [
  match(),
  match({ id: 'm2', matchKey: 'swiss:r1:m2', teamAId: 't3', teamBId: 't4', matchNo: 2 }),
];
const reservations = [2, 3].map((round) => match({
  id: 'reserved-' + round, matchKey: 'swiss:r' + round + ':m1', roundNo: round,
  teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending', matchNo: round + 1,
}));

describe('provisionalNote', () => {
  it('Swiss finished round with reserved future slots says rounds remain despite outstanding > 0', () => {
    const matches = [...finished, ...reservations];
    const standings = buildStageStandings({ manualRankings: [],
      stage, matches, entries: [],
      teams: ['t1', 't2', 't3', 't4'].map((id) => ({ id, name: id, seed: null, org: null })),
    });
    expect(standings.provisional).toBe(true);
    expect(standings.tables[0].outstanding).toBeGreaterThan(0);
    expect(swissDrawnMatchesFinished(stage, matches)).toBe(true);
    expect(provisionalNote(stage, matches)).toBe(pendingRounds);
  });

  it('Swiss finished round without reserved future slots says rounds remain', () => {
    expect(provisionalNote(stage, finished)).toBe(pendingRounds);
  });

  it('Swiss drawn second round with unfinished match keeps the original note', () => {
    const matches = [...finished, match({
      id: 'r2', matchKey: 'swiss:r2:m1', roundNo: 2,
      teamAId: 't1', teamBId: 't3', status: 'pending', scoreA: null, scoreB: null,
    })];
    expect(swissDrawnMatchesFinished(stage, matches)).toBe(false);
    expect(provisionalNote(stage, matches)).toBe(pendingMatches);
  });

  it.each(['teamAId', 'teamBId'] as const)('Swiss pending bye on %s counts as finished', (side) => {
    const bye = match({
      id: 'bye', matchKey: 'swiss:r1:m3', teamAId: null, teamBId: null, [side]: 't5',
      courtNo: null, scheduledAt: null, scoreA: null, scoreB: null, status: 'pending',
    });
    expect(provisionalNote(stage, [...finished, bye, ...reservations])).toBe(pendingRounds);
  });

  it('round robin keeps the original note', () => {
    const rr: StageRecord = { ...stage, format: 'round_robin', config: { ...stage.config, format: 'round_robin' } };
    expect(provisionalNote(rr, finished)).toBe(pendingMatches);
  });

  it('ignores unfinished matches in another stage', () => {
    expect(provisionalNote(stage, [...finished, match({ stageId: 'other', status: 'pending' })])).toBe(pendingRounds);
  });

  it('a placed single-team match is unfinished rather than a bye', () => {
    const matches = [...finished, match({ teamBId: null, status: 'pending' })];
    expect(swissDrawnMatchesFinished(stage, matches)).toBe(false);
    expect(provisionalNote(stage, matches)).toBe(pendingMatches);
  });
});
