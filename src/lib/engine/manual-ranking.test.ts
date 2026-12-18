import { describe, expect, it } from 'vitest';
import { computeStandings } from './standings';
import { rankingBasis } from './manual-ranking';
const teams = ['a','b','c','d'].map(id => ({ id, name: id }));
const results = [ { key: 'ab', teamAId: 'a', teamBId: 'b', scoreA: 13, scoreB: 5 }, { key: 'cd', teamAId: 'c', teamBId: 'd', scoreA: 13, scoreB: 7 } ];
describe('computeStandings manual option', () => {
  it('overlays both legacy and named rules, preserving statistics and clearing tie metadata', () => {
    for (const options of [undefined, { rule: 'diff-v1' as const }]) {
      const auto = computeStandings(teams.slice(0,2), results, undefined, options);
      const manual = [{ groupNo: 0, teamIds: ['b','a'], basis: rankingBasis(auto) }];
      const got = computeStandings(teams.slice(0,2), results, undefined, { ...options, manual });
      expect(got.map(r => r.teamId)).toEqual(['b','a']);
      expect(got.map(r => r.rank)).toEqual([1,2]);
      for (const row of got) {
        expect(row).toMatchObject({ ...auto.find(r => r.teamId === row.teamId), rank: row.rank, manual: true, decidedBy: null, tieResolution: null });
      }
    }
  });
  it('applies only the selected group, with case-insensitive canonical tied blocks', () => {
    const groups = { a: 1, b: 1, c: 2, d: 2 };
    const auto = computeStandings(teams, [], groups);
    const got = computeStandings(teams, [], groups, { manual: [{ groupNo: 1, teamIds: ['B','A'], basis: [['B','A']] }] });
    expect(got.filter(r => r.group === 1).map(r => r.teamId)).toEqual(['b','a']);
    expect(got.filter(r => r.group === 2)).toEqual(auto.filter(r => r.group === 2));
  });
  it('ignores expired basis, missing members and duplicates; revives when automatic ranks return', () => {
    const field = teams.slice(0,2);
    const auto = computeStandings(field, results);
    for (const manual of [
      { teamIds: ['b','a'], basis: [['b'],['a']] },
      { teamIds: ['a'], basis: rankingBasis(auto) },
      { teamIds: ['b','b'], basis: rankingBasis(auto) },
      { teamIds: ['b','c'], basis: rankingBasis(auto) },
    ]) expect(computeStandings(field, results, undefined, { manual: [{ groupNo: 0, ...manual }] })).toEqual(auto);
    const options = { manual: [{ groupNo: 0, teamIds: ['b','a'], basis: rankingBasis(auto) }] };
    expect(computeStandings(field, [], undefined, options).some(r => r.manual)).toBe(false);
    expect(computeStandings(field, results, undefined, options).every(r => r.manual)).toBe(true);
  });
});
