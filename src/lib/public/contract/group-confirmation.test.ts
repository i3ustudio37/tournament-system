import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '../contract-fixture';
import { fixtureSwissBoard } from '../contract-fixture-swiss';
import { fixtureBracketBoard } from '../contract-fixture-bracket';
import { placementSeedsForStageData, planPropagation } from '@/lib/stages/propagate';
import { generateGroupDoubleElimination } from '@/lib/engine';
import { matchRef } from '@/lib/stages/schedule';
import { groupConfirmation } from './group-confirmation';
import { toPublicTournamentV1 } from './to-v1';

describe('G2 group confirmation', () => {
  it.each([
    [0, false, false, 'reference'], [0, false, true, 'reference'],
    [1, false, false, undefined], [1, false, true, undefined],
    [0, true, false, undefined], [0, true, true, undefined],
  ] as const)('outstanding=%s provisional=%s sent=%s → %s', (outstanding, provisional, advancementSent, expected) => {
    expect(groupConfirmation({ outstanding, provisional, advancementSent })).toBe(expected);
  });
  it('omits the key before completion; follows send and withdrawal; no next stage remains reference', () => {
    const board = fixtureBoard();
    const table = () => toPublicTournamentV1(board).results.standings[0];
    expect(table()).not.toHaveProperty('confirmation');
    board.matches = board.matches.map(m => m.stageId === 'stage-rr' ? { ...m, status: 'done', scoreA: 13, scoreB: 5 } : m);
    expect(table().confirmation).toBe('reference');
    board.entries.push({ stageId: 'stage-ko', teamId: 'team-1', groupNo: null, seedInStage: 1 });
    expect(table().confirmation).toBe('reference');
    board.entries = board.entries.filter(e => e.stageId !== 'stage-ko');
    expect(table().confirmation).toBe('reference');
    board.stages = board.stages.filter(s => s.id === 'stage-rr');
    expect(table().confirmation).toBe('reference');
  });
  it('Swiss between rounds omits the key even after advancement; final round permits confirmation', () => {
    const board = fixtureSwissBoard();
    const full = [...board.matches];
    const table = () => toPublicTournamentV1(board).results.standings[0];
    board.matches = full.filter(m => m.stageId !== 'stage-sw1' || m.roundNo < 3);
    expect(table().outstanding).toBe(0);
    expect(table().provisional).toBe(true);
    expect(table()).not.toHaveProperty('confirmation');
    board.matches = full;
    board.groupConfirmations = [{ stageId: 'stage-sw1', groupNo: 0, ranking: null, legacy: true, confirmedAt: board.readAt }];
    expect(table().confirmation).toBe('confirmed');
    board.entries = board.entries.filter(e => e.stageId !== 'stage-sw2');
    board.matches = board.matches.map(m => m.stageId === 'stage-sw2' ? { ...m, status: 'pending', scoreA: null, scoreB: null, actualStartedAt: null } : m);
    expect(table().confirmation).toBe('reference');
    board.matches = full;
    expect(toPublicTournamentV1(board).results.standings[1].confirmation).toBe('reference');
  });
  it('group double elimination confirms each completed group independently through propagation', () => {
    const board = fixtureBracketBoard();
    const stage = board.stages.find(s => s.id === 'stage-gde')!;
    stage.config = { ...stage.config, placementScope: 4 };
    const teams = board.teams.filter(t => t.divisionId === stage.divisionId).slice(0, 8);
    const bracket = generateGroupDoubleElimination(teams, stage.config);
    const template = board.matches.find(m => m.stageId === stage.id)!;
    board.matches = board.matches.filter(m => m.stageId !== stage.id).concat(bracket.matches.map((m, i) => ({
      ...template, id: `gde-${i}`, matchKey: m.key, roundNo: m.round, groupNo: m.group ?? null,
      teamAId: m.a.kind === 'team' ? m.a.teamId : null,
      teamBId: m.b.kind === 'team' ? m.b.teamId : null,
      scoreA: null, scoreB: null, status: 'pending', conditional: m.conditional === true,
    })));
    board.entries = board.entries.filter(e => e.stageId !== stage.id).concat(teams.map((t,i) => ({
      stageId: stage.id, teamId: t.id, seedInStage: i + 1, groupNo: null,
    })));
    const result = () => toPublicTournamentV1(board).results.finalPlacements.find(p => p.stageId === stage.id)!;
    expect(result()).not.toHaveProperty('groupConfirmations');
    // Play only group 1 through the real propagation graph; group 2 stays unfinished.
    for (let step = 0; step < 40; step++) {
      const plan = planPropagation(board.stages, board.matches, placementSeedsForStageData(board.entries, board.teams));
      board.matches = board.matches.map(m => {
        const update = plan.updates.find(u => u.matchId === m.id);
        return update ? { ...m, teamAId: update.teamAId, teamBId: update.teamBId } : m;
      });
      const next = board.matches.find(m => m.stageId === stage.id && m.groupNo === 1 && m.status !== 'done' && m.teamAId && m.teamBId && !plan.voided.includes(matchRef(m.stageId, m.matchKey)));
      if (!next) break;
      next.status = 'done'; next.scoreA = 13; next.scoreB = 5;
    }
    expect(result().groupConfirmations).toEqual([{ groupNo: 1, confirmation: 'reference' }]);
    board.stages.push({ ...stage, id: 'next-gde', stageOrder: 2, format: 'single_elim', config: { ...stage.config, format: 'single_elim' } });
    board.entries.push({ stageId: 'next-gde', teamId: board.teams.find(t => t.divisionId === stage.divisionId)!.id, seedInStage: 1, groupNo: null });
    expect(result().groupConfirmations).toEqual([{ groupNo: 1, confirmation: 'reference' }]);
    board.groupConfirmations = [{ stageId: stage.id, groupNo: 1, ranking: null, legacy: true, confirmedAt: board.readAt }];
    expect(result().groupConfirmations).toEqual([{ groupNo: 1, confirmation: 'confirmed' }]);
    board.entries = board.entries.filter(e => e.stageId !== 'next-gde');
    expect(result().groupConfirmations).toEqual([{ groupNo: 1, confirmation: 'reference' }]);
    expect(toPublicTournamentV1(board).results.finalPlacements.filter(p => p.stageId !== stage.id).every(p => !('groupConfirmations' in p))).toBe(true);
  });
});
