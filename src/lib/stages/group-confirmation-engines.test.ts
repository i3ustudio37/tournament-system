import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { buildStageStandings, countOutstanding } from './results';
import { placementSeedsForStageData, planPropagation, resolveStagePlacements } from './propagate';
import { matchRef } from './schedule';
import { generateGroupDoubleElimination, isWalkover } from '@/lib/engine';

describe('G2 prerequisite: existing engines resolve completed groups independently', () => {
  it('round robin includes every entrant in a completed group while another group is pending', () => {
    const b = fixtureBoard();
    const stage = { ...b.stages[0], config: { ...b.stages[0].config, groupCount: 2 } };
    const template = b.matches[0];
    const matches = [
      { ...template, groupNo: 1, teamAId: 'team-1', teamBId: 'team-2', status: 'done' as const, scoreA: 13, scoreB: 5 },
      { ...template, id: 'other', matchKey: 'rr:g2:r1:m1', groupNo: 2, teamAId: 'team-3', teamBId: 'team-4', status: 'pending' as const, scoreA: null, scoreB: null },
    ];
    const tables = buildStageStandings({ manualRankings: [], stage, matches, teams: b.teams, entries: [] }).tables;
    expect(tables[0].outstanding).toBe(0);
    expect(tables[0].standings.map(r => [r.teamId, r.rank])).toEqual([['team-1', 1], ['team-2', 2]]);
    expect(tables[1].outstanding).toBe(1);
  });
  it('Swiss includes every entrant after the final round, independently of other stages', () => {
    const b = fixtureSwissBoard();
    const stage = b.stages[0];
    const table = buildStageStandings({ manualRankings: [], stage, matches: b.matches.filter(m => m.stageId === stage.id), teams: b.teams, entries: b.entries.filter(e => e.stageId === stage.id) });
    expect(table.provisional).toBe(false);
    expect(table.tables[0].outstanding).toBe(0);
    expect(table.tables[0].standings).toHaveLength(5);
    expect(table.tables[0].standings.every(r => r.rank >= 1 && r.rank <= 5)).toBe(true);
  });
  it('group double elimination returns every decided place for a completed group while the other is pending', () => {
    const b = fixtureBracketBoard();
    const stage = b.stages.find(s => s.id === 'stage-gde')!;
    const teams = b.teams.filter(t => t.divisionId === stage.divisionId);
    const template = b.matches.find(m => m.stageId === stage.id)!;
    const generated = generateGroupDoubleElimination(teams, stage.config);
    b.matches = b.matches.filter(m => m.stageId !== stage.id).concat(generated.matches.map((m, i) => ({
      ...template, id: `gde-${i}`, matchKey: m.key, roundNo: m.round, groupNo: m.group ?? null,
      teamAId: m.a.kind === 'team' ? m.a.teamId : null,
      teamBId: m.b.kind === 'team' ? m.b.teamId : null,
      courtNo: isWalkover(m) ? null : 1, scheduledAt: isWalkover(m) ? null : template.scheduledAt,
      scoreA: null, scoreB: null, status: 'pending', conditional: m.conditional === true,
    })));
    const seeds = placementSeedsForStageData(b.entries, b.teams);
    for (let i = 0; i < 60; i++) {
      const plan = planPropagation(b.stages, b.matches, seeds);
      b.matches = b.matches.map(m => {
        const update = plan.updates.find(u => u.matchId === m.id);
        return update ? { ...m, teamAId: update.teamAId, teamBId: update.teamBId } : m;
      });
      const next = b.matches.find(m => m.stageId === stage.id && m.groupNo === 1 && m.status !== 'done' && m.teamAId && m.teamBId && !plan.voided.includes(matchRef(m.stageId, m.matchKey)));
      if (!next) break;
      next.status = 'done'; next.scoreA = 13; next.scoreB = 5;
    }
    const voided = new Set(planPropagation(b.stages, b.matches, seeds).voided);
    expect(countOutstanding(b.matches.filter(m => m.stageId === stage.id && m.groupNo === 1), voided)).toBe(0);
    expect(countOutstanding(b.matches.filter(m => m.stageId === stage.id && m.groupNo === 2), voided)).toBeGreaterThan(0);
    const places = resolveStagePlacements(stage, b.matches, seeds.get(stage.id))!.placements.filter(p => p.group === 1);
    expect(places).toHaveLength(6);
    expect(places.every(p => p.teamId !== null)).toBe(true);
    expect(places.map(p => p.rank)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
