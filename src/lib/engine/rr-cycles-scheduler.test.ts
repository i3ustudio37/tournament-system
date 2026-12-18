import { describe, expect, it, vi } from 'vitest';

import { generateRoundRobin } from './roundRobin';
import { scheduleMatches, wholeEventDivision } from './scheduler';
import type { ScheduleOptions, StageConfig } from './types';

vi.mock(import('./round-robin-cycles'), async (importOriginal) => ({
  ...await importOriginal(),
  ROUND_ROBIN_CYCLES_ENABLED: true,
}));

const options: ScheduleOptions = {
  courtCount: 4,
  days: [{ startMinute: 540, endMinute: 1020, breaks: [] }],
};

function scheduleTwoCycles(teamCount: number, groupCount: number) {
  const config: StageConfig = {
    format: 'round_robin',
    cycleCount: 2,
    groupCount,
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 0 },
  };
  const teams = Array.from({ length: teamCount }, (_, seed) => ({
    id: `t${seed + 1}`, name: `Team ${seed + 1}`, seed: seed + 1,
  }));
  const bracket = generateRoundRobin(teams, config);
  const division = wholeEventDivision([{ stageOrder: 1, config, matches: bracket.matches }], options);
  const { placed, unplaced } = scheduleMatches([division], options);
  expect(unplaced).toEqual([]);
  expect(placed).toHaveLength(bracket.matches.length);

  const byKey = new Map(bracket.matches.map((match) => [match.key, match]));
  return placed.map(({ key, startMinute, durationMinutes }) => ({
    round: byKey.get(key)!.round,
    group: byKey.get(key)!.group,
    start: startMinute,
    end: startMinute + durationMinutes,
  }));
}

describe('scheduling two round-robin cycles', () => {
  it('places all six three-team rounds after the previous round has ended', () => {
    const matches = scheduleTwoCycles(3, 1);
    expect(matches.map(({ round }) => round)).toEqual([1, 2, 3, 4, 5, 6]);
    for (let index = 1; index < matches.length; index += 1) {
      expect(matches[index].start).toBeGreaterThanOrEqual(matches[index - 1].end);
    }
  });

  it('holds the four-team group until the five-team group has finished round five', () => {
    // Snake groups place five teams in group 1 and four in group 2.
    const matches = scheduleTwoCycles(9, 2);
    const lastOfFirstCycle = matches.filter(({ group, round }) => group === 1 && round === 5);
    const firstOfSecondCycle = matches.filter(({ group, round }) => group === 2 && round === 6);
    expect(lastOfFirstCycle).toHaveLength(2);
    expect(firstOfSecondCycle).toHaveLength(2);
    expect(matches.filter(({ group, round }) => group === 2 && (round === 4 || round === 5))).toEqual([]);
    expect(Math.min(...firstOfSecondCycle.map(({ start }) => start)))
      .toBeGreaterThanOrEqual(Math.max(...lastOfFirstCycle.map(({ end }) => end)));
  });
});
