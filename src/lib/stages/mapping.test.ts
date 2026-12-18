import { describe, expect, it } from 'vitest';

import type { GeneratedMatch, MatchKey, ScheduledMatch } from '@/lib/engine';

import { clockFromTimestamp, eventTimestamp, toMatchRows, toStageEntryRows } from './mapping';
import { PLACEHOLDER_TEAM_PREFIX } from './types';

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';

const CONTEXT = {
  tournamentId: 'tournament-1',
  divisionId: 'division-1',
  stageId: 'stage-1',
  days: [{ date: '2026-08-15' }],
  dayOffsets: [0],
};

function placements(entries: ScheduledMatch[]): Map<MatchKey, ScheduledMatch> {
  return new Map(entries.map((entry) => [entry.key, entry]));
}

describe('eventTimestamp', () => {
  it('combines the event date with minutes from midnight', () => {
    expect(eventTimestamp('2026-08-15', 9 * 60 + 30)).toBe('2026-08-15T09:30:00+08:00');
  });

  it('rolls past midnight into the next day rather than wrapping', () => {
    expect(eventTimestamp('2026-08-15', 25 * 60 + 10)).toBe('2026-08-16T01:10:00+08:00');
  });

  it('crosses a month boundary', () => {
    expect(eventTimestamp('2026-08-31', 24 * 60)).toBe('2026-09-01T00:00:00+08:00');
  });

  it('reads back as the same wall clock the director typed', () => {
    expect(clockFromTimestamp(eventTimestamp('2026-08-15', 9 * 60 + 30))).toBe('09:30');
  });
});

