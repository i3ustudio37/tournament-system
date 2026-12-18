import { describe, expect, it } from 'vitest';

import type { StageConfig, StageFormat, Team } from '@/lib/engine';
import type { TablesInsert } from '@/lib/supabase/database.types';

import { FIXTURE_DIVISION_ID, fixtureSchedule } from '@/lib/divisions/fixtures';

import { generateTournamentSchedule, type GenerationSuccess } from './generate';
import {
  planStageWrite,
  preflightScheduleRegeneration,
  type ExistingMatch,
} from './plan';
import type { StageRecord } from './types';

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';
const TEAM_C = '33333333-3333-4333-8333-333333333333';

describe('preflightScheduleRegeneration', () => {
  it('allows pending and done matches when none are playing', () => {
    expect(
      preflightScheduleRegeneration([{ status: 'pending' }, { status: 'done' }]),
    ).toEqual({ ok: true });
  });

  it('blocks one playing match with its exact count', () => {
    expect(
      preflightScheduleRegeneration([{ status: 'pending' }, { status: 'playing' }]),
    ).toEqual({ ok: false, playingCount: 1 });
  });

  it('counts playing matches across the entire input', () => {
    expect(
      preflightScheduleRegeneration([
        { status: 'playing' },
        { status: 'done' },
        { status: 'playing' },
        { status: 'pending' },
      ]),
    ).toEqual({ ok: false, playingCount: 2 });
  });
});

function generated(
  matchKey: string,
  teams: [string | null, string | null] = [TEAM_A, TEAM_B],
): TablesInsert<'matches'> {
  return {
    tournament_id: 'tournament-1',
    division_id: FIXTURE_DIVISION_ID,
    stage_id: 'stage-1',
    match_key: matchKey,
    round_no: 1,
    group_no: null,
    team_a_id: teams[0],
    team_b_id: teams[1],
    court_no: 1,
    scheduled_at: '2026-08-15T09:00:00+08:00',
    exact_time: false,
    conditional: false,
  };
}

function existing(
  matchKey: string,
  overrides: Partial<ExistingMatch> = {},
): ExistingMatch {
  return {
    matchKey,
    teamAId: TEAM_A,
    teamBId: TEAM_B,
    scoreA: null,
    scoreB: null,
    ...overrides,
  };
}

