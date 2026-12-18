import { expect, it, vi } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { disableCourtIntent, disableCourtMatch, selectDisableCourt, finishDisableMove } from './court-disable-flow';
const data = boardFixture(16);
it('toggles empty and disabled courts; occupied courts require a move', () => {
  expect(disableCourtIntent(data, 4, false, false)).toBe('toggle');
  expect(disableCourtIntent(data, 11, false, false)).toBe('toggle');
  for (const court of [1, 3]) expect(disableCourtIntent(data, court, false, false)).toBe('move');
  expect(disableCourtIntent(data, 4, true, false)).toBe('blocked');
  expect(disableCourtIntent(data, 4, false, true)).toBe('blocked');
  expect(disableCourtMatch(data, 3)?.boardStatus).toBe('wt');
});
it('only a successful matching move submits disable; reports the second write failure', async () => {
  const disable = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const flow = { courtNo: 3, matchId: 'match' };
  expect(await finishDisableMove(flow, 'match', false, disable)).toBe(false);
  expect(await finishDisableMove(null, 'match', true, disable)).toBe(false);
  expect(await finishDisableMove(flow, 'other', true, disable)).toBe(false);
  expect(disable).not.toHaveBeenCalled();
  expect(await finishDisableMove(flow, 'match', true, disable)).toBe(true);
  expect(disable).toHaveBeenLastCalledWith(3, true);
  expect(await finishDisableMove(flow, 'match', true, disable)).toBe(false);
});

it('selects an occupied court, cancels on repeat, replaces with another and clears on empty', () => {
  expect(selectDisableCourt(data, 3, null, false, false)).toEqual({ awaitingMove: 3, toggle: false });
  expect(selectDisableCourt(data, 3, 3, false, false)).toEqual({ awaitingMove: null, toggle: false });
  expect(selectDisableCourt(data, 1, 3, false, false)).toEqual({ awaitingMove: 1, toggle: false });
  expect(selectDisableCourt(data, 4, 3, false, false)).toEqual({ awaitingMove: null, toggle: true });
  expect(selectDisableCourt(data, 11, 3, false, false)).toEqual({ awaitingMove: null, toggle: true });
  expect(selectDisableCourt(data, 1, 3, true, false)).toEqual({ awaitingMove: 3, toggle: false });
  expect(selectDisableCourt(data, 1, 3, false, true)).toEqual({ awaitingMove: 3, toggle: false });
});
