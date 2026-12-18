import { describe, expect, it } from 'vitest';
import { defaultTournamentFilter, filterTournaments, taipeiToday, tournamentStatus } from './status';
import { formatEventDateRange } from './format';

const day = (eventDate: string | null, eventEndDate = eventDate) => ({ eventDate, eventEndDate });
const today = '2026-11-14';
describe('my tournament calendar status', () => {
  it.each([
    [day('2026-11-15', '2026-11-16'), 'upcoming'],
    [day('2026-11-13', '2026-11-15'), 'ongoing'],
    [day('2026-11-14', '2026-11-15'), 'ongoing'],
    [day('2026-11-13', '2026-11-14'), 'ongoing'],
    [day('2026-11-12', '2026-11-13'), 'ended'],
    [day(null), 'upcoming'],
    [day('2026-11-14'), 'ongoing'],
  ] as const)('classifies %j as %s with inclusive date bounds', (dates, status) => {
    expect(tournamentStatus(dates, today)).toBe(status);
  });
  it('uses the Taiwan day across UTC midnight and year boundaries', () => {
    expect(taipeiToday(new Date('2026-11-13T16:00:00Z'))).toBe(today);
    expect(taipeiToday(new Date('2026-11-13T15:59:59Z'))).toBe('2026-11-13');
    expect(taipeiToday(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
  });
  it('defaults to ongoing if present, otherwise upcoming even for an empty list', () => {
    expect(defaultTournamentFilter([day('2026-11-14')], today)).toBe('ongoing');
    expect(defaultTournamentFilter([day('2026-11-13')], today)).toBe('upcoming');
    expect(defaultTournamentFilter([], today)).toBe('upcoming');
  });
  it('sorts each segment and all without mutating query order', () => {
    const ongoing1 = day('2026-11-12', '2026-11-14');
    const ongoing2 = day('2026-11-13', '2026-11-15');
    const upcoming1 = day('2026-11-15');
    const upcoming2 = day('2026-11-20');
    const unset = day(null);
    const ended1 = day('2026-11-01', '2026-11-13');
    const ended2 = day('2026-11-05', '2026-11-12');
    const source = [unset, ended2, ongoing2, upcoming2, ended1, ongoing1, upcoming1];
    const original = [...source];
    expect(filterTournaments(source, 'ongoing', today)).toEqual([ongoing1, ongoing2]);
    expect(filterTournaments(source, 'upcoming', today)).toEqual([upcoming1, upcoming2, unset]);
    expect(filterTournaments(source, 'ended', today)).toEqual([ended1, ended2]);
    expect(filterTournaments(source, 'all', today)).toEqual([ongoing1, ongoing2, upcoming1, upcoming2, unset, ended1, ended2]);
    expect(source).toEqual(original);
  });
});
describe('event date range', () => {
  it.each([
    ['2026-11-14', '2026-11-15', '2026/11/14–11/15'],
    ['2026-08-30', '2026-09-01', '2026/08/30–09/01'],
    ['2026-12-31', '2027-01-01', '2026/12/31–2027/01/01'],
    ['2026-11-14', '2026-11-14', '2026/11/14'],
    ['2026-11-14', null, '2026/11/14'],
    ['2026-08-05', null, '2026/08/05'],
    [null, null, '尚未設定比賽日'],
  ])('formats %s through %s', (start, end, expected) => {
    expect(formatEventDateRange(start, end)).toBe(expected);
  });
});
