import { describe, expect, it } from 'vitest';
import { generateSwissNextRound, type Team } from '@/lib/engine';
import type { OperationLogData, OperationLogRow } from '@/lib/board/operation-log';
import { toMatchResults, type ScoredMatchRecord } from './results';
import type { StageRecord } from './types';
import cases from './swiss-withdraw.cases.json';
import { swissPairingChanged, swissRoundWithdrawalCode, type SwissRoundSnapshot } from './swiss';

const stage: StageRecord = { id: 'stage', divisionId: 'division', stageOrder: 1, name: '公開組瑞士制',
  status: 'active', format: 'swiss', config: { format: 'swiss', pointsToWin: 13, roundCount: 3,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 5 } } };
const teams: Team[] = Array.from({ length: 8 }, (_, index) => ({ id: `team-${index + 1}`, name: `隊伍 ${index + 1}`, seed: index + 1 }));

function match(roundNo: number, slot: number, a: string | null, b: string | null, placed = true): ScoredMatchRecord {
  const matchKey = `swiss:r${roundNo}:m${slot}`;
  return { id: matchKey, matchKey, stageId: stage.id, roundNo, teamAId: a, teamBId: b,
    scoreA: null, scoreB: null, endScores: null, actualStartedAt: null, groupNo: null,
    status: 'pending', conditional: false, exactTime: placed,
    matchNo: placed ? roundNo * 10 + slot : null, courtNo: placed ? slot : null,
    scheduledAt: placed ? `2026-12-15T0${roundNo + 7}:00:00+08:00` : null };
}

function snapshotOf(previous: ScoredMatchRecord[], current: ScoredMatchRecord[]): SwissRoundSnapshot {
  const bye = current.find((game) => !game.teamAId || !game.teamBId);
  return { stageId: stage.id, divisionId: stage.divisionId, round: 2, path: 'reserved',
    filledMatches: current.filter((game) => game.teamAId && game.teamBId), deletedReservationIds: [],
    byeMatch: bye ? { matchKey: bye.matchKey, teamId: (bye.teamAId ?? bye.teamBId)! } : null,
    pairingInputs: previous };
}

describe('shared W6 qualification cases', () => {
  it.each(cases)('$id $scenario', ({ scenario, code }) => {
    const first = match(1, 1, 'team-1', 'team-2');
    const games = [match(2, 1, 'team-1', 'team-3'), match(2, 2, 'team-2', 'team-4')];
    const bye = match(2, 3, 'team-5', null, false);
    const current = [...games, bye];
    const matches = [first, ...current, match(3, 1, null, null)];
    const input: Parameters<typeof swissRoundWithdrawalCode>[0] = {
      stage, published: true, matches, round: 2, entrantCount: 6, advancementSubmitted: false,
      snapshot: snapshotOf([first], current),
    };
    switch (scenario) {
      case 'called': games[0].courtNo = 8; break;
      case 'first-round': input.round = 1; break;
      case 'earlier-round': matches.push(match(3, 2, 'team-2', 'team-5')); break;
      case 'reserved-round': input.round = 3; break;
      case 'playing': games[0].status = 'playing'; games[0].actualStartedAt = 'now'; break;
      case 'scored': games[0].scoreA = 13; games[0].scoreB = 8; games[0].status = 'done'; break;
      case 'end-scores': games[0].endScores = [{ a: 1, b: 0 }]; break;
      case 'advancement-entries': case 'advancement-draw': case 'later-stage-started': input.advancementSubmitted = true; break;
      case 'unpublished': input.published = false; break;
      case 'non-swiss': input.stage = { format: 'round_robin' }; break;
      case 'malformed-round': games[0].groupNo = 1; break;
      case 'pre-w5-reservations': input.snapshot = undefined; input.entrantCount = 5; break;
      case 'pre-w5-no-restorable-slots': input.snapshot = undefined; break;
      case 'snapshot-mismatch': matches[1] = { ...games[0], teamAId: 'team-6' }; break;
      case 'different-bye': matches[3] = { ...bye, teamAId: 'team-6' }; break;
    }
    expect(swissRoundWithdrawalCode(input)).toBe(code);
  });
});

