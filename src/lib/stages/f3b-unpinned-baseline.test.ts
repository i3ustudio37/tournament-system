import { describe, expect, it, vi } from 'vitest';

import { scheduleMatches } from '@/lib/engine/scheduler';
import type { DivisionSchedule, GeneratedMatch, ScheduledMatch } from '@/lib/engine/types';
import { generateTournamentSchedule } from './generate';
import { eventMinute, matchKeyOf, matchRef } from './schedule';
import baseline from './__fixtures__/f3b-unpinned-baseline.json';

vi.hoisted(() => {
  process.env.SEED_TEST_ALL_NO_AUTORUN = '1';
});
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => { throw new Error('The baseline must not access a database'); },
}));

const { f3bUnpinnedCases } = await import('./__fixtures__/f3b-unpinned-baseline');
const cases = f3bUnpinnedCases();

function verifyTurnaround(divisions: DivisionSchedule[], placed: ScheduledMatch[]) {
  const byKey = new Map(placed.map((row) => [row.key, row]));
  const priorByTeam = new Map<string, number>();
  const bufferByKey = new Map<string, number>();
  const known = (match: GeneratedMatch) => [match.a, match.b].flatMap((slot) => slot.kind === 'team' ? [slot.teamId] : []);

  for (const { stages } of divisions) {
    let previousStageEnd = -Infinity;
    for (const stage of [...stages].sort((a, b) => a.stageOrder - b.stageOrder)) {
      const byBareKey = new Map(stage.matches.map((match) => [matchKeyOf(match.key), match]));
      const plays = stage.matches.filter(({ a, b, reserved }) => reserved || (a.kind !== 'bye' && b.kind !== 'bye'));
      const endOf = (key: string) => {
        const row = byKey.get(key);
        return row === undefined ? -Infinity : row.startMinute + row.durationMinutes + stage.config.time.bufferMinutes;
      };
      for (const match of plays) {
        const start = byKey.get(match.key)?.startMinute;
        expect(start, match.key).toBeDefined();
        bufferByKey.set(match.key, stage.config.time.bufferMinutes);
        const sources = [match.a, match.b].flatMap((slot) => {
          if (slot.kind === 'band') return slot.sources;
          return slot.kind === 'winner_of' || slot.kind === 'loser_of' ? [slot.matchKey] : [];
        });
        for (const key of sources) {
          const predecessor = byBareKey.get(key);
          if (predecessor !== undefined) expect(start, `${key} → ${match.key}`).toBeGreaterThanOrEqual(endOf(predecessor.key));
        }
        if (known(match).some((id) => id.startsWith('adv:'))) {
          expect(start, match.key).toBeGreaterThanOrEqual(previousStageEnd);
        }
        if (match.reserved) {
          const sources = plays.filter(({ round }) => round === match.round - 1);
          expect(start, match.key).toBeGreaterThanOrEqual(Math.max(...sources.map(({ key }) => endOf(key))));
        }
      }
      previousStageEnd = Math.max(...plays.map(({ key }) => endOf(key)));
    }

    priorByTeam.clear();
    const byMatch = new Map(stages.flatMap(({ matches }) => matches.map((match) => [match.key, match] as const)));
    for (const row of placed.filter(({ key }) => byMatch.has(key)).sort((a, b) => a.startMinute - b.startMinute)) {
      for (const team of new Set(known(byMatch.get(row.key)!))) {
        expect(row.startMinute, `${team} at ${row.key}`).toBeGreaterThanOrEqual(priorByTeam.get(team) ?? -Infinity);
        priorByTeam.set(team, row.startMinute + row.durationMinutes + bufferByKey.get(row.key)!);
      }
    }
  }
  expect(byKey.size).toBe(placed.length);
  expect(placed).toHaveLength(bufferByKey.size);
}

describe('Q24 unpinned scheduling output', () => {
  const names = cases.map(({ name }) => name);
  expect(new Set(names).size).toBe(9);
  expect(baseline.scheduler.map(({ name }) => name)).toEqual(names);
  expect(baseline.generation.map(({ name }) => name)).toEqual(names);

  for (const [index, { name, divisions, options, input }] of cases.entries()) {
    const scheduled = JSON.stringify(baseline.scheduler[index].outcome);
    const generated = JSON.stringify(baseline.generation[index].outcome);

    it(`scheduleMatches ${name} without pins`, () => {
      const outcome = scheduleMatches(divisions, options);
      expect(JSON.stringify(outcome)).toBe(scheduled);
      expect(outcome.unplaced).toEqual([]);
      verifyTurnaround(divisions, outcome.placed);
      if (name === 'starfield/sequential') {
        expect(JSON.stringify(scheduleMatches(divisions, { ...options, courtSharing: undefined }))).toBe(scheduled);
      }
    });
    it(`scheduleMatches ${name} with empty pins`, () => {
      expect(JSON.stringify(scheduleMatches(divisions, options, undefined, []))).toBe(scheduled);
    });
    it(`generateTournamentSchedule ${name} without pins`, () => {
      const outcome = generateTournamentSchedule(input);
      expect(JSON.stringify(outcome)).toBe(generated);
      if (!outcome.ok) throw new Error(outcome.error);
      const date = input.resources.days[0].date;
      const scheduledRows = outcome.stages.flatMap(({ stage, rows }) => rows.flatMap((row): ScheduledMatch[] => {
        if (row.court_no == null || row.scheduled_at == null) return [];
        const { time } = stage.config;
        const startMinute = eventMinute(row.scheduled_at, date);
        return [{
          key: matchRef(stage.id, row.match_key), divisionId: stage.divisionId, court: row.court_no,
          startMinute, dayIndex: Math.floor(startMinute / 1440), exactTime: row.exact_time ?? false,
          durationMinutes: time.mode === 'ends' ? time.endsLimit! * time.minutesPerEnd! : time.minutes!,
        }];
      }));
      verifyTurnaround(divisions, scheduledRows);
      if (name === 'starfield/sequential') {
        const resources = { ...input.resources, courtSharing: undefined };
        expect(JSON.stringify(generateTournamentSchedule({ ...input, resources }))).toBe(generated);
      }
    });
    it(`generateTournamentSchedule ${name} with empty pins`, () => {
      expect(JSON.stringify(generateTournamentSchedule({ ...input, pinnedMatches: [] }))).toBe(generated);
    });
  }
});