describe('toMatchRows', () => {
  it('maps a scheduled match onto its row', () => {
    const matches: GeneratedMatch[] = [
      {
        key: 'rr:g1:r1:m1',
        round: 1,
        group: 1,
        a: { kind: 'team', teamId: TEAM_A },
        b: { kind: 'team', teamId: TEAM_B },
      },
    ];

    const [row] = toMatchRows(matches, {
      ...CONTEXT,
      placements: placements([
        { key: 'rr:g1:r1:m1', divisionId: 'd1', court: 2, startMinute: 540, dayIndex: 0, durationMinutes: 40, exactTime: true },
      ]),
    });

    expect(row).toEqual({
      tournament_id: 'tournament-1',
      division_id: 'division-1',
      stage_id: 'stage-1',
      match_key: 'rr:g1:r1:m1',
      round_no: 1,
      group_no: 1,
      team_a_id: TEAM_A,
      team_b_id: TEAM_B,
      court_no: 2,
      scheduled_at: '2026-08-15T09:00:00+08:00',
      exact_time: true,
      conditional: false,
    });
  });

  it('never writes the score columns, so an upsert cannot clear a result', () => {
    const [row] = toMatchRows(
      [
        {
          key: 'se:r1:m1',
          round: 1,
          a: { kind: 'team', teamId: TEAM_A },
          b: { kind: 'team', teamId: TEAM_B },
        },
      ],
      {
        ...CONTEXT,
        placements: placements([
          { key: 'se:r1:m1', divisionId: 'd1', court: 1, startMinute: 540, dayIndex: 0, durationMinutes: 45, exactTime: false },
        ]),
      },
    );

    expect(Object.keys(row)).not.toContain('score_a');
    expect(Object.keys(row)).not.toContain('score_b');
    expect(Object.keys(row)).not.toContain('end_scores');
    expect(Object.keys(row)).not.toContain('status');
  });

  it('gives a walkover no court and no time', () => {
    const [row] = toMatchRows(
      [
        {
          key: 'swiss:r1:m4',
          round: 1,
          a: { kind: 'team', teamId: TEAM_A },
          b: { kind: 'bye' },
        },
      ],
      { ...CONTEXT, placements: placements([]) },
    );

    expect(row.court_no).toBeNull();
    expect(row.scheduled_at).toBeNull();
    expect(row.exact_time).toBe(false);
    expect(row.team_a_id).toBe(TEAM_A);
    expect(row.team_b_id).toBeNull();
  });

  it('leaves an unresolved bracket feed as a null slot', () => {
    const [row] = toMatchRows(
      [
        {
          key: 'de:wb:r2:m1',
          round: 2,
          side: 'winners',
          a: { kind: 'winner_of', matchKey: 'de:wb:r1:m1' },
          b: { kind: 'loser_of', matchKey: 'de:wb:r1:m2' },
        },
      ],
      {
        ...CONTEXT,
        placements: placements([
          { key: 'de:wb:r2:m1', divisionId: 'd1', court: 1, startMinute: 600, dayIndex: 0, durationMinutes: 45, exactTime: false },
        ]),
      },
    );

    expect(row.team_a_id).toBeNull();
    expect(row.team_b_id).toBeNull();
    expect(row.scheduled_at).toBe('2026-08-15T10:00:00+08:00');
  });

  it('preserves a scheduled placement key and its unresolved loser feeds', () => {
    const [row] = toMatchRows(
      [
        {
          key: 'pl:p3-4',
          round: 3,
          side: 'placement',
          a: { kind: 'loser_of', matchKey: 'se:r2:m1' },
          b: { kind: 'loser_of', matchKey: 'se:r2:m2' },
        },
      ],
      {
        ...CONTEXT,
        placements: placements([
          {
            key: 'pl:p3-4',
            divisionId: 'd1',
            court: 3,
            startMinute: 780,
            dayIndex: 0,
            durationMinutes: 45,
            exactTime: false,
          },
        ]),
      },
    );

    expect(row).toMatchObject({
      match_key: 'pl:p3-4',
      round_no: 3,
      team_a_id: null,
      team_b_id: null,
      court_no: 3,
      scheduled_at: '2026-08-15T13:00:00+08:00',
    });
  });

  it('writes a placeholder entrant as null, not as a foreign key', () => {
    const [row] = toMatchRows(
      [
        {
          key: 'de:wb:r1:m1',
          round: 1,
          side: 'winners',
          a: { kind: 'team', teamId: `${PLACEHOLDER_TEAM_PREFIX}1` },
          b: { kind: 'team', teamId: `${PLACEHOLDER_TEAM_PREFIX}6` },
        },
      ],
      {
        ...CONTEXT,
        placements: placements([
          { key: 'de:wb:r1:m1', divisionId: 'd1', court: 1, startMinute: 700, dayIndex: 0, durationMinutes: 45, exactTime: false },
        ]),
      },
    );

    expect(row.team_a_id).toBeNull();
    expect(row.team_b_id).toBeNull();
    expect(row.court_no).toBe(1);
  });

  it('carries the conditional flag of a reset grand final', () => {
    const [row] = toMatchRows(
      [
        {
          key: 'de:gf:2',
          round: 6,
          side: 'grand_final',
          conditional: true,
          a: { kind: 'winner_of', matchKey: 'de:gf:1' },
          b: { kind: 'loser_of', matchKey: 'de:gf:1' },
        },
      ],
      {
        ...CONTEXT,
        placements: placements([
          { key: 'de:gf:2', divisionId: 'd1', court: 1, startMinute: 900, dayIndex: 0, durationMinutes: 45, exactTime: false },
        ]),
      },
    );

    expect(row.conditional).toBe(true);
  });
});

describe('toStageEntryRows', () => {
  it('records group assignment and draw position', () => {
    const rows = toStageEntryRows(
      [{ id: TEAM_A }, { id: TEAM_B }],
      { [TEAM_A]: 1, [TEAM_B]: 2 },
      { tournamentId: 'tournament-1', divisionId: 'division-1', stageId: 'stage-1' },
    );

    expect(rows).toEqual([
      {
        tournament_id: 'tournament-1',
        division_id: 'division-1',
        stage_id: 'stage-1',
        team_id: TEAM_A,
        group_no: 1,
        seed_in_stage: 1,
      },
      {
        tournament_id: 'tournament-1',
        division_id: 'division-1',
        stage_id: 'stage-1',
        team_id: TEAM_B,
        group_no: 2,
        seed_in_stage: 2,
      },
    ]);
  });

  it('writes nothing for a stage drawn against placeholders', () => {
    const rows = toStageEntryRows(
      [{ id: `${PLACEHOLDER_TEAM_PREFIX}1` }, { id: `${PLACEHOLDER_TEAM_PREFIX}2` }],
      {},
      { tournamentId: 'tournament-1', divisionId: 'division-1', stageId: 'stage-2' },
    );

    expect(rows).toEqual([]);
  });
});
