import { expect, it } from 'vitest';

import { stageHasScores } from './stage-has-scores';

it.each([
  { stageId: 'target', status: 'pending', scoreA: 1, scoreB: null, expected: true },
  { stageId: 'target', status: 'pending', scoreA: null, scoreB: 1, expected: true },
  { stageId: 'target', status: 'pending', scoreA: 0, scoreB: null, expected: true },
  { stageId: 'target', status: 'playing', scoreA: null, scoreB: null, expected: true },
  { stageId: 'target', status: 'done', scoreA: null, scoreB: null, expected: true },
  { stageId: 'target', status: 'pending', scoreA: null, scoreB: null, expected: false },
  { stageId: 'other', status: 'done', scoreA: 13, scoreB: 0, expected: false },
] as const)('checks $stageId $status ($scoreA, $scoreB)', ({ expected, ...match }) => {
  expect(stageHasScores([match], 'target')).toBe(expected);
});

it('allows an empty stage', () => {
  expect(stageHasScores([], 'target')).toBe(false);
});

it('checks an actual start when present in a match record', () => {
  const match = { stageId: 'target', status: 'pending', scoreA: null, scoreB: null } as const;
  expect(stageHasScores([{ ...match, actualStartedAt: null }], 'target')).toBe(false);
  expect(stageHasScores([{ ...match, actualStartedAt: '2026-12-18T01:00:00Z' }], 'target')).toBe(true);
});
