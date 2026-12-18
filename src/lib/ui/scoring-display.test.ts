import { describe, expect, it } from 'vitest';
import {
  actualClockOf, canForfeitRow, canScoreRow, filterScoreRows, groupScoreRows, initialScoreDay, scoreDateLabel, scoreNavigation,
  scoreRowDate, sortScoreRows, visibleScoreRows, type ScoreRow,
} from '@/app/(app)/t/[id]/scoring/model';

const BASE: ScoreRow = {
  id: 'm1', stageId: 'stage', matchKey: 'se:r1:m1', teamAId: 'a', teamBId: 'b',
  divisionId: 'division', divisionOrder: 1, divisionName: '公開組', divisionLabel: '組別 1 · 公開組',
  stageName: '決賽', stageOrder: 1, matchNo: 1, matchNoLabel: '場次 1', label: '第 1 輪',
  fullLabel: '場次 1 · 決賽 · 第 1 輪', teamA: '藍隊', teamB: '紅隊', timeLabel: '09:00',
  scheduledAt: '2026-08-01T09:00:00+08:00', exactTime: true, actualStartedAt: null,
  court: 1, minute: 540, mode: 'timed', pointsToWin: 13, endsLimit: 0,
  scoreA: null, scoreB: null, endScores: null, status: 'pending', conditional: false,
  availability: { kind: 'ready' },
};
function row(matchNo: number, overrides: Partial<ScoreRow> = {}): ScoreRow {
  return { ...BASE, id: `m${matchNo}`, matchKey: `se:r1:m${matchNo}`, matchNo,
    matchNoLabel: `場次 ${matchNo}`, fullLabel: `場次 ${matchNo} · 決賽`, ...overrides };
}

