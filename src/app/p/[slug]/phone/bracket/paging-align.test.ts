import { describe, expect, it } from 'vitest';
import { roundPaging, nearestPage } from './paging';
import { minimapSize, minimapTarget } from './minimap';
describe('App edge paging', () => {
  it('reveals 28 points of the prior round and docks the final right edge at 16 points', () => {
    expect(roundPaging(5, 160, 20, 402).offsets).toEqual([0, 128, 288, 410, 410]);
    expect(roundPaging(2, 160, 20, 402).offsets).toEqual([0]);
    expect(nearestPage(63, [0, 128, 288, 410])).toBe(0);
    expect(nearestPage(65, [0, 128, 288, 410])).toBe(1);
  });
  it('shows the map inclusively at 1.5x, and centers/clamps a map tap', () => {
    expect(minimapSize(449, 599, 300, 400, false)).toBeNull();
    expect(minimapSize(450, 599, 300, 400, false)).toEqual({ width: 120 * 450 / 599, height: 120 });
    expect(minimapTarget(.9, .9, 800, 1000, 400, 500)).toEqual({ left: 400, top: 500 });
  });
});
