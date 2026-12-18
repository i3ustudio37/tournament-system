import { describe, expect, it } from 'vitest';

import { rulesModeDateLabel } from './rules-view';

const section = (key: string) => ({ key, hidden: false, title: '', body: '' });

describe('rulesModeDateLabel', () => {
  const days = [
    { date: '2026-08-02', startMinute: 540, endMinute: 1080 },
    { date: '2026-08-01', startMinute: 540, endMinute: 1080 },
  ];

  it('shows the range when chapter 四 is visible', () => {
    expect(rulesModeDateLabel({ document: { version: 1, sections: [section('dates')] }, source: { eventDays: days } }))
      .toBe('2026 年 8 月 1 日 – 2026 年 8 月 2 日');
    expect(rulesModeDateLabel({ document: { version: 1, sections: [section('dates')] }, source: { eventDays: [days[1]] } }))
      .toBe('2026 年 8 月 1 日');
  });

  it('shows nothing when only chapter 五 is visible, or there are no days', () => {
    expect(rulesModeDateLabel({ document: { version: 1, sections: [section('times')] }, source: { eventDays: days } })).toBeNull();
    expect(rulesModeDateLabel({ document: { version: 1, sections: [section('dates')] }, source: { eventDays: null } })).toBeNull();
    expect(rulesModeDateLabel({ document: { version: 1, sections: [section('dates')] }, source: { eventDays: [] } })).toBeNull();
  });
});
