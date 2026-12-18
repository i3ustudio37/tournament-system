import { describe, expect, it } from 'vitest';

import {
  SLUG_PATTERN,
  SUFFIX_LENGTH,
  generateSlug,
  randomSuffix,
  slugBase,
} from './slug';

describe('slugBase', () => {
  it('lowercases and hyphenates latin names', () => {
    expect(slugBase('2026 National Open')).toBe('2026-national-open');
  });

  it('collapses runs of separators and trims the ends', () => {
    expect(slugBase('  --Spring / Cup!!  ')).toBe('spring-cup');
  });

  it('returns empty for a name with no ASCII alphanumerics', () => {
    expect(slugBase('全國法式滾球錦標賽')).toBe('');
    expect(slugBase('・（）')).toBe('');
  });

  it('keeps the latin fragments of a mixed name', () => {
    expect(slugBase('2026 全國 Open 錦標賽')).toBe('2026-open');
  });

  it('never ends in a hyphen, even when the length cap cuts mid-word', () => {
    const base = slugBase(`${'a'.repeat(56)} bbbb`);

    expect(base.endsWith('-')).toBe(false);
    expect(base).toBe('a'.repeat(56));
  });

  it('leaves room for a suffix inside the 64-character ceiling', () => {
    expect(slugBase('x'.repeat(200)).length).toBeLessThanOrEqual(64 - 1 - SUFFIX_LENGTH);
  });
});

describe('randomSuffix', () => {
  it('is the declared length and drawn from the slug alphabet', () => {
    for (let i = 0; i < 200; i += 1) {
      const suffix = randomSuffix();

      expect(suffix).toHaveLength(SUFFIX_LENGTH);
      expect(suffix).toMatch(/^[a-z0-9]+$/);
      expect(suffix).not.toMatch(/[lo01]/);
    }
  });

  it('differs between consecutive calls', () => {
    const seen = new Set(Array.from({ length: 50 }, () => randomSuffix()));

    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('generateSlug', () => {
  it('appends the suffix to a usable base', () => {
    expect(generateSlug('Spring Cup', 'abc234')).toBe('spring-cup-abc234');
  });

  it('falls back to the bare suffix when the name yields no base', () => {
    expect(generateSlug('全國法式滾球錦標賽', 'abc234')).toBe('abc234');
  });

  it('satisfies the database CHECK for every kind of name', () => {
    const names = [
      '全國法式滾球錦標賽',
      '2026 全國法式滾球錦標賽',
      'a',
      '-',
      '   ',
      '',
      '!!!',
      'x'.repeat(120),
      '２０２６ 全形',
      'Ünïcödé Cup',
    ];

    for (const name of names) {
      const slug = generateSlug(name);

      expect(slug, `slug for ${JSON.stringify(name)}`).toMatch(SLUG_PATTERN);
    }
  });

  it('produces a different slug on a retry for the same name', () => {
    expect(generateSlug('Spring Cup')).not.toBe(generateSlug('Spring Cup'));
  });
});
