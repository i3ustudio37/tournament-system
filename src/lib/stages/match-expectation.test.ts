import { describe, expect, it } from 'vitest';

import { emptyStartState, matchExpectationFields } from '@/app/(app)/t/[id]/scoring/expectation';

const MATCH = {
  tournamentId: 'tournament', matchId: 'match', expectedRevision: 7,
  stageId: 'stage', matchKey: 'se:r1:m1', teamAId: 'a', teamBId: 'b',
  scoreA: 0, scoreB: 0, status: 'playing' as const,
  actualStartedAt: '2026-10-03T03:23:51+00:00', endScores: null,
};

describe('matchExpectationFields', () => {
  it('sends every CAS field once, with the stored timestamp verbatim', () => {
    expect(matchExpectationFields(MATCH)).toEqual([
      ['tournamentId', 'tournament'], ['matchId', 'match'], ['expectedRevision', '7'],
      ['expectedStageId', 'stage'], ['expectedMatchKey', 'se:r1:m1'],
      ['expectedTeamAId', 'a'], ['expectedTeamBId', 'b'],
      ['expectedScoreA', '0'], ['expectedScoreB', '0'], ['expectedStatus', 'playing'],
      ['expectedStartedAt', '2026-10-03T03:23:51+00:00'], ['expectedEndScores', 'null'],
    ]);
  });

  it('writes empty strings for unknown teams, missing scores and no start time', () => {
    const fields = Object.fromEntries(matchExpectationFields({
      ...MATCH, teamBId: null, scoreA: null, scoreB: null, status: 'pending', actualStartedAt: null,
    }));
    expect(fields).toMatchObject({
      expectedTeamBId: '', expectedScoreA: '', expectedScoreB: '', expectedStartedAt: '',
    });
  });
});

describe('emptyStartState', () => {
  it('carries only the error', () => {
    expect(emptyStartState()).toEqual({ error: null, savedAt: null, matchId: null, actualStartedAt: null, revision: null });
    expect(emptyStartState('x').error).toBe('x');
  });
});

describe('requiresRefresh', () => {
  it('matches exactly the messages that ask the operator to reload', async () => {
    const messages = await import('@/app/(app)/t/[id]/scoring/messages');
    const texts = (Object.values(messages) as unknown[]).filter((value): value is string => typeof value === 'string');
    for (const text of texts) {
      // Same verdict as the previous substring check, now pinned per message.
      expect(messages.requiresRefresh(text)).toBe(text.includes('重新整理'));
    }
    expect(messages.requiresRefresh(null)).toBe(false);
    expect(messages.requiresRefresh('儲存失敗，請稍後再試一次。')).toBe(false);
  });

  it('never locks the card because a user-named stage contains the word 重新整理', async () => {
    const { requiresRefresh } = await import('@/app/(app)/t/[id]/scoring/messages');
    const { propagationBlockMessage } = await import('@/lib/stages/propagate');
    // The old substring check locked this card by accident; a dependency block
    // is not stale data, and resubmitting only repeats the same explanation.
    const message = propagationBlockMessage([{ stageName: '重新整理後決賽', matchKey: 'se:r1:m1' }]);
    expect(message).toContain('重新整理');
    expect(requiresRefresh(message)).toBe(false);
  });
});

describe('scoreMatchLabel', () => {
  it('uses one formula for the table, the dialog and the start notice', async () => {
    const { scoreMatchLabel } = await import('@/app/(app)/t/[id]/scoring/model');
    expect(scoreMatchLabel({ matchNo: 3, matchNoLabel: null })).toBe('場次 3');
    expect(scoreMatchLabel({ matchNo: 3, matchNoLabel: '場次 3' })).toBe('場次 3');
    expect(scoreMatchLabel({ matchNo: null, matchNoLabel: '場次 9' })).toBe('場次 未編號');
  });
});