describe('scoring display helpers', () => {
  it('formats recorded start clocks in Asia/Taipei without altering the CAS timestamp', () => {
    const match = row(1, { actualStartedAt: '2026-08-01T16:05:00.123456+00:00' });
    expect(actualClockOf(match)).toBe('00:05');
    expect(match.actualStartedAt).toBe('2026-08-01T16:05:00.123456+00:00');
    expect(actualClockOf(BASE)).toBeNull();
  });
  it('sorts numerically by match number without mutating rows or CAS data', () => {
    const input = [row(100), row(2), row(11)];
    const ordered = sortScoreRows(input);
    expect(ordered.map((match) => match.matchNo)).toEqual([2, 11, 100]);
    expect(input.map((match) => match.matchNo)).toEqual([100, 2, 11]);
    expect(ordered[0]).toBe(input[1]);
    expect(ordered[0].endScores).toBeNull();
  });

  it('segments by time while preserving global numbering after time adjustments', () => {
    const input = [row(3), row(1), row(2, { minute: 600, timeLabel: '10:00', status: 'playing' })];
    const groups = groupScoreRows(input);
    expect(groups.map((group) => group.rows.map((match) => match.matchNo))).toEqual([[1], [2], [3]]);
    expect(groups.map((group) => group.current)).toEqual([false, true, false]);
    expect(new Set(groups.map((group) => group.key)).size).toBe(3);
  });

  it('shows 4 scheduled or 12 current rows, and expands and collapses 64 courts', () => {
    const matches = Array.from({ length: 64 }, (_, index) => row(index + 1, { court: index + 1 }));
    const scheduled = groupScoreRows(matches)[0];
    expect(visibleScoreRows(scheduled, false)).toHaveLength(4);
    expect(visibleScoreRows(scheduled, true)).toHaveLength(64);
    expect(visibleScoreRows(scheduled, false)).toHaveLength(4);
    matches[20] = row(21, { court: 21, status: 'playing' });
    matches[22] = row(23, { court: 23, status: 'done', availability: { kind: 'done' } });
    const current = groupScoreRows(matches)[0];
    expect(current).toMatchObject({ current: true, liveCount: 1, doneCount: 1 });
    expect(visibleScoreRows(current, false)).toHaveLength(12);
    expect(visibleScoreRows(current, false, true)).toHaveLength(64);
    expect(visibleScoreRows(current, true)).toHaveLength(64);
  });

  it('keeps the current time highlighted while status filtering hides its playing row', () => {
    const matches = [row(1, { status: 'playing' }), row(2)];
    const filtered = filterScoreRows(matches, { status: 'sched' });
    expect(groupScoreRows(filtered, matches)[0]).toMatchObject({ current: true, liveCount: 0 });
  });

  it('derives multiple calendar days and keeps unassigned rows reachable', () => {
    expect(scoreRowDate(row(1), '2026-08-01')).toBe('2026-08-01');
    expect(scoreRowDate(row(2, { minute: 1980 }), '2026-08-01')).toBe('2026-08-02');
    expect(scoreRowDate(row(3, { minute: -60 }), '2026-08-01')).toBe('2026-07-31');
    expect(scoreDateLabel('2026-08-01')).toBe('8/1（六）');
    const unscheduled = row(3, { minute: null });
    expect(filterScoreRows([row(1), unscheduled], { day: 'unscheduled', eventDate: '2026-08-01' })).toEqual([unscheduled]);
  });

  it('starts on an occupied day for a deep-linked division or unscheduled matches', () => {
    const matches = [row(1), row(2, { divisionId: 'later', minute: 1980 })];
    expect(initialScoreDay(matches, '2026-08-01', 'later', ['2026-08-01', '2026-08-02'])).toBe('2026-08-02');
    expect(initialScoreDay([row(3, { minute: null })], '2026-08-01', '', ['2026-08-01'])).toBe('unscheduled');
    expect(initialScoreDay([row(4, { minute: 1980 })], '2026-08-01', '', ['2026-08-01', '2026-08-02'])).toBe('2026-08-02');
  });

  it('combines day, division, number or team search, and status without changing the payload', () => {
    const matches = [row(11), row(12, { minute: 1980 }), row(13, { divisionId: 'other' }),
      row(14, { status: 'playing', teamA: 'Team Alpha' })];
    expect(filterScoreRows(matches, { query: '場次 11' })).toEqual([matches[0]]);
    expect(filterScoreRows(matches, { day: '2026-08-01', eventDate: '2026-08-01',
      divisionId: 'division', query: ' alpha ', status: 'live' })).toEqual([matches[3]]);
    expect(filterScoreRows(matches, { query: '不存在' })).toEqual([]);
    expect(filterScoreRows(matches, { query: '紅隊' })).toHaveLength(4);
  });

  it('navigates only the filtered match-number sequence and skips every unscorable row', () => {
    const matches = [row(7, { availability: { kind: 'done' }, status: 'done' }),
      row(6, { teamBId: null }), row(5, { availability: { kind: 'void', reason: '不用打' } }),
      row(4, { availability: { kind: 'bye', winnerTeamId: 'a' } }),
      row(3, { availability: { kind: 'waiting', reason: '等待', dependencies: [] } }), row(2), row(1)];
    expect(scoreNavigation(matches, 'm2')).toEqual({ previous: matches[6], next: matches[0] });
    expect(scoreNavigation(matches, 'm1').previous).toBeNull();
    expect(scoreNavigation(matches, 'm7').next).toBeNull();
    expect(scoreNavigation(matches.filter((match) => match.matchNo !== 7), 'm2').next).toBeNull();
    expect(scoreNavigation(matches, 'missing')).toEqual({ previous: null, next: null });
    expect(matches.filter(canScoreRow).map((match) => match.matchNo)).toEqual([7, 2, 1]);
  });
});

it('legacy forfeit entrance follows playing/pending rules and availability', () => {
  expect(canForfeitRow(BASE)).toBe(true);
  expect(canForfeitRow({ ...BASE, status: 'playing', scoreA: 6, scoreB: 4 })).toBe(true);
  expect(canForfeitRow({ ...BASE, status: 'playing', scoreA: 6, scoreB: 4, teamBId: null })).toBe(false);
  expect(canForfeitRow({ ...BASE, status: 'done', scoreA: 13, scoreB: 4 })).toBe(false);
  expect(canForfeitRow({ ...BASE, scoreA: 1 })).toBe(false);
});
