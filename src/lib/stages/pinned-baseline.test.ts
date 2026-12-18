import { describe, expect, it, vi } from 'vitest';

import { scheduleMatches } from '@/lib/engine/scheduler';
import { generateTournamentSchedule } from './generate';
import baseline from './__fixtures__/pinned-baseline.json';

vi.hoisted(() => { process.env.SEED_TEST_ALL_NO_AUTORUN = '1'; });
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => { throw new Error('The baseline must not access a database'); },
}));

const { pinnedBaselineCases } = await import('./__fixtures__/pinned-baseline');
const cases = pinnedBaselineCases();

describe('Q24 scheduling with omitted or empty pins', () => {
  for (const { name, outcome } of baseline.scheduler) {
    const { args: [divisions, options, existing] } = cases.scheduler.find((entry) => entry.name === name)!;
    const expected = JSON.stringify(outcome);

    it(`scheduleMatches ${name} without pins`, () => {
      expect(JSON.stringify(scheduleMatches(divisions, options, existing))).toBe(expected);
    });
    it(`scheduleMatches ${name} with empty pins`, () => {
      expect(JSON.stringify(scheduleMatches(divisions, options, existing, []))).toBe(expected);
    });
  }

  for (const { name, outcome } of baseline.generation) {
    const { input } = cases.generation.find((entry) => entry.name === name)!;
    const expected = JSON.stringify(outcome);

    it(`generateTournamentSchedule ${name} without pins`, () => {
      expect(JSON.stringify(generateTournamentSchedule(input))).toBe(expected);
    });
    it(`generateTournamentSchedule ${name} with empty pins`, () => {
      expect(JSON.stringify(generateTournamentSchedule({ ...input, pinnedMatches: [] }))).toBe(expected);
    });
  }
});
