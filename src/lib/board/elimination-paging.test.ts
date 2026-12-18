import { expect, it } from 'vitest';
import { eliminationPaging } from './elimination-paging';

it('offers only the initial position when both rounds and the podium fit', () => {
  expect(eliminationPaging(3, 200, 25, 24, 650)).toEqual({
    contentWidth: 650,
    stops: [{ column: 0, left: 0 }],
  });
});

it('reveals 28 pixels of the previous minimum-width card and aligns the last page to the right inset', () => {
  const viewport = 744;
  const { contentWidth, stops } = eliminationPaging(6, 155, 15, 24, viewport);
  expect(stops).toEqual([{ column: 0, left: 0 }, { column: 1, left: 136 }, { column: 5, left: 219 }]);
  expect(24 + 140 - stops[1].left).toBe(28);
  expect(contentWidth - stops.at(-1)!.left).toBe(viewport);
});

it('coalesces stops close to the end and represents small overflows with two stops', () => {
  expect(eliminationPaging(5, 200, 25, 24, 838).stops).toEqual([
    { column: 0, left: 0 }, { column: 4, left: 185 },
  ]);
  expect(eliminationPaging(5, 200, 25, 24, 1022).stops).toEqual([
    { column: 0, left: 0 }, { column: 4, left: 1 },
  ]);
});
