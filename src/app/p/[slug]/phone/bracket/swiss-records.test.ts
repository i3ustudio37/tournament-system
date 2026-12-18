import { expect, it } from 'vitest';
import type { BracketCard, BracketRound } from '@participant/model/bracket';
import { swissRounds } from './swiss-records';

function match(id: string, a: string | null, b: string | null, result: 'a' | 'b' | 'pending' | 'playing' | 'bye' = 'pending'): BracketCard {
  return { index: null, row: { id, matchNo: null, label: '', context: '', time: '09:00', court: '1 號場', courtName: '1 號場', courtNo: 1,
    badge: result === 'a' || result === 'b' ? 'done' : result, badgeLabel: '', conditional: false, score: result === 'a' ? '13 : 0' : result === 'b' ? '0 : 13' : null,
    a: { teamId: a, name: a ?? '待定', hint: null, winner: result === 'a' }, b: { teamId: b, name: b ?? '待定', hint: null, winner: result === 'b' } } };
}
const round = (n: number, matches: BracketCard[]): BracketRound => ({ key: String(n), title: `第 ${n} 輪`, matches });
const rounds = () => [round(1, [match('1', 'a', 'b', 'a'), match('2', 'c', 'd', 'a')]),
  round(2, [match('3', 'a', 'c', 'a'), match('4', 'b', 'd', 'a')]),
  round(3, [match('5', 'a', 'c'), match('6', 'b', 'd')])];

it('starts with a single 0–0 card containing all participating teams', () => {
  const first = swissRounds(rounds())[0].groups;
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ won: 0, lost: 0, teamCount: 4 });
  expect(first[0].matches.every((m) => !m.crossGroup)).toBe(true);
});
it('uses only prior rounds, puts cross-record matches in the higher card, counts exact-record participants and sorts', () => {
  const groups = swissRounds(rounds())[2].groups;
  expect(groups.map(({ won, lost, teamCount }) => [won, lost, teamCount])).toEqual([[2, 0, 1], [1, 1, 2]]);
  expect(groups.map((g) => g.matches.map((m) => [m.card.row.id, m.crossGroup]))).toEqual([[['5', true]], [['6', true]]]);
});
it('sorts equal wins by fewer losses, without counting pending or playing scores', () => {
  const pending = match('p', 'a', 'b', 'playing');
  pending.row.score = '13 : 0';
  const result = swissRounds([round(1, [pending, match('done', 'c', 'd', 'a')]), round(2, [match('ab', 'a', 'b'), match('d', 'd', null)])]);
  expect(result[1].groups.map(({ won, lost }) => [won, lost])).toEqual([[0, 0], [0, 1]]);
});
it('credits byes as wins immediately and counts forfeits through the existing decided winner', () => {
  const result = swissRounds([round(1, [match('bye', null, 'a', 'bye'), match('forfeit', 'b', 'c', 'b')]), round(2, [match('next', 'a', 'c'), match('b', 'b', null)])]);
  expect(result[1].groups.map(({ won, lost, teamCount }) => [won, lost, teamCount])).toEqual([[1, 0, 2], [0, 1, 1]]);
  expect(result[1].groups[0].matches[0].crossGroup).toBe(false);
});
it('does not carry records between stages or include current-round results', () => {
  expect(swissRounds([rounds()[0]])[0].groups[0]).toMatchObject({ won: 0, lost: 0 });
  expect(swissRounds([round(1, [match('fresh', 'a', 'b')])])[0].groups[0]).toMatchObject({ won: 0, lost: 0 });
});

it('renders all three third-round records in descending wins with correct team counts', () => {
  const games = [
    round(1, [match('ab', 'a', 'b', 'a'), match('cd', 'c', 'd', 'a'), match('ef', 'e', 'f', 'a')]),
    round(2, [match('ac', 'a', 'c', 'a'), match('be', 'b', 'e', 'a'), match('df', 'd', 'f', 'a')]),
    round(3, [match('ff', 'f', null), match('ce', 'c', 'e'), match('aa', 'a', null), match('bd', 'b', 'd')]),
  ];
  expect(swissRounds(games)[2].groups.map(({ won, lost, teamCount }) => [won, lost, teamCount])).toEqual([[2, 0, 1], [1, 1, 4], [0, 2, 1]]);
});
