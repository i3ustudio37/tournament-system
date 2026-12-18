import { expect, it } from 'vitest';
import { rankCarouselFrame } from './carousel';
it('keeps the nearest card above its neighbors and interpolates only 5 percent of scale', () => {
  expect(rankCarouselFrame(0, 0, 362)).toEqual({ scale: 1, x: 0, y: 0, shadow: 1 });
  expect(rankCarouselFrame(1, 0, 362)).toEqual({ scale: .95, x: -9.05, y: 8, shadow: .5 });
  expect(rankCarouselFrame(1, .5, 362)).toEqual({ scale: .975, x: -4.525, y: 4, shadow: .75 });
});
