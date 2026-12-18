import { describe, expect, it } from 'vitest';
import { fixtureDays } from '@/lib/divisions/fixtures';
import { buildGenerateReadiness } from './generate-readiness';
import { schedulePanelModel, scheduleRegenerateConfirm, scheduleStageLines } from './generate-panel-model';
import { buildScheduleOverview, scheduleHours, scheduleOverflow, visibleRoundLabels } from './schedule-overview';
import { scheduleAllRail, scheduleDivisionRail } from './schedule-rail';
import { threeDivisionEvent } from './trial-fixtures';
import { eventTimestamp } from './mapping';
import type { ScoredMatchRecord } from './results';

function input(options?: Parameters<typeof threeDivisionEvent>[0], mode?: 'alternate' | 'sequential') {
  const event = threeDivisionEvent(options);
  const schedule = { ...event.schedule, courtSharing: { mode: mode ?? 'alternate', fillIdleCourts: true } };
  return {
    tournamentId: 'event',
    schedule,
    teams: event.divisions.flatMap(({ division, roster }) => roster.map(team => ({ ...team, divisionId: division.id }))),
    stages: event.stages,
    matches: [] as ScoredMatchRecord[],
    drawSnapshots: {},
  };
}

const build = (fixture: ReturnType<typeof input>) =>
  buildScheduleOverview({ ...fixture, readiness: buildGenerateReadiness(fixture) });

