import { describe, expect, it } from 'vitest';

import { buildAdvancementPayload } from './advancement-payload';

describe('buildAdvancementPayload', () => {
  it('merges direct advancement and downstream bye updates into the RPC allowlist', () => {
    const payload = buildAdvancementPayload(
      [{
        tournament_id: 'tournament', division_id: 'division', stage_id: 'stage',
        team_id: 'team-a', group_no: null, seed_in_stage: 1,
      }],
      [{ matchId: 'first', matchKey: 'se:r1:m1', teamAId: 'team-a', teamBId: null }],
      [
        { matchId: 'first', matchKey: 'se:r1:m1', teamAId: 'team-a', teamBId: 'team-b' },
        { matchId: 'second', matchKey: 'se:r2:m1', teamAId: 'team-a', teamBId: null },
      ],
    );

    expect(payload).toEqual({
      entries: [{ team_id: 'team-a', group_no: null, seed_in_stage: 1 }],
      fills: [
        { match_id: 'first', team_a_id: 'team-a', team_b_id: 'team-b' },
        { match_id: 'second', team_a_id: 'team-a', team_b_id: null },
      ],
    });
  });

  it('preserves GDE group numbers and stage-wide seeds in advancement entries', () => {
    const payload = buildAdvancementPayload(
      [
        {
          tournament_id: 'tournament', division_id: 'division', stage_id: 'stage',
          team_id: 'team-a', group_no: 1, seed_in_stage: 1,
        },
        {
          tournament_id: 'tournament', division_id: 'division', stage_id: 'stage',
          team_id: 'team-b', group_no: 2, seed_in_stage: 2,
        },
      ],
      [],
      [],
    );

    expect(payload.entries).toEqual([
      { team_id: 'team-a', group_no: 1, seed_in_stage: 1 },
      { team_id: 'team-b', group_no: 2, seed_in_stage: 2 },
    ]);
  });
});
