import { describe, expect, it } from 'vitest';

import { stageEntryRowsHaveExactScope, type StageEntryScope } from './entry-scope';

const TARGET: StageEntryScope = {
  tournamentId: 'tournament-1',
  divisionId: 'division-1',
  stageId: 'stage-1',
};

const ROW = {
  tournament_id: TARGET.tournamentId,
  division_id: TARGET.divisionId,
  stage_id: TARGET.stageId,
  team_id: 'team-1',
};

describe('stageEntryRowsHaveExactScope', () => {
  it('accepts a non-empty replacement whose every row matches the target tuple', () => {
    expect(
      stageEntryRowsHaveExactScope(TARGET, [ROW, { ...ROW, team_id: 'team-2' }]),
    ).toBe(true);
  });

  it('rejects an empty replacement', () => {
    expect(stageEntryRowsHaveExactScope(TARGET, [])).toBe(false);
  });

  it.each([
    ['tournament', { ...ROW, tournament_id: 'tournament-2' }],
    ['division', { ...ROW, division_id: 'division-2' }],
    ['stage', { ...ROW, stage_id: 'stage-2' }],
  ])('rejects a %s mismatch in any row', (_field, mismatched) => {
    expect(stageEntryRowsHaveExactScope(TARGET, [ROW, mismatched])).toBe(false);
  });
});
