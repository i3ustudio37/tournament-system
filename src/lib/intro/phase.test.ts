import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import cases from './phase.cases.json';
import { registrationPhase } from './phase';

describe('registration phase contract', () => {
  it.each(cases)('case $id is $phase', ({ opensAt, closesAt, immediately, now, phase }) => {
    expect(registrationPhase(opensAt, closesAt, immediately, Date.parse(now))).toBe(phase);
  });

  it('runs the exact same numbered cases in pgTAP', () => {
    const sql = readFileSync('supabase/tests/tournament_intro_test.sql', 'utf8');
    expect(JSON.parse(sql.split('$phase_cases$')[1])).toEqual(cases);
  });
});
