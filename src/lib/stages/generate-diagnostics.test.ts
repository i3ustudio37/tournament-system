import { describe, expect, it } from 'vitest';

import { MINUTES_PER_DAY } from '@/lib/engine';

import { generateTournamentSchedule } from './generate';
import { trialSchedule } from './trial';
import { threeDivisionEvent } from './trial-fixtures';

function trial(options: Parameters<typeof threeDivisionEvent>[0] = {}) {
  const event = threeDivisionEvent(options);
  return { event, ...trialSchedule({ tournamentId: 't', resources: event.schedule, divisions: event.divisions }) };
}

describe('generateTournamentSchedule: divisionSummaries', () => {
  it('summarises every division: matches, courts used, earliest start and latest end', () => {
    const { result, event } = trial();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.divisionSummaries.map((entry) => entry.divisionId)).toEqual(['A', 'B', 'C']);
    for (const summary of result.divisionSummaries) {
      const rows = result.stages
        .filter((entry) => entry.stage.divisionId === summary.divisionId)
        .flatMap((entry) => entry.rows)
        .filter((row) => row.court_no !== null && row.scheduled_at !== null);

      expect(summary.matchCount).toBe(rows.length);
      expect(summary.courtsUsed).toBe(new Set(rows.map((row) => row.court_no)).size);
      expect(summary.courtsUsed).toBeLessThanOrEqual(
        event.schedule.divisions.find((division) => division.id === summary.divisionId)!.courtNos.length,
      );
      expect(summary.start).not.toBeNull();
      expect(summary.end).not.toBeNull();
      expect(summary.end!.dayIndex * MINUTES_PER_DAY + summary.end!.minute)
        .toBeGreaterThan(summary.start!.dayIndex * MINUTES_PER_DAY + summary.start!.minute);
      expect(summary.start!.minute).toBeGreaterThanOrEqual(8 * 60);
      // Stage summaries add up to the division, and later stages end no earlier.
      expect(summary.stages.reduce((sum, stage) => sum + stage.matchCount, 0)).toBe(summary.matchCount);
    }
    const a = result.divisionSummaries[0];
    expect(a.stages.map((stage) => stage.stageName)).toEqual(['預賽', '決賽']);
    expect(a.stages[1].end!.minute).toBeGreaterThanOrEqual(a.stages[0].end!.minute);
  });
});

describe('generateTournamentSchedule: diagnostics on failure', () => {
  it('names the division, stage and round that did not fit, and keeps the error text', () => {
    const { result } = trial({ dayEndMinute: 16 * 60 });
    expect(result.ok).toBe(false);
    if (result.ok || !('diagnostics' in result) || !result.diagnostics) throw new Error('no diagnostics');

    // The sentence the page already showed is unchanged.
    expect(result.error).toMatch(/有 \d+ 場排不進比賽時間裡，已經取消寫入。/);
    const { unplaced, divisionSummaries, conflictCount } = result.diagnostics;
    expect(conflictCount).toBe(0);
    expect(unplaced.length).toBeGreaterThan(0);

    for (const division of unplaced) {
      expect(division.unplaced).toBe(division.rounds.reduce((sum, round) => sum + round.unplaced, 0));
      expect(result.error).toContain(`「${division.divisionName}」有 ${division.unplaced} 場`);
      expect(division.reasons.length).toBeGreaterThan(0);
      for (const round of division.rounds) {
        expect(round.stageName).not.toBe('');
        expect(round.round).toBeGreaterThanOrEqual(1);
        expect(round.roundSize).toBeGreaterThanOrEqual(round.unplaced);
      }
      // Rounds come in stage and round order.
      const order = division.rounds.map((round) => round.stageOrder * 1000 + round.round);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
    // The matches that did fit are summarised too.
    expect(divisionSummaries.map((entry) => entry.divisionId)).toEqual(['A', 'B', 'C']);
    expect(divisionSummaries.some((entry) => entry.matchCount > 0)).toBe(true);
  });

  it('points at the division whose own settings stopped generation', () => {
    const event = threeDivisionEvent();
    const broken = event.divisions.map((entry) => entry.division.id === 'B' ? { ...entry, stages: [] } : entry);
    const result = generateTournamentSchedule({
      tournamentId: 't', resources: event.schedule, divisions: broken, drawSnapshots: {},
    });
    expect(result.ok).toBe(false);
    if (result.ok || !('diagnostics' in result)) throw new Error('expected diagnostics');
    expect(result.error).toContain('「樂活組」還沒有建立任何賽制階段');
    expect(result.diagnostics?.errorDivisionId).toBe('B');
  });
});
