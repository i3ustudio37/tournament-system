import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { occupancyMinutes } from '@/lib/engine/scheduler';
import {
  F3C_OCCUPANCY_FRAGMENT,
  OCCUPANCY_CASES,
  OCCUPANCY_FRAGMENT,
  occupancyConfigText,
  renderF3cOccupancyFixture,
  renderOccupancyFixture,
} from '../../../scripts/pgtap-cases-sql.mjs';

import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { readStageConfig } from './config';
import { findScheduleConflicts, playMinutes } from './schedule';
import { stageOf } from './trial-fixtures';
import type { MatchRecord } from './types';

interface OccupancyCase {
  label: string;
  config?: unknown;
  rawConfig?: string;
  ts: number;
  sql: number;
}

const ROOT = path.resolve(__dirname, '../../..');
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8');
const table = JSON.parse(read(OCCUPANCY_CASES)) as {
  cases: OccupancyCase[];
  pairedCases: { label: string; minutes: number; buffer: number; offset: number; court: boolean; team: boolean }[];
  playCases: { label: string; config: unknown; expected: number }[];
};

/** private.stage_occupancy_minutes_v1 caps at one week; the engine does not. */
const SQL_CAP = 10_080;

describe('court occupancy cases shared with private.stage_occupancy_minutes_v1', () => {
  it.each(table.cases.map((testCase) => [testCase.label, testCase] as const))(
    '%s',
    (_label, testCase) => {
      const config: unknown = JSON.parse(occupancyConfigText(testCase));
      expect(occupancyMinutes(readStageConfig(config, 'round_robin').time)).toBe(testCase.ts);
    },
  );

  it('keeps TS and SQL equal up to the cap, and SQL at the cap above it', () => {
    for (const testCase of table.cases) {
      expect(testCase.sql, testCase.label).toBe(Math.min(testCase.ts, SQL_CAP));
    }
    expect(table.cases.some((testCase) => testCase.ts > SQL_CAP)).toBe(true);
  });

  it('matches the committed pgTAP fragment (run node scripts/pgtap-cases-sql.mjs)', () => {
    expect(read(OCCUPANCY_FRAGMENT)).toBe(renderOccupancyFixture(table));
    expect(/^[\n\x20-\x7e]*$/.test(read(OCCUPANCY_FRAGMENT))).toBe(true);
  });
});


describe('organizer pair intervals shared with the SQL lock check', () => {
  it.each(table.playCases)('$label', ({ config, expected }) => {
    const stage = stageOf('a', 1, '初賽', 'round_robin', readStageConfig(config, 'round_robin'), 'division');
    expect(Math.min(playMinutes(stage), SQL_CAP)).toBe(expected);
  });

  it.each(table.pairedCases)('$label', ({ minutes, buffer, offset, court, team }) => {
    const resources = fixtureSchedule({ courtCount: 2 });
    const config = readStageConfig({ time: { mode: 'timed', minutes, bufferMinutes: buffer } }, 'round_robin');
    const stage = stageOf('a', 1, '初賽', 'round_robin', config, resources.divisions[0].id);
    const start = Date.parse('2026-08-15T23:30:00+08:00');
    const first: MatchRecord = {
      id: 'first', stageId: 'a', matchKey: 'r1', roundNo: 1, groupNo: 1, matchNo: 1,
      teamAId: 'team', teamBId: null, courtNo: 1, scheduledAt: new Date(start).toISOString(),
      exactTime: true, scoreA: null, scoreB: null, status: 'pending', conditional: false,
    };
    const second: MatchRecord = {
      ...first, id: 'other', matchKey: 'r2', matchNo: 2, scheduledAt: new Date(start + offset * 60_000).toISOString(),
    };
    const check = (courtNo: number) => findScheduleConflicts({
      stages: [stage], matches: [first, { ...second, courtNo }], resources,
      divisions: resources.divisions, eventDate: resources.days[0].date, teamNames: new Map([['team', '同一隊']]),
    }, { includeCourtBuffer: true });
    expect(check(1).some(({ kind }) => kind === 'court_double_booked')).toBe(court);
    expect(check(2).some(({ kind }) => kind === 'team_double_booked')).toBe(team);
  });

  it('has the same fixture as pgTAP', () => {
    expect(read(F3C_OCCUPANCY_FRAGMENT)).toBe(renderF3cOccupancyFixture(table));
  });
});
