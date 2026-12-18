/**
 * Test-only: a three-division event (about 110 playable matches) used by the
 * trial, readiness and advice tests. Pure data; nothing here is imported by app code.
 */

import type { StageConfig, StageFormat, Team } from '@/lib/engine';
import { fixtureCourts, fixtureDays, fixtureDivisionWith } from '@/lib/divisions/fixtures';
import type { EventSchedule } from '@/lib/divisions/types';

import type { DivisionGenerationInput } from './generate';
import type { StageRecord } from './types';

export function teamsOf(count: number, prefix: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `${prefix}000${String(index).padStart(4, '0')}-0000-4000-8000-000000000000`,
    name: `隊伍 ${prefix}-${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

export function stageOf(
  id: string,
  stageOrder: number,
  name: string,
  format: StageFormat,
  config: Omit<StageConfig, 'format'>,
  divisionId: string,
): StageRecord {
  return { id, stageOrder, name, format, config: { format, ...config }, divisionId, status: 'draft' };
}

const TIMED = { mode: 'timed', minutes: 40, bufferMinutes: 10 } as const;

export interface ThreeDivisionOptions {
  /** Closing time of the single event day. */
  dayEndMinute?: number;
  courtCount?: number;
}

export function threeDivisionEvent(options: ThreeDivisionOptions = {}): {
  schedule: EventSchedule;
  divisions: DivisionGenerationInput[];
  stages: StageRecord[];
} {
  const days = fixtureDays({
    dayStartMinute: 8 * 60,
    dayEndMinute: options.dayEndMinute ?? 24 * 60,
    breaks: [{ startMinute: 12 * 60, durationMinutes: 40, label: '午休' }],
  });
  const courts = fixtureCourts(options.courtCount ?? 8);
  const all = courts.map((court) => court.courtNo);
  const a = fixtureDivisionWith(days, { id: 'A', name: '公開組', divisionOrder: 1, courtNos: all });
  const b = fixtureDivisionWith(days, { id: 'B', name: '樂活組', divisionOrder: 2, courtNos: all });
  const c = fixtureDivisionWith(days, { id: 'C', name: '女子組', divisionOrder: 3, courtNos: all.slice(-4) });

  const aStages = [
    stageOf('A1', 1, '預賽', 'round_robin', {
      pointsToWin: 11, groupCount: 3, groupMethod: 'random', sameUnit: 'separate', advanceCount: 8, time: TIMED,
    }, 'A'),
    stageOf('A2', 2, '決賽', 'single_elim', {
      pointsToWin: 13, advanceCount: null, placementScope: 8, tieMode: 'playoff',
      time: { mode: 'open', minutes: 55, bufferMinutes: 10 },
    }, 'A'),
  ];
  const bStages = [
    stageOf('B1', 1, '預賽', 'round_robin', {
      pointsToWin: 11, groupCount: 2, groupMethod: 'random', sameUnit: 'separate', advanceCount: 4, time: TIMED,
    }, 'B'),
    stageOf('B2', 2, '決賽', 'single_elim', {
      pointsToWin: 13, advanceCount: null, placementScope: 4, tieMode: 'playoff', time: TIMED,
    }, 'B'),
  ];
  const cStages = [
    stageOf('C1', 1, '單敗淘汰', 'single_elim', {
      pointsToWin: 13, advanceCount: null, placementScope: 4, tieMode: 'playoff', time: TIMED,
    }, 'C'),
  ];

  return {
    schedule: { days, courts, divisions: [a, b, c] },
    divisions: [
      { division: a, stages: aStages, roster: teamsOf(18, 1) },
      { division: b, stages: bStages, roster: teamsOf(12, 2) },
      { division: c, stages: cStages, roster: teamsOf(10, 3) },
    ],
    stages: [...aStages, ...bStages, ...cStages],
  };
}
