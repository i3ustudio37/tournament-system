import { describe, expect, it } from 'vitest';

import { END_OF_DAY_MINUTE, formatClockMinute, normalizeClockText, parseClockText } from './clock-text';

describe('parseClockText', () => {
  it.each([
    ['0800', 480],
    ['800', 480],
    ['8', 480],
    ['08', 480],
    ['1230', 750],
    ['08:00', 480],
    ['8:05', 485],
    ['0000', 0],
    ['2359', 1439],
    [' 0930 ', 570],
    ['０８００', 480],
    ['08：30', 510],
  ])('reads %j', (text, minute) => {
    expect(parseClockText(text)).toBe(minute);
  });

  it.each(['', '2400', '24:00', '24', '2500', '1260', '960', '12:60', '12345', '8.30', '8:5', 'ab', '-800'])(
    'rejects %j without guessing',
    (text) => {
      expect(parseClockText(text)).toBeNull();
    },
  );

  it('accepts 24:00 only where the field allows the end of the day', () => {
    for (const text of ['2400', '24:00', '24']) {
      expect(parseClockText(text, { allowEndOfDay: true })).toBe(END_OF_DAY_MINUTE);
    }
    expect(parseClockText('2401', { allowEndOfDay: true })).toBeNull();
    expect(parseClockText('24:30', { allowEndOfDay: true })).toBeNull();
  });

  it('rejects non-string input', () => {
    expect(parseClockText(null)).toBeNull();
    expect(parseClockText(800)).toBeNull();
  });
});

describe('normalizeClockText', () => {
  it('tidies a valid time to HH:MM', () => {
    expect(normalizeClockText('800')).toBe('08:00');
    expect(normalizeClockText('2400', { allowEndOfDay: true })).toBe('24:00');
  });

  it('leaves blank and invalid text untouched', () => {
    expect(normalizeClockText('')).toBe('');
    expect(normalizeClockText('2400')).toBe('2400');
    expect(normalizeClockText('12:60')).toBe('12:60');
  });

  it('formats minutes', () => {
    expect(formatClockMinute(485)).toBe('08:05');
    expect(formatClockMinute(END_OF_DAY_MINUTE)).toBe('24:00');
  });
});
