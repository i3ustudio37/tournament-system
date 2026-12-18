import { describe, expect, it } from 'vitest';

import { buildGroupTabModel, groupTabQueryKey, parseGroupSelection, parseStageSelection } from './group-tabs';

describe('group tabs', () => {
  const groups = [
    { groupNo: 1, label: 'E' },
    { groupNo: 2, label: 'F' },
    { groupNo: 3, label: 'G' },
  ];

  it('builds concise labels from the supplied S12b group letters', () => {
    expect(buildGroupTabModel('stage-2', groups, null).items.map((item) => item.text))
      .toEqual(['E 組', 'F 組', 'G 組']);
  });

  it('defaults to the first group and reads a stage-scoped local group number', () => {
    expect(buildGroupTabModel('stage-2', groups, null).selectedGroupNo).toBe(1);
    expect(groupTabQueryKey('stage-2')).toBe('group.stage-2');
    expect(buildGroupTabModel('stage-2', groups, '3').selectedGroupNo).toBe(3);
  });

  it.each([null, '', '0', '-1', '1.5', 'abc', '4', '9007199254740992'])(
    'falls back to the first group for invalid or unavailable query value %s',
    (queryValue) => {
      expect(buildGroupTabModel('stage-2', groups, queryValue).selectedGroupNo).toBe(1);
    },
  );

  it('does not show tabs for a single group', () => {
    const model = buildGroupTabModel('stage-1', [groups[0]], '1');
    expect(model.showTabs).toBe(false);
    expect(model.selectedGroupNo).toBe(1);
    expect(model.items.map((item) => item.text)).toEqual(['E 組']);
  });
});

describe('organizer group and stage selection', () => {
  const groups = [{ groupNo: 1, label: 'A' }, { groupNo: 2, label: 'B' }];

  it('reads 全部, a known group, or falls back to the first group', () => {
    expect(parseGroupSelection(groups, 'all')).toBe('all');
    expect(parseGroupSelection(groups, '2')).toBe(2);
    expect(parseGroupSelection(groups, '9')).toBe(1);
    expect(parseGroupSelection(groups, null)).toBe(1);
    expect(parseGroupSelection([], null)).toBe('all');
  });

  it('opens the requested stage, then the fallback, then the first', () => {
    expect(parseStageSelection(['s1', 's2'], 's2')).toBe('s2');
    expect(parseStageSelection(['s1', 's2'], 'x', 's2')).toBe('s2');
    expect(parseStageSelection(['s1', 's2'], null)).toBe('s1');
    expect(parseStageSelection([], null)).toBeNull();
  });
});
