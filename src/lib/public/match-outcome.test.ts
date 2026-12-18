import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { matchOutcome } from '@participant/model/outcome';

const offline = { __offlineTest: { matchOutcome } };
vm.runInNewContext(readFileSync('public/offline.js', 'utf8'), offline);
const cases = [
  { status: 'done', scoreA: 0, scoreB: 0, expected: 'draw' },
  { status: 'done', scoreA: 6, scoreB: 6, expected: 'draw' },
  { status: 'done', scoreA: 13, scoreB: 6, expected: 'a' },
  { status: 'done', scoreA: 6, scoreB: 13, expected: 'b' },
  { status: 'playing', scoreA: 6, scoreB: 6, expected: null },
  { status: 'pending', scoreA: 0, scoreB: 0, expected: null },
  { status: 'future-value', scoreA: 13, scoreB: 6, expected: null },
  { status: 'done', scoreA: null, scoreB: null, expected: null },
  { status: 'done', scoreA: null, scoreB: 13, expected: null },
  { status: 'done', scoreA: 13, scoreB: null, expected: null },
];
describe('matchOutcome and offline mirror', () => {
  it.each(cases)('$status $scoreA:$scoreB → $expected', ({ expected, ...input }) => {
    expect(matchOutcome(input)).toBe(expected);
    expect(offline.__offlineTest.matchOutcome(input)).toBe(expected);
  });
});