function roundOne(field: Team[]) {
  return Array.from({ length: Math.ceil(field.length / 2) }, (_, index) => {
    const opponent = field[index * 2 + 1];
    const row = match(1, index + 1, field[index * 2].id, opponent?.id ?? null, Boolean(opponent));
    return opponent ? { ...row, status: 'done' as const, scoreA: 13, scoreB: index + 5 } : row;
  });
}

function draw(field: Team[], previous: ScoredMatchRecord[]) {
  return generateSwissNextRound(field, stage.config, toMatchResults(previous, (row) => row.matchKey)).map(({ a, b }, index) =>
    match(2, index + 1, a.kind === 'team' ? a.teamId : null, b.kind === 'team' ? b.teamId : null, a.kind === 'team' && b.kind === 'team'));
}

function setup(size = 8) {
  const field = teams.slice(0, size);
  const before = roundOne(field);
  const current = draw(field, before);
  const after = before.map((row, index) => index === 0 ? { ...row, scoreA: 3, scoreB: 13 } : row);
  const saved = snapshotOf(before, current);
  const base = { stage, round: 2, teams: field, withdrawnTeamIds: new Set<string>(), snapshot: saved };
  return { before, current, after, base, field };
}

describe('persistent earlier score correction hint', () => {
  it('detects a changed pairing and clears after restoring the original scores or using the corrected pairs', () => {
    const { before, current, after, base } = setup();
    expect(swissPairingChanged({ ...base, matches: [...after, ...current] })).toBe(true);
    expect(swissPairingChanged({ ...base, matches: [...before, ...current] })).toBe(false);
    const corrected = draw(teams, after).map((row) => ({ ...row, teamAId: row.teamBId, teamBId: row.teamAId, courtNo: 10 }));
    expect(swissPairingChanged({ ...base, matches: [...after, ...corrected.reverse()] })).toBe(false);
  });

  it('ignores per-end edits, scoring changes that preserve pairings and only changing the active field', () => {
    const { before, current, base } = setup();
    const ends = before.map((row) => ({ ...row, endScores: [{ a: 1, b: 0 }] }));
    expect(swissPairingChanged({ ...base, matches: [...ends, ...current] })).toBe(false);
    const margin = before.map((row) => ({ ...row, scoreB: row.scoreB! + 1 }));
    expect(swissPairingChanged({ ...base, matches: [...margin, ...current] })).toBe(false);
    expect(swissPairingChanged({ ...base, withdrawnTeamIds: new Set(['team-8']), matches: [...before, ...current] })).toBe(false);
  });

  it('tracks the bye recipient in an odd field', () => {
    const { before, current, base, field } = setup(7);
    const after = before.map((row, index) => index === 2 ? { ...row, scoreA: 0, scoreB: 13 } : row);
    expect(draw(field, after).at(-1)?.teamAId).not.toBe(current.at(-1)?.teamAId);
    expect(swissPairingChanged({ ...base, matches: [...after, ...current] })).toBe(true);
  });

  it('requires a complete legacy correction chain after the draw in the same stage', () => {
    const { current, after, base } = setup();
    const source: OperationLogRow = { id: 1, action: 'swiss_draw', created_at: '',
      division_id: stage.divisionId, stage_id: stage.id, match_id: null, match_no: null, court_no: null,
      detail: { stage_name: stage.name, round_no: 2 } };
    const correction: OperationLogRow = { ...source, id: 2, action: 'correct', match_id: after[0].id,
      detail: { score_a: 3, score_b: 13, old_score_a: 13, old_score_b: 5 } };
    const input = { ...base, snapshot: undefined, matches: [...after, ...current] };
    const log = (rows: OperationLogRow[]): OperationLogData => ({ available: true, truncated: false, rows });
    expect(swissPairingChanged({ ...input, operationLog: log([correction, source]) })).toBe(true);
    expect(swissPairingChanged({ ...input, operationLog: log([correction]) })).toBe(false);
    expect(swissPairingChanged({ ...input, operationLog: log([source, correction]) })).toBe(false);
    expect(swissPairingChanged({ ...input, operationLog: log([{ ...correction, stage_id: 'other' }, source]) })).toBe(false);
    expect(swissPairingChanged({ ...input, operationLog: log([{ ...correction, detail: { ...correction.detail, score_a: 4 } }, source]) })).toBe(false);
  });
});
