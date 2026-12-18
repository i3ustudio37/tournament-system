import { describe, expect, it } from 'vitest';

import { absolutePublicUrl, formatEventDate, publicPath, summaryLine } from './format';

describe('formatEventDate', () => {
  it('renders a calendar day in Traditional Chinese', () => {
    expect(formatEventDate('2026-08-15')).toBe('2026 年 8 月 15 日');
  });

  it('drops the leading zeroes of month and day', () => {
    expect(formatEventDate('2026-01-05')).toBe('2026 年 1 月 5 日');
  });

  it('does not shift the day for viewers west of UTC', () => {
    // The bug this guards: new Date('2026-08-15') is midnight UTC, which is
    // 2026-08-14 in the Americas. A `date` column has no zone, so the day must
    // survive formatting unchanged.
    expect(formatEventDate('2026-08-15')).toContain('15 日');
  });

  it('passes through null and anything unrecognised', () => {
    expect(formatEventDate(null)).toBeNull();
    expect(formatEventDate('unknown')).toBe('unknown');
  });
});

describe('publicPath', () => {
  it('is the /p/<slug> route', () => {
    expect(publicPath('spring-cup-abc234')).toBe('/p/spring-cup-abc234');
  });
});

describe('absolutePublicUrl', () => {
  it('builds the stable public URL from the current origin and slug', () => {
    expect(absolutePublicUrl('https://scores.example.test', 'spring-cup-abc234')).toBe(
      'https://scores.example.test/p/spring-cup-abc234',
    );
  });
});

describe('summaryLine', () => {
  it('joins the stated parts with a middle dot', () => {
    expect(summaryLine({ eventDate: '2026-08-15', venue: '臺北田徑場', teamCount: 12 })).toBe(
      '2026 年 8 月 15 日 · 臺北田徑場 · 12 隊',
    );
  });

  it('omits parts that were never stated', () => {
    expect(summaryLine({ eventDate: null, venue: null, teamCount: 0 })).toBe('0 隊');
    expect(summaryLine({ eventDate: null, venue: '中央公園', teamCount: 4 })).toBe(
      '中央公園 · 4 隊',
    );
  });
});
