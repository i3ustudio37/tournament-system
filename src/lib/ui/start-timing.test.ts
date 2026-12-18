import { describe, expect, it } from 'vitest';
import { inOverdueWindow, overdueWindow, startTiming, type StartTimingInput } from './start-timing';

const input: Parameters<typeof startTiming>[0] = {
  status: 'pending',
  scheduledAt: '2026-10-03T10:00:00+08:00',
  exactTime: true,
  actualStartedAt: null,
  startable: true,
  now: new Date('2026-10-03T10:00:01+08:00'),
};

describe('startTiming', () => {
  describe.each(['playing', 'done'] as const)('%s', (status) => {
    it.each([
      ['09:57:01', null],
      ['09:57:00', 'early'],
      ['10:04:59', null],
      ['10:05:00', 'late'],
    ] as const)('classifies actual start %s as %s', (clock, expected) => {
      expect(startTiming({
        ...input, status, actualStartedAt: `2026-10-03T${clock}+08:00`,
        startable: false, now: null,
      })).toBe(expected);
    });

    it('hides timing when no actual start was recorded', () => {
      expect(startTiming({ ...input, status })).toBeNull();
    });

    it.each([
      ['2026-10-04T00:01:00+08:00', '2026-10-03T23:58:00+08:00', 'early'],
      ['2026-10-03T23:58:00+08:00', '2026-10-04T00:03:00+08:00', 'late'],
    ] as const)('compares full timestamps across midnight', (scheduledAt, actualStartedAt, expected) => {
      expect(startTiming({ ...input, status, scheduledAt, actualStartedAt })).toBe(expected);
    });
  });

  it.each([
    ['pending', null],
    ['playing', '2026-10-03T09:57:00+08:00'],
    ['done', '2026-10-03T10:05:00+08:00'],
  ] as const)('hides all timing labels for estimated or missing schedule (%s)', (status, actualStartedAt) => {
    expect(startTiming({ ...input, status, actualStartedAt, exactTime: false })).toBeNull();
    expect(startTiming({ ...input, status, actualStartedAt, scheduledAt: null })).toBeNull();
  });

  it.each([
    ['2026-10-03T09:59:59+08:00', null],
    ['2026-10-03T10:00:00+08:00', null],
    ['2026-10-03T10:00:00.001+08:00', 'overdue'],
    ['2026-10-03T23:59:59+08:00', 'overdue'],
    ['2026-10-04T00:00:00+08:00', null],
    ['2026-10-02T23:59:59+08:00', null],
  ] as const)('uses a strict overdue boundary and scheduled Taipei date at %s', (now, expected) => {
    expect(startTiming({ ...input, now: new Date(now) })).toBe(expected);
  });

  it('does not mark waiting matches overdue', () => {
    expect(startTiming({ ...input, startable: false })).toBeNull();
  });

  it('hides overdue before the client clock is available', () => {
    expect(startTiming({ ...input, now: null })).toBeNull();
  });

  it.each([
    ['2026-10-03T15:58:00Z', '2026-10-03T16:01:00Z', null],
    ['2026-10-03T23:58:00+08:00', '2026-10-04T00:01:00+08:00', null],
    ['2026-10-03T15:58:00Z', '2026-10-03T15:59:00Z', 'overdue'],
    ['2026-10-03T23:58:00Z', '2026-10-04T00:01:00Z', 'overdue'],
  ] as const)('uses Asia/Taipei calendar dates regardless of timestamp offset', (scheduledAt, now, expected) => {
    expect(startTiming({ ...input, scheduledAt, now: new Date(now) })).toBe(expected);
  });

  it('accepts injected thresholds and a strict overdue grace boundary', () => {
    const rules = { earlyMinutes: 2, lateMinutes: 4, overdueGraceMinutes: 1 };
    expect(startTiming({ ...input, status: 'playing', actualStartedAt: '2026-10-03T09:58:00+08:00' }, rules)).toBe('early');
    expect(startTiming({ ...input, status: 'done', actualStartedAt: '2026-10-03T10:04:00+08:00' }, rules)).toBe('late');
    expect(startTiming({ ...input, now: new Date('2026-10-03T10:01:00+08:00') }, rules)).toBeNull();
    expect(startTiming({ ...input, now: new Date('2026-10-03T10:01:00.001+08:00') }, rules)).toBe('overdue');
  });

  it('hides timing for invalid dates', () => {
    expect(startTiming({ ...input, scheduledAt: 'invalid' })).toBeNull();
    expect(startTiming({ ...input, status: 'playing', actualStartedAt: 'invalid' })).toBeNull();
    expect(startTiming({ ...input, now: new Date('invalid') })).toBeNull();
  });
});

describe('overdueWindow', () => {
  it('uses strict grace and Taipei midnight boundaries independently of the injected clock', () => {
    const rules = { earlyMinutes: 3, lateMinutes: 5, overdueGraceMinutes: 2 };
    const window = overdueWindow({ ...input, now: null }, rules);
    expect(window).toEqual({ after: '2026-10-03T02:02:00.000Z', before: '2026-10-03T16:00:00.000Z' });
    const after = Date.parse(window!.after);
    const before = Date.parse(window!.before);
    for (const [nowMs, expected] of [[after, false], [after + 1, true], [before - 1, true], [before, false]] as const) {
      expect(inOverdueWindow(window, nowMs)).toBe(expected);
      expect(startTiming({ ...input, now: new Date(nowMs) }, rules) === 'overdue').toBe(expected);
    }
    expect(inOverdueWindow(window, NaN)).toBe(false);
    expect(inOverdueWindow(null, after + 1)).toBe(false);
    expect(overdueWindow({ ...input, scheduledAt: '2026-10-03T23:59:00+08:00' }, rules)).toBeNull();
    expect(overdueWindow({ ...input, scheduledAt: '2026-10-03T23:58:00+08:00' }, rules)).toBeNull();
  });

  it.each([
    { exactTime: false }, { startable: false }, { status: 'playing' }, { status: 'done' },
    { scheduledAt: null }, { scheduledAt: 'invalid' },
  ] satisfies Partial<StartTimingInput>[])('has no interval for %j', (patch) => {
    expect(overdueWindow({ ...input, ...patch })).toBeNull();
  });

  it('matches startTiming at 2000 deterministic random moments and schedule inputs', () => {
    let seed = 0x5eed1234;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const epoch = Date.parse('2024-01-01T00:00:00Z');
    for (let index = 0; index < 2000; index++) {
      const scheduled = epoch + Math.floor(random() * 365 * 3 * 86_400_000);
      const scheduledAt = index % 2 === 0 ? new Date(scheduled).toISOString()
        : new Date(scheduled + 8 * 3_600_000).toISOString().replace('Z', '+08:00');
      const sample: StartTimingInput = { ...input, scheduledAt,
        status: index % 7 === 0 ? 'playing' : index % 11 === 0 ? 'done' : 'pending',
        exactTime: index % 13 !== 0, startable: index % 17 !== 0, now: null };
      const rules = { earlyMinutes: 3, lateMinutes: 5, overdueGraceMinutes: Math.floor(random() * 180) };
      const nowMs = scheduled + Math.floor((random() * 3 - 1) * 86_400_000);
      const window = overdueWindow(sample, rules);
      expect(inOverdueWindow(window, nowMs), `sample ${index}`).toBe(
        startTiming({ ...sample, now: new Date(nowMs) }, rules) === 'overdue',
      );
    }
  });
});