describe('planStageWrite', () => {
  it('upserts every generated match', () => {
    const plan = planStageWrite([generated('rr:g1:r1:m1')], []);

    expect(plan.upserts).toHaveLength(1);
    expect(plan.deleteKeys).toEqual([]);
    expect(plan.blocked).toEqual([]);
  });

  it('re-runs over an unchanged stage without deleting anything', () => {
    const rows = [generated('rr:g1:r1:m1'), generated('rr:g1:r1:m2')];
    const plan = planStageWrite(rows, [existing('rr:g1:r1:m1'), existing('rr:g1:r1:m2')]);

    expect(plan.deleteKeys).toEqual([]);
    expect(plan.blocked).toEqual([]);
  });

  it('keeps entered scores across a regeneration that only moves the clock', () => {
    // The same keys come back, so the upsert rewrites court and time over the
    // same rows and the payload never mentions the score columns.
    const plan = planStageWrite(
      [generated('rr:g1:r1:m1')],
      [existing('rr:g1:r1:m1', { scoreA: 13, scoreB: 7 })],
    );

    expect(plan.blocked).toEqual([]);
    expect(plan.deleteKeys).toEqual([]);
    expect(plan.upserts[0]).not.toHaveProperty('score_a');
  });

  it('deletes a key this generation no longer produces', () => {
    const plan = planStageWrite([generated('rr:g1:r1:m1')], [
      existing('rr:g1:r1:m1'),
      existing('rr:g1:r1:m9'),
    ]);

    expect(plan.deleteKeys).toEqual(['rr:g1:r1:m9']);
    expect(plan.blocked).toEqual([]);
  });

  it('refuses when a match that would disappear has a score', () => {
    const plan = planStageWrite([generated('rr:g1:r1:m1')], [
      existing('rr:g1:r1:m1'),
      existing('rr:g1:r1:m9', { scoreA: 13, scoreB: 4 }),
    ]);

    expect(plan.deleteKeys).toEqual([]);
    expect(plan.blocked).toEqual([{ matchKey: 'rr:g1:r1:m9', reason: 'removed' }]);
  });

  it('treats a half-entered score as a played match', () => {
    const plan = planStageWrite(
      [],
      [existing('rr:g1:r1:m1', { scoreA: 13, scoreB: null })],
    );

    expect(plan.blocked).toEqual([{ matchKey: 'rr:g1:r1:m1', reason: 'removed' }]);
  });

  it('refuses when a scored match keeps its key but changes opponents', () => {
    const plan = planStageWrite(
      [generated('rr:g1:r1:m1', [TEAM_A, TEAM_C])],
      [existing('rr:g1:r1:m1', { scoreA: 13, scoreB: 9 })],
    );

    expect(plan.blocked).toEqual([{ matchKey: 'rr:g1:r1:m1', reason: 'teams_changed' }]);
  });

  it('refuses when a scored match keeps both teams but swaps their sides', () => {
    // `score_a` belongs to `team_a_id`; a swap makes the result read backwards.
    const plan = planStageWrite(
      [generated('rr:g1:r1:m1', [TEAM_B, TEAM_A])],
      [existing('rr:g1:r1:m1', { scoreA: 13, scoreB: 9 })],
    );

    expect(plan.blocked).toEqual([{ matchKey: 'rr:g1:r1:m1', reason: 'teams_changed' }]);
  });

  it('lets an unscored match change opponents freely', () => {
    const plan = planStageWrite(
      [generated('rr:g1:r1:m1', [TEAM_A, TEAM_C])],
      [existing('rr:g1:r1:m1')],
    );

    expect(plan.blocked).toEqual([]);
  });

  it('does not treat a still-unresolved bracket slot as a change', () => {
    const plan = planStageWrite(
      [generated('de:wb:r2:m1', [null, null])],
      [existing('de:wb:r2:m1', { teamAId: null, teamBId: null, scoreA: 13, scoreB: 2 })],
    );

    expect(plan.blocked).toEqual([]);
  });
});

describe('planStageWrite and advancement', () => {
  it('keeps the qualifiers advancement wrote into a placeholder-drawn slot', () => {
    // The generator has no qualifiers to name, so both columns come back null.
    // Upserting those would blank the field of a stage that is already drawn.
    const plan = planStageWrite(
      [generated('de:wb:r1:m1', [null, null])],
      [existing('de:wb:r1:m1', { teamAId: TEAM_A, teamBId: TEAM_C })],
    );

    expect(plan.blocked).toEqual([]);
    expect(plan.upserts[0].team_a_id).toBe(TEAM_A);
    expect(plan.upserts[0].team_b_id).toBe(TEAM_C);
  });

  it('preserves one side when only the other has been decided', () => {
    const plan = planStageWrite(
      [generated('de:wb:r1:m1', [null, null])],
      [existing('de:wb:r1:m1', { teamAId: TEAM_A, teamBId: null })],
    );

    expect(plan.upserts[0].team_a_id).toBe(TEAM_A);
    expect(plan.upserts[0].team_b_id).toBeNull();
  });

  it('lets a first-stage draw rewrite the teams it names itself', () => {
    // The roster is where these come from, so the draw wins over what is stored.
    const plan = planStageWrite(
      [generated('rr:g1:r1:m1', [TEAM_A, TEAM_C])],
      [existing('rr:g1:r1:m1', { teamAId: TEAM_A, teamBId: TEAM_B })],
    );

    expect(plan.blocked).toEqual([]);
    expect(plan.upserts[0].team_a_id).toBe(TEAM_A);
    expect(plan.upserts[0].team_b_id).toBe(TEAM_C);
  });

  it('does not read a preserved slot as a changed pairing', () => {
    // The stage was filled and then played. Regeneration emits null for both
    // sides again; that is the generator having nothing to say, not a change.
    const plan = planStageWrite(
      [generated('de:wb:r1:m1', [null, null])],
      [existing('de:wb:r1:m1', { teamAId: TEAM_A, teamBId: TEAM_C, scoreA: 13, scoreB: 8 })],
    );

    expect(plan.blocked).toEqual([]);
    expect(plan.upserts[0].team_a_id).toBe(TEAM_A);
  });
});

