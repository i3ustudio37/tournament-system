import { describe, expect, it } from 'vitest';
import { deriveOverallPlacements } from '@/lib/stages/overall';
import { planStagePropagation } from '@/lib/stages/propagate';
import { classifyMatch } from '@/lib/stages/results';
import { matchRef } from '@/lib/stages/schedule';
import { readTieResolutionRow } from '@/lib/stages/tie-resolution-records';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { fixtureBoard } from '../contract-fixture';
import { fixtureBracketBoard } from '../contract-fixture-bracket';
import { toPublicTournamentV1, type PublicBoardSnapshot } from './to-v1';

const time = { mode: 'open' as const, minutes: 45, bufferMinutes: 10 };
const stage = (id = 'last', order = 1): StageRecord => ({
  id, divisionId: 'div-1', stageOrder: order, name: id, format: 'round_robin', status: 'active',
  config: { format: 'round_robin', pointsToWin: 13, time, groupCount: 1, advanceCount: null, finalRankingRule: 'bands-v1', tiebreakRule: 'h2h-ratio-v1' },
});
/** Lower numbers win, except the last three form a perfect cycle. */
function games(stageId: string, ids: string[], groupNo = 1, cycle = true): MatchRecord[] {
  const out: MatchRecord[] = [];
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
    const reversed = cycle && a === ids.length - 3 && b === ids.length - 1;
    out.push({ id: `${stageId}-${groupNo}-${a}-${b}`, stageId, matchKey: `rr:g${groupNo}:r${out.length + 1}:m1`, roundNo: out.length + 1, groupNo,
      teamAId: ids[a], teamBId: ids[b], scoreA: reversed ? 7 : 13, scoreB: reversed ? 13 : 7,
      status: 'done', matchNo: out.length + 1, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false });
  }
  return out;
}
function board(count = 4): PublicBoardSnapshot {
  const base = fixtureBoard();
  const teams = Array.from({ length: count }, (_, i) => ({ ...base.teams[0], id: `t${i + 1}`, divisionId: 'div-1', name: `T${i + 1}`, seed: null, teamNo: i + 1 }));
  return { ...base, stages: [stage()], teams, matches: games('last', teams.map((t) => t.id)),
    entries: teams.map((t) => ({ stageId: 'last', teamId: t.id, groupNo: 1, seedInStage: null })), tieResolutions: [] };
}
function check(input: PublicBoardSnapshot, expected: boolean) {
  const overall = deriveOverallPlacements(input)!;
  expect(overall.hasPendingTieResolution).toBe(expected);
  expect(toPublicTournamentV1(input).results.overallPlacements[0].hasPendingTieResolution).toBe(expected);
  return overall;
}
function finish(stage: StageRecord, start: MatchRecord[]): MatchRecord[] {
  let matches = start;
  for (let pass = 0; pass < 40; pass++) {
    const plan = planStagePropagation(stage, matches);
    const updates = new Map(plan.updates.map((u) => [u.matchId, u]));
    const voided = new Set(plan.voided);
    matches = matches.map((m) => ({ ...m, ...updates.get(m.id) }));
    const next = matches.find((m) => !voided.has(matchRef(m.stageId, m.matchKey)) && classifyMatch(m).kind === 'playable' && m.status !== 'done');
    if (!next) return matches;
    matches = matches.map((m) => m.id === next.id ? { ...m, status: 'done', scoreA: 13, scoreB: 7 } : m);
  }
  throw new Error('bracket did not finish');
}

