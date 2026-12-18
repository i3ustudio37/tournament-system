import { describe, expect, it } from 'vitest';

import type { StageConfig } from '@/lib/engine';
import { forfeitScore, isForfeitable, type ForfeitTarget } from '@/app/(app)/t/[id]/scoring/forfeit';
import { NOT_FORFEITABLE_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { defaultStageConfig, readStageConfig } from './config';
import { validateTotals } from './scoring';

const A = '60000000-0000-4000-8000-000000000001';
const B = '60000000-0000-4000-8000-000000000002';
const PENDING: ForfeitTarget = {
  teamAId: A, teamBId: B, scoreA: null, scoreB: null, endScores: null, status: 'pending',
};

function config(mode: 'timed' | 'open' | 'ends', pointsToWin: number): StageConfig {
  const base = defaultStageConfig('single_elim');
  return {
    ...base,
    pointsToWin,
    time: mode === 'ends'
      ? { mode, minutes: 45, bufferMinutes: 10, endsLimit: 8 }
      : { mode, minutes: 45, bufferMinutes: 10 },
  };
}

/** TS counterpart of `private.atomic_score_state_valid_v1` for a final-score-only write (end_scores null). */
function dbAcceptsFinalScoreOnly(
  pointsToWin: number,
  next: { scoreA: number; scoreB: number; endScores: unknown; status: string },
): boolean {
  return pointsToWin > 0
    && next.scoreA >= 0 && next.scoreB >= 0
    && next.scoreA <= pointsToWin && next.scoreB <= pointsToWin
    && (next.status === 'playing' || next.status === 'done')
    && next.endScores === null
    && (next.status === 'playing' || next.scoreA !== next.scoreB);
}

describe('forfeitScore', () => {
  for (const mode of ['timed', 'open', 'ends'] as const) {
    for (const pointsToWin of [7, 11, 13, 15]) {
      it(`${mode}, pointsToWin ${pointsToWin}: the opponent wins ${pointsToWin}:0 as a finished, final-score-only match`, () => {
        const stage = config(mode, pointsToWin);
        const aForfeits = forfeitScore(PENDING, stage, 'a');
        const bForfeits = forfeitScore(PENDING, stage, 'b');

        expect(aForfeits).toEqual({
          ok: true, value: { scoreA: 0, scoreB: pointsToWin, endScores: null, status: 'done' },
        });
        expect(bForfeits).toEqual({
          ok: true, value: { scoreA: pointsToWin, scoreB: 0, endScores: null, status: 'done' },
        });

        for (const result of [aForfeits, bForfeits]) {
          if (!result.ok) throw new Error('unreachable');
          const { scoreA, scoreB } = result.value;
          // what saveScore would accept for the same finishing score...
          expect(validateTotals({ a: String(scoreA), b: String(scoreB) }, stage, true))
            .toEqual({ ok: true, value: { a: scoreA, b: scoreB } });
          // ...and what the database accepts as a done match.
          expect(dbAcceptsFinalScoreOnly(pointsToWin, result.value)).toBe(true);
        }
      });
    }
  }

  it('refuses a stage whose cap cannot hold a decided score', () => {
    expect(forfeitScore(PENDING, config('open', 0), 'a')).toMatchObject({ ok: false });
  });

  it.each([['a', 3, 7], ['b', 7, 3]] as const)('records both scores when %s forfeits', (side, scoreA, scoreB) => {
    const stage = { ...config('open', 13), forfeitWinScore: 7, forfeitLoseScore: 3 };
    expect(forfeitScore(PENDING, stage, side)).toEqual({
      ok: true, value: { scoreA, scoreB, endScores: null, status: 'done' },
    });
  });

  it.each([7, 8, -1, 2.5, '3', NaN, null])('rejects a directly supplied losing score of %s', (score) => {
    const stage = { ...config('open', 13), forfeitWinScore: 7, forfeitLoseScore: score as number };
    expect(forfeitScore(PENDING, stage, 'a')).toEqual({
      ok: false, error: '「棄權方分數」必須是 0 到 6 之間的整數。',
    });
  });

  it.each([0, 14, 7.5, 2 ** 53, '7', NaN, null])('rejects a directly supplied winning score of %s', (score) => {
    const stage = { ...config('open', 13), forfeitWinScore: score as number };
    expect(forfeitScore(PENDING, stage, 'a')).toEqual({
      ok: false, error: '「棄權勝方分數」必須是 1 到 13 之間的整數。',
    });
  });

  it('uses defaults after stored invalid scores have been normalized away', () => {
    const base = config('open', 13);
    const stored = readStageConfig({ ...base, forfeitWinScore: '7', forfeitLoseScore: 13 }, base.format);
    expect(forfeitScore(PENDING, stored, 'a')).toEqual(forfeitScore(PENDING, base, 'a'));
  });
});

describe('isForfeitable / forfeitScore refuse anything but an unplayed, fully seated match', () => {
  it.each([
    ['a team missing (waiting)', { teamAId: null }],
    ['both teams missing', { teamAId: null, teamBId: null }],
    ['a bye (one side empty)', { teamBId: null }],
    ['already finished', { status: 'done' as const, scoreA: 13, scoreB: 4 }],
    ['pending but carrying a score', { scoreA: 1, scoreB: 0 }],
    ['pending but carrying per-end history', { endScores: [{ a: 1, b: 0 }] }],
  ])('%s', (_label, patch) => {
    const match = { ...PENDING, ...patch };
    expect(isForfeitable(match)).toBe(false);
    for (const side of ['a', 'b'] as const) {
      expect(forfeitScore(match, config('open', 13), side)).toEqual({ ok: false, error: NOT_FORFEITABLE_ERROR });
    }
  });

  it('accepts the plain unplayed match', () => {
    expect(isForfeitable(PENDING)).toBe(true);
  });
});

it.each([null, [{ a: 5, b: 3 }]])('playing overwrites scores and end history %j', (endScores) => {
  const match = { ...PENDING, status: 'playing' as const, scoreA: 5, scoreB: 3, endScores };
  expect(isForfeitable(match)).toBe(true);
  expect(forfeitScore(match, config('open', 11), 'b')).toEqual({ ok: true, value: { scoreA: 11, scoreB: 0, endScores: null, status: 'done' } });
});
