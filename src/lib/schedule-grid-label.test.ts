import { describe, expect, it } from 'vitest';

import { splitScheduleGridLabel } from './schedule-grid-label';

describe('splitScheduleGridLabel', () => {
  it.each([
    ['第 1 輪 第 10 場', '第 1 輪', '第 10 場'],
    ['勝部 · 第 2 輪 第 1 場', '勝部 · 第 2 輪', '第 1 場'],
    ['冠軍賽 第 2 場', '冠軍賽', '第 2 場'],
  ])('splits %s into a round and match line', (label, primary, secondary) => {
    expect(splitScheduleGridLabel(label)).toEqual({ primary, secondary });
  });

  it('keeps a round-only label on one line', () => {
    expect(splitScheduleGridLabel('A 組 · 第 1 輪')).toEqual({
      primary: 'A 組 · 第 1 輪',
      secondary: null,
    });
  });
});