describe('issue 397 pending overall tie resolution', () => {
  it('flags the four-team 1,2,2,2 cycle, preserving complete', () => {
    const overall = check(board(), true);
    expect(overall.complete).toBe(true);
    expect(overall.places.map((p) => p.place)).toEqual([1, 2, 2, 2]);
  });
  it.each(['playoff', 'lot'] as const)('clears after a recorded %s while table notice remains', (method) => {
    const b = board();
    b.tieResolutions = [readTieResolutionRow({ id: 'tr397', stage_id: 'last', group_no: 1, scope: 'group', team_ids: ['t2', 't3', 't4'], method, created_at: '2026-08-01T08:00:00Z' })!];
    expect(check(b, false).places.map((p) => p.place)).toEqual([1, 2, 3, 4]);
    expect(toPublicTournamentV1(b).results.standings[0].tiePlayoffNotice).toBe(true);
  });
  it('does not flag incomplete overall placements', () => {
    const b = board();
    b.matches[0] = { ...b.matches[0], status: 'pending', scoreA: null, scoreB: null };
    expect(check(b, false).complete).toBe(false);
  });
  it('requires complete even when the finished last stage has a podium tie', () => {
    const b = board();
    b.stages = [stage('first'), stage('last', 2)];
    const firstGames = games('first', ['t1', 't2', 't3', 't4']);
    firstGames[0] = { ...firstGames[0], status: 'pending', scoreA: null, scoreB: null };
    b.matches = [...firstGames, ...b.matches];
    b.entries = [...b.entries, ...b.entries.map((e) => ({ ...e, stageId: 'first' }))];
    expect(check(b, false).complete).toBe(false);
    expect(toPublicTournamentV1(b).results.standings.find((t) => t.stageId === 'last')!.tiePlayoffNotice).toBe(true);
  });
  it('ignores an earlier advancement-line tie after selected entrants are submitted', () => {
    const b = board();
    const first = { ...stage('first'), config: { ...stage().config, advanceCount: 2 } };
    b.stages = [first, stage('last', 2)];
    b.matches = [...games('first', ['t1', 't2', 't3', 't4']), ...games('last', ['t1', 't3'], 1, false)];
    b.entries = [...b.entries.map((e) => ({ ...e, stageId: 'first' })), ...b.entries.filter((e) => ['t1', 't3'].includes(e.teamId))];
    expect(check(b, false).complete).toBe(true);
    expect(toPublicTournamentV1(b).results.standings.find((t) => t.stageId === 'first')!.tiePlayoffNotice).toBe(true);
  });
  it('flags a pending tie inside one of multiple final round-robin groups', () => {
    const b = board(8);
    b.stages[0].config.groupCount = 2;
    b.matches = [...games('last', ['t1', 't2', 't3', 't4']), ...games('last', ['t5', 't6', 't7', 't8'], 2, false)];
    b.entries = b.entries.map((e, i) => ({ ...e, groupNo: i < 4 ? 1 : 2 }));
    const overall = check(b, true);
    expect(overall.places.filter((p) => ['t2', 't3', 't4'].includes(p.teamId)).every((p) => p.place === 3)).toBe(true);
  });
  it('ignores unresolved ties confined to fourth and later places', () => {
    const b = board(6);
    const overall = check(b, false);
    expect(overall.places.map((p) => p.place)).toEqual([1, 2, 3, 4, 4, 4]);
    expect(toPublicTournamentV1(b).results.standings[0].tiePlayoffNotice).toBe(true);
  });
  it.each(['single_elim', 'double_elim'] as const)('never flags completed %s, including natural third-place bands', (format) => {
    const b = fixtureBracketBoard();
    const last = b.stages.find((s) => s.format === format)!;
    last.config = { ...last.config, placementScope: 1, finalRankingRule: 'bands-v1' };
    b.stages = [last];
    b.teams = b.teams.filter((t) => t.divisionId === last.divisionId);
    b.entries = b.entries.filter((e) => e.stageId === last.id);
    b.matches = finish(last, b.matches.filter((m) => m.stageId === last.id && !m.matchKey.startsWith('pl:')));
    const overall = check(b, false);
    expect(overall.complete).toBe(true);
    if (format === 'single_elim') expect(overall.places.filter((p) => p.place === 3).map((p) => p.bandEnd)).toEqual([4, 4]);
  });
  it('passes Swiss stage completion through to unresolved ties', () => {
    const b = board();
    b.stages[0] = { ...stage(), format: 'swiss', config: { ...stage().config, format: 'swiss', roundCount: 3, tiebreakRule: 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full' } };
    b.matches = b.matches.map((m, i) => ({ ...m, groupNo: null, roundNo: Math.floor(i / 2) + 1, matchKey: `swiss:r${Math.floor(i / 2) + 1}:m${i % 2 + 1}` }));
    b.entries = b.entries.map((e) => ({ ...e, groupNo: null }));
    expect(check(b, true).complete).toBe(true);
    b.stages[0].config.roundCount = 4;
    expect(check(b, false).complete).toBe(false);
  });
});
