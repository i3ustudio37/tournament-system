import { describe, expect, it } from 'vitest';
import fixture from './contract/__snapshots__/v1-fixture.json';
import type { PublicMatchV1, PublicTournamentV1 } from './contract/v1';
import { HOME_STATUS_LABEL, homeDates, homeMeta, homeOfflineLine, homeStatus } from './home-card';

const snapshot = (): PublicTournamentV1 => structuredClone(fixture) as PublicTournamentV1;
const match = (overrides: Partial<PublicMatchV1> = {}): PublicMatchV1 => ({
  ...snapshot().matches[0], bye: false, reserved: false, voided: false,
  courtNo: 1, scheduledAt: null, status: 'pending', scoreA: null, scoreB: null, ...overrides,
});
const day = (date: string, dayOrder = 1) => ({ ...snapshot().schedule.days[0], date, dayOrder });

describe('App-style home card', () => {
  it.each([
    [[], 'upcoming'],
    [[match()], 'upcoming'],
    [[match({ status: 'playing' })], 'playing'],
    [[match({ status: 'done', scoreA: 13, scoreB: 0 })], 'finished'],
    [[match({ status: 'done', scoreA: 13 })], 'playing'],
    [[match({ status: 'done', scoreA: 13, scoreB: 0, courtNo: null })], 'playing'],
    [[match({ status: 'playing', bye: true }), match({ status: 'done', voided: true }), match({ status: 'playing', reserved: true })], 'upcoming'],
    [[match({ status: 'done', scoreA: 13, scoreB: 0 }), match({ reserved: true })], 'playing'],
    [[match({ status: 'done', scoreA: 13, scoreB: 0 }), match({ bye: true }), match({ reserved: true, voided: true })], 'finished'],
    [[match({ status: 'done', courtNo: null, scheduledAt: '2026-11-03T00:00:00Z', scoreA: 0, scoreB: 13 })], 'finished'],
  ] as [PublicMatchV1[], string][])('judges matches %j as %s', (matches, expected) => {
    const s = snapshot();
    s.results.standings.forEach((table) => { delete table.provisional; });
    expect(homeStatus({ ...s, matches })).toBe(expected);
  });

  it('keeps the three App labels', () => {
    expect(HOME_STATUS_LABEL).toEqual({ playing: '進行中', upcoming: '即將開始', finished: '已結束' });
  });

  it('formats a single day and sorts multi-day events without mutating the schedule', () => {
    const s = snapshot();
    s.schedule.days = [day('2026-10-30')];
    expect(homeDates(s)).toBe('10/30');
    s.schedule.days = [day('2026-11-09', 2), day('2026-11-08', 1)];
    expect(homeDates(s)).toBe('11/8–11/9');
    expect(s.schedule.days[0].dayOrder).toBe(2);
    s.schedule.days = [day('2026-12-31'), day('2027-01-02', 2)];
    expect(homeDates(s)).toBe('12/31、1/2');
    s.schedule.days = [day('2026-08-05')];
    expect(homeDates(s)).toBe('8/5');
    s.schedule.days = [day('2026-11-08'), day('2026-11-08', 2)];
    expect(homeDates(s)).toBe('11/8');
  });

  it('omits absent dates and venues', () => {
    const s = snapshot();
    s.schedule.days = [day('2026-11-08')];
    s.tournament.venue = '  台北  ';
    expect(homeMeta(s)).toBe('11/8 · 台北');
    s.tournament.venue = '  ';
    expect(homeMeta(s)).toBe('11/8');
    s.schedule.days = [];
    expect(homeDates(s)).toBeNull();
    expect(homeMeta(s)).toBeNull();
    s.tournament.venue = '台北';
    expect(homeMeta(s)).toBe('台北');
  });

  it('shows stale snapshot readAt in the snapshot time zone only while offline', () => {
    const s = { ...snapshot(), readAt: '2026-11-03T01:05:00Z' };
    expect(homeOfflineLine({ status: 'ok', snapshot: s, stale: true })).toBe('離線，資料更新於 09:05');
    expect(homeOfflineLine({ status: 'ok', snapshot: s })).toBeNull();
    expect(homeOfflineLine({ status: 'unavailable' })).toBeNull();
  });
});


it.each([true, false, undefined])('uses provisional standings for home status (%s)', (provisional) => {
  const s = snapshot();
  s.matches = [match({ status: 'done', scoreA: 13, scoreB: 0 })];
  s.results.standings[0].provisional = provisional;
  expect(homeStatus(s)).toBe(provisional ? 'playing' : 'finished');
});
