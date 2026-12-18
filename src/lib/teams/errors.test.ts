import { describe, expect, it } from 'vitest';

import {
  CHECK_VIOLATION,
  DEADLOCK_DETECTED,
  describeTeamWriteError,
  GENERIC_TEAM_WRITE_ERROR,
  SERIALIZATION_FAILURE,
  TEAM_WRITE_RETRY_ERROR,
  UNIQUE_VIOLATION,
} from './errors';

describe('describeTeamWriteError', () => {
  it('names the duplicate team when the name constraint fires', () => {
    const message = describeTeamWriteError(
      {
        code: UNIQUE_VIOLATION,
        message: 'duplicate key value violates unique constraint "teams_tournament_id_name_key"',
      },
      '台北磐石',
    );

    expect(message).toContain('台北磐石');
    expect(message).toContain('已存在');
  });

  it('still explains a duplicate name when no name was supplied', () => {
    const message = describeTeamWriteError({
      code: UNIQUE_VIOLATION,
      message: 'duplicate key value violates unique constraint "teams_tournament_id_name_key"',
    });

    expect(message).toContain('隊名');
    expect(message).not.toBe(GENERIC_TEAM_WRITE_ERROR);
  });

  it('reads the constraint out of `details` when PostgREST puts it there', () => {
    const message = describeTeamWriteError({
      code: UNIQUE_VIOLATION,
      message: 'duplicate key value violates unique constraint',
      details: 'Key (tournament_id, seed)=(...) already exists — teams_seed_idx',
    });

    expect(message).toContain('種子序');
  });

  it('distinguishes a duplicate seed from a duplicate name', () => {
    const seed = describeTeamWriteError({
      code: UNIQUE_VIOLATION,
      message: 'duplicate key value violates unique constraint "teams_seed_idx"',
    });

    expect(seed).toContain('種子序');
    expect(seed).not.toContain('隊名');
  });

  it('explains a duplicate team_no as a concurrent edit, which is what it is', () => {
    const message = describeTeamWriteError({
      code: UNIQUE_VIOLATION,
      message: 'duplicate key value violates unique constraint "teams_tournament_id_team_no_key"',
    });

    expect(message).toContain('重新整理');
  });

  it('falls back to the generic sentence for an unrecognised constraint', () => {
    // A renamed constraint must produce something vague rather than something
    // confidently wrong.
    expect(
      describeTeamWriteError({
        code: UNIQUE_VIOLATION,
        message: 'duplicate key value violates unique constraint "teams_something_else"',
      }),
    ).toBe(GENERIC_TEAM_WRITE_ERROR);
  });

  it('explains a check violation without quoting Postgres at the director', () => {
    const message = describeTeamWriteError({
      code: CHECK_VIOLATION,
      message: 'new row for relation "teams" violates check constraint "teams_name_check"',
    });

    expect(message).not.toBe(GENERIC_TEAM_WRITE_ERROR);
    expect(message).not.toContain('check constraint');
  });

  it.each([null, undefined, {}, { code: '08006', message: 'connection failure' }])(
    'falls back to the generic sentence for %j',
    (error) => {
      expect(describeTeamWriteError(error)).toBe(GENERIC_TEAM_WRITE_ERROR);
    },
  );

  it('never leaks a raw Postgres message', () => {
    const message = describeTeamWriteError({
      code: UNIQUE_VIOLATION,
      message: 'duplicate key value violates unique constraint "teams_seed_idx"',
      details: 'Key (tournament_id, seed)=(0000, 3) already exists.',
    });

    expect(message).not.toContain('duplicate key');
    expect(message).not.toContain('0000');
  });
});

describe('describeTeamWriteError — concurrent writes', () => {
  it('asks for a retry when the revision trigger refuses to wait (40001)', () => {
    expect(describeTeamWriteError({
      code: SERIALIZATION_FAILURE,
      message: 'tournament schedule is being changed concurrently',
    }, '台北磐石')).toBe(TEAM_WRITE_RETRY_ERROR);
    expect(TEAM_WRITE_RETRY_ERROR).toContain('請重試');
  });

  it('asks for a retry on a deadlock as well', () => {
    expect(describeTeamWriteError({ code: DEADLOCK_DETECTED, message: 'deadlock detected' }))
      .toBe(TEAM_WRITE_RETRY_ERROR);
  });
});
