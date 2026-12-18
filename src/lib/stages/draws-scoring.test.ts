import { describe, expect, it } from 'vitest';
import { computeStandings, type StageConfig } from '@/lib/engine';
import { statusFor } from './results';
import { validateTotals } from './scoring';

const base: StageConfig = { format: 'round_robin', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 5 } };

describe('draw score completion matches the SQL stage helper', () => {
  it.each([
    ['RR timed enabled', { ...base, allowDraws: true }, true],
    ['RR ends enabled', { ...base, allowDraws: true, time: { mode: 'ends', endsLimit: 4, minutesPerEnd: 5, bufferMinutes: 5 } }, true],
    ['stored RR capability survives mode change', { ...base, allowDraws: true, time: { ...base.time, mode: 'open' } }, true],
    ['RR disabled', { ...base, allowDraws: false }, false],
    ['RR legacy', base, false],
    ...(['swiss', 'single_elim', 'double_elim', 'group_double_elim'] as const).map((format) => [format, { ...base, format, allowDraws: true }, false] as const),
  ] satisfies (readonly [string, StageConfig, boolean])[])('%s', (_name, config, allowed) => {
    for (const score of [0, 2, 13]) {
      expect(validateTotals({ a: String(score), b: String(score) }, config, true).ok).toBe(allowed);
      expect(statusFor(score, score, true, config)).toBe(allowed ? 'done' : 'playing');
      expect(validateTotals({ a: String(score), b: String(score) }, config, false).ok).toBe(true);
      expect(statusFor(score, score, false, config)).toBe('playing');
    }
    expect(validateTotals({ a: '14', b: '14' }, config, true).ok).toBe(false);
    expect(statusFor(13, 2, true, config)).toBe('done');
  });

  it('matches the integration RPC result: 2:2 done gives each team drawn=1 and points=1', () => {
    expect(validateTotals({ a: '2', b: '2' }, { ...base, allowDraws: true }, true).ok).toBe(true);
    const teams = ['a', 'b'].map((id) => ({ id, name: id }));
    const rows = computeStandings(teams, [{ key: 'rr:g1:r1:m1', teamAId: 'a', teamBId: 'b', scoreA: 2, scoreB: 2 }], undefined, { allowDraws: true });
    expect(rows.map(({ drawn, points, won, lost }) => ({ drawn, points, won, lost }))).toEqual([
      { drawn: 1, points: 1, won: 0, lost: 0 }, { drawn: 1, points: 1, won: 0, lost: 0 },
    ]);
  });
});