// ---------------------------------------------------------------------------
// Against the real generator
// ---------------------------------------------------------------------------

function roster(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `0000000${index}-0000-4000-8000-000000000000`.slice(0, 36),
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function stage(
  id: string,
  stageOrder: number,
  name: string,
  format: StageFormat,
  config: Omit<StageConfig, 'format'>,
): StageRecord {
  return {
    id,
    stageOrder,
    name,
    format,
    config: { format, ...config },
    divisionId: 'div-1',
    status: 'draft',
  };
}

const QUALIFYING = stage('stage-1', 1, '預賽', 'round_robin', {
  pointsToWin: 11,
  groupCount: 2,
  advanceCount: 4,
  time: { mode: 'timed', minutes: 40, bufferMinutes: 10 },
});

const FINAL = stage('stage-2', 2, '決賽', 'single_elim', {
  pointsToWin: 13,
  advanceCount: null,
  time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
});

function generate(dayStartMinute: number): GenerationSuccess {
  const schedule = fixtureSchedule({ courtCount: 2, dayStartMinute });
  const result = generateTournamentSchedule({
    tournamentId: 'tournament-1',
    resources: schedule,
    divisions: [
      { division: schedule.divisions[0], stages: [QUALIFYING, FINAL], roster: roster(8) },
    ],
  });

  if (!result.ok) throw new Error(result.error);

  return result;
}

function stored(rows: readonly TablesInsert<'matches'>[]): ExistingMatch[] {
  return rows.map((row) => ({
    matchKey: row.match_key,
    teamAId: row.team_a_id ?? null,
    teamBId: row.team_b_id ?? null,
    scoreA: null,
    scoreB: null,
  }));
}

describe('regenerating a tournament whose later stage is already filled', () => {
  const morning = generate(9 * 60);
  const [qualifying, final] = morning.stages;

  // What 排定出賽隊伍 did: the four qualifiers written into a stage the
  // generator drew against placeholders.
  const qualifiers = roster(8).slice(0, 4).map((team) => team.id);
  const filledFinal: ExistingMatch[] = stored(final.rows).map((row, index) =>
    row.matchKey.endsWith(':r1:m1')
      ? { ...row, teamAId: qualifiers[0], teamBId: qualifiers[3] }
      : row.matchKey.endsWith(':r1:m2')
        ? { ...row, teamAId: qualifiers[1], teamBId: qualifiers[2] }
        : stored(final.rows)[index],
  );

  it('drew the final against placeholders in the first place', () => {
    for (const row of final.rows) {
      expect(row.team_a_id).toBeNull();
      expect(row.team_b_id).toBeNull();
    }
  });

  it('keeps every qualifier when the day is re-timed', () => {
    const later = generate(10 * 60);
    const plan = planStageWrite(later.stages[1].rows, filledFinal);

    expect(plan.blocked).toEqual([]);
    expect(plan.deleteKeys).toEqual([]);

    const byKey = new Map(plan.upserts.map((row) => [row.match_key, row]));

    for (const row of filledFinal) {
      expect(byKey.get(row.matchKey)?.team_a_id ?? null).toBe(row.teamAId);
      expect(byKey.get(row.matchKey)?.team_b_id ?? null).toBe(row.teamBId);
    }

    // …and the re-timing did happen: that is what the director pressed for.
    const before = new Map(final.rows.map((row) => [row.match_key, row.scheduled_at]));

    expect(
      plan.upserts.some((row) => row.scheduled_at !== before.get(row.match_key)),
    ).toBe(true);
  });

  it('still rewrites the first stage from the roster', () => {
    const later = generate(10 * 60);
    const plan = planStageWrite(later.stages[0].rows, stored(qualifying.rows));

    expect(plan.blocked).toEqual([]);

    for (const row of plan.upserts) {
      expect(row.team_a_id).not.toBeNull();
      expect(row.team_b_id).not.toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// A slot the new draw no longer contests
// ---------------------------------------------------------------------------

function generateForAdvanceCount(advanceCount: number): GenerationSuccess {
  const qualifying = stage('stage-1', 1, '預賽', 'round_robin', {
    pointsToWin: 13,
    groupCount: 1,
    advanceCount,
    time: { mode: 'timed', minutes: 40, bufferMinutes: 10 },
  });
  const schedule = fixtureSchedule({ courtCount: 2 });
  const result = generateTournamentSchedule({
    tournamentId: 'tournament-1',
    resources: schedule,
    divisions: [
      { division: schedule.divisions[0], stages: [qualifying, FINAL], roster: roster(8) },
    ],
  });

  if (!result.ok) throw new Error(result.error);

  return result;
}

describe('regenerating after the qualifying places changed', () => {
  const qualifiers = roster(8).slice(0, 4).map((team) => team.id);

  /** `se:r1:m1` as it stands after 排定出賽隊伍 and a 13:7 result. */
  const playedFirstRound = (rows: readonly TablesInsert<'matches'>[]): ExistingMatch[] =>
    stored(rows).map((row) =>
      row.matchKey.endsWith(':r1:m1')
        ? { ...row, teamAId: qualifiers[0], teamBId: qualifiers[3], scoreA: 13, scoreB: 7 }
        : row,
    );

  it('refuses when the new draw makes the played fixture a walkover', () => {
    const four = generateForAdvanceCount(4);
    const six = generateForAdvanceCount(6);
    const key = six.stages[1].rows.find((row) => row.match_key.endsWith(':r1:m1'))?.match_key;

    // A six-entrant bracket puts a bye on that slot, and a bye is drawn with
    // neither a court nor a time. That is the premise of this reproduction.
    const walkover = six.stages[1].rows.find((row) => row.match_key === key);

    expect(walkover?.court_no ?? null).toBeNull();
    expect(walkover?.scheduled_at ?? null).toBeNull();

    const plan = planStageWrite(six.stages[1].rows, playedFirstRound(four.stages[1].rows));

    expect(plan.blocked).toContainEqual({ matchKey: key, reason: 'teams_changed' });
  });

  it('does not refuse when the field is unchanged and only the clock moved', () => {
    const four = generateForAdvanceCount(4);
    const existingRows = playedFirstRound(four.stages[1].rows);
    const plan = planStageWrite(generate(10 * 60).stages[1].rows, existingRows);

    expect(plan.blocked).toEqual([]);

    const byKey = new Map(plan.upserts.map((row) => [row.match_key, row]));
    const played = existingRows.find((row) => row.matchKey.endsWith(':r1:m1'));

    expect(byKey.get(played!.matchKey)?.team_a_id).toBe(qualifiers[0]);
    expect(byKey.get(played!.matchKey)?.team_b_id).toBe(qualifiers[3]);
  });

  it('keeps a walkover’s single qualifier across a regeneration', () => {
    // The other direction: a bye row whose winner advancement wrote in must not
    // be emptied just because the generator has no qualifier to re-emit.
    const six = generateForAdvanceCount(6);
    const walkover = six.stages[1].rows.find(
      (row) => (row.court_no ?? null) === null && (row.scheduled_at ?? null) === null,
    );

    expect(walkover).toBeDefined();

    const plan = planStageWrite(six.stages[1].rows, [
      {
        matchKey: walkover!.match_key,
        teamAId: qualifiers[0],
        teamBId: null,
        scoreA: null,
        scoreB: null,
      },
    ]);

    expect(plan.blocked).toEqual([]);

    const upserted = plan.upserts.find((row) => row.match_key === walkover!.match_key);

    expect(upserted?.team_a_id).toBe(qualifiers[0]);
    expect(upserted?.team_b_id ?? null).toBeNull();
  });
});