describe('schedule overview', () => {
  it('uses deterministic trials and keeps every published round time separate from the noon break', () => {
    const fixture = input();
    const result = build(fixture);
    expect(result).toEqual(build(fixture));
    expect(result.divisions.every(division => division.fit === 'fits')).toBe(true);
    expect(result.divisions.every(division => division.matchCount > 0 && division.rounds.length > 0)).toBe(true);
    expect(result.divisions.flatMap(division => division.rounds).some(round => round.minute >= 720 && round.minute < 760)).toBe(false);
    expect(result.divisions[0].spans.some(span => span.final)).toBe(true);
    expect(scheduleHours(result.days, result.courtCount)).toBe('08:00–24:00 · 午休 12:00–12:40 · 8 面場地');
  });

  it('uses stored timestamps across days and derives each daily round start from the earliest match', () => {
    const fixture = input();
    fixture.schedule.days = [
      ...fixtureDays().map(day => ({ ...day, date: '2026-12-12' })),
      ...fixtureDays().map(day => ({ ...day, date: '2026-12-13', id: 'next', dayOrder: 2 })),
    ];
    const stored = (stageId: string, date: string, minute: number): ScoredMatchRecord => ({
      id: `${stageId}:${minute}`, stageId, matchKey: `${stageId}:${minute}`, roundNo: 1, groupNo: 1,
      teamAId: null, teamBId: null, scoreA: null, scoreB: null, endScores: null, matchNo: 1, courtNo: 1,
      scheduledAt: eventTimestamp(date, minute), exactTime: true, conditional: false, status: 'pending',
    });
    fixture.matches = [
      stored('A1', '2026-12-12', 540), stored('A1', '2026-12-12', 480),
      stored('A2', '2026-12-13', 900),
    ];
    const division = build(fixture).divisions[0];
    expect(division.generation.state).toBe('generated');
    expect(division.matchCount).toBe(3);
    expect(division.start).toEqual({ dayIndex: 0, minute: 480 });
    expect(division.end).toEqual({ dayIndex: 1, minute: 955 });
    expect(division.rounds.map(({ dayIndex, minute }) => [dayIndex, minute])).toEqual([[0, 480], [1, 900]]);
  });

  it('uses different court sharing policies when calculating each division range', () => {
    const alternate = build(input(undefined, 'alternate'));
    const sequential = build(input(undefined, 'sequential'));
    expect(alternate.matchCount).toBe(sequential.matchCount);
    expect(alternate.divisions.map(division => division.end)).not.toEqual(sequential.divisions.map(division => division.end));
  });

  it('counts every stored match for a generated division and uses trial counts for the remaining divisions', () => {
    const fixture = input();
    const preview = build(fixture);
    const date = fixture.schedule.days[0].date;
    fixture.matches = [16, 12].flatMap((count, stageIndex) =>
      Array.from({ length: count }, (_, index): ScoredMatchRecord => {
        const stageId = `A${stageIndex + 1}`;
        const id = `${stageId}:${index}`;
        const placed = index < count - 4;
        return {
          id, stageId, matchKey: id, roundNo: index + 1, groupNo: null, teamAId: null, teamBId: null,
          scoreA: null, scoreB: null, endScores: null, matchNo: index + 1, courtNo: placed ? 1 : null,
          scheduledAt: placed ? eventTimestamp(date, 480 + stageIndex * 120 + index) : null,
          exactTime: true, conditional: false, status: 'pending',
        };
      }));

    const overview = build(fixture);
    const [generated, ...remaining] = overview.divisions;
    expect(generated.generation.state).toBe('generated');
    expect(generated.matchCount).toBe(28);
    expect(generated.rounds).toHaveLength(20);
    expect(scheduleStageLines(generated, overview.days).map(stage => stage.matchCount)).toEqual([16, 12]);
    expect(remaining.map(division => division.matchCount)).toEqual(preview.divisions.slice(1).map(division => division.matchCount));
    const total = 28 + preview.divisions.slice(1).reduce((sum, division) => sum + division.matchCount, 0);
    expect(overview.matchCount).toBe(total);
    expect(scheduleDivisionRail(generated, overview.days).count).toBe(28);
    expect(scheduleAllRail(overview).count).toBe(total);
    expect(schedulePanelModel(overview, 'event', 'A', { isPublished: false }).selected?.matchCount).toBe(28);
    const counts = { adjustedMatchCount: 0, lockedMatchCount: 0 };
    expect(scheduleRegenerateConfirm(overview, { divisionId: 'A' }, counts).impacts[0]).toBe('28 場會重新排');
    expect(scheduleRegenerateConfirm(overview, { mode: 'all' }, counts).impacts[0]).toBe(`${total} 場會重新排`);
  });

  it('diagnoses overflow with the existing trial and measures the combined server-side calculation', () => {
    const fixture = input({ courtCount: 8, dayEndMinute: 12 * 60 });
    const start = performance.now();
    const result = build(fixture);
    const elapsed = performance.now() - start;
    console.info(`S10b server-side calculation: ${elapsed.toFixed(1)} ms (readiness + overview + overflow)`);
    expect(elapsed).toBeLessThan(2000);
    expect(result.divisions.some(division => division.fit === 'unplaced' && division.unplaced > 0)).toBe(true);
    expect(result.divisions.some(division => division.overflow !== null)).toBe(true);
    expect(result.divisions.every(division => division.rounds.every(round => round.minute < 720))).toBe(true);
  });

  it('uses the original division closing time for the overflow diagnosis', () => {
    const days = fixtureDays({ dayEndMinute: 1020 });
    expect(scheduleOverflow({
      days: [{ dayIndex: 0, date: days[0].date, windows: [], startMinute: 480, endMinute: 960, breakMinutes: 0 }],
      availableMinutes: 480, neededEnd: { dayIndex: 0, date: days[0].date, minute: 1060 }, fitsBy2400: true,
      stages: [], matchLongerThanWindow: false,
    }, days)).toEqual({ date: days[0].date, minute: 1060, closingMinute: 960, minutes: 100 });
  });

  it('hides overlapping labels only and recomputes when wider', () => {
    const positions = [0, 0.03, 0.35, 0.5, 0.53, 1];
    expect(visibleRoundLabels(positions, 300, 25)).toEqual([true, false, true, true, false, true]);
    expect(visibleRoundLabels(positions, 1500, 25)).toEqual([true, true, true, true, true, true]);
    expect(visibleRoundLabels([0, 1], 25, 25)).toEqual([true, false]);
  });
});
