import { describe, expect, it, vi } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { adjustRequest, moveCalledForm, applyCallsForm, parseApplyCalls, parseApplyCallsResult, callTargetForm, emptyAdjustState, forfeitForm, scoreForm, startForm, wasSaved } from './forms';
import type { AdjustState } from '@/app/(app)/t/[id]/schedule/actions';
const match = boardFixture(6).matches.find((match) => match.boardStatus === 'wt')!;
describe('board forms', () => {
  it('preserves every exact-target field required by the existing start action', () => {
    expect(Object.fromEntries(startForm('event', 19, match))).toEqual({
      tournamentId: 'event', matchId: match.id, expectedRevision: '19', expectedStageId: match.stageId,
      expectedMatchKey: match.matchKey, expectedTeamAId: match.teamAId, expectedTeamBId: match.teamBId,
      expectedScoreA: '', expectedScoreB: '', expectedStatus: 'pending', expectedStartedAt: '', expectedEndScores: 'null', intent: 'start',
    });
  });
  it('finishes both new and corrected scores, preserving their original CAS representation', () => {
    const form = scoreForm('event', 2, { ...match, status: 'done', scoreA: 13, scoreB: 6, actualStartedAt: '2026-11-12T10:00:00+08:00', endScores: [{ a: 13, b: 6 }] }, 8, 13);
    expect(Object.fromEntries(form)).toMatchObject({ finish: '1', scoreA: '8', scoreB: '13', expectedScoreA: '13', expectedScoreB: '6', expectedStartedAt: '2026-11-12T10:00:00+08:00', expectedEndScores: '[[13,6]]', expectedStatus: 'done' });
    expect(forfeitForm('event', 2, match, 'b').get('forfeitSide')).toBe('b');
  });
  it('apply payload uses closed snake-case calls/moves and no client revision', () => {
    const payload = { calls: [{ match_id: match.id, court_no: 4 }], moves: [] };
    const form = applyCallsForm('event', payload);
    expect(form.has('expectedRevision')).toBe(false);
    expect(parseApplyCalls(form)).toEqual(payload);
    expect(Object.fromEntries(callTargetForm('event', match.id))).toEqual({ tournamentId: 'event', matchId: match.id });
  });
  it('called panel moves exactly one match with no calls or client revision', () => {
    const form = moveCalledForm('event', match.id, 9);
    expect(parseApplyCalls(form)).toEqual({ calls: [], moves: [{ match_id: match.id, court_no: 9 }] });
    expect(form.has('expectedRevision')).toBe(false);
  });
  it('apply rejects empty, malformed, oversized and duplicate combined payloads', () => {
    const row = { match_id: match.id, court_no: 4 };
    for (const [calls, moves] of [[[], []], [null, []], [[null], []], [[{ ...row, extra: 1 }], []], [[{ ...row, court_no: 0 }], []], [[{ ...row, court_no: 1.5 }], []], [[{ ...row, court_no: 2147483648 }], []], [[{ ...row, match_id: 'bad' }], []], [[row], [row]], [[row], [{ ...row, court_no: 6 }]], [[row], [{ ...row, match_id: '10000000-0000-4000-8000-000000000000' }]], [Array(65).fill(row), []]]) {
      const form = new FormData(); form.set('calls', JSON.stringify(calls)); form.set('moves', JSON.stringify(moves));
      expect(parseApplyCalls(form)).toBeNull();
    }
    const form = new FormData(); form.set('calls', 'bad'); form.set('moves', '[]'); expect(parseApplyCalls(form)).toBeNull();
    form.delete('calls'); expect(parseApplyCalls(form)).toBeNull();
  });
  it('apply result parses success, preserves conflict kind and stale refresh message', () => {
    expect(parseApplyCallsResult({ ok: true, revision: 12 })).toEqual({ status: 'saved', revision: 12 });
    const conflicts = [{ kind: 'move' as const, matchId: match.id, courtNo: 4, reasons: ['court_busy' as const] }];
    expect(parseApplyCallsResult({ ok: false, code: 'conflicts', conflicts })).toEqual({ status: 'conflicts', conflicts });
    expect(parseApplyCallsResult({ ok: false, code: 'stale_revision' })).toEqual({ status: 'stale', message: '資料已更新' });
    expect(parseApplyCallsResult({ ok: false, code: 'unknown' }).status).toBe('error');
  });
  it('keeps original Taipei time and placement expectations when moving a playing match', () => {
    const request = adjustRequest('event', match, 9);
    expect(request.previous).toEqual(emptyAdjustState);
    expect(Object.fromEntries(request.form)).toEqual({ tournamentId: 'event', matchId: match.id, courtNo: '9', startTime: '10:00', expectedCourtNo: '3', expectedScheduledAt: match.scheduledAt });
    expect(request.form.has('confirm')).toBe(false);
  });
  it('does not treat adjust conflicts as success or automatically confirm; confirmation carries pendingPlacement in prevState', async () => {
    const warning: AdjustState = { error: null, savedAt: null, conflicts: ['場地 9 同時段已有比賽'], pendingPlacement: { courtNo: '9', startTime: '10:00' } };
    const action = vi.fn().mockResolvedValueOnce(warning).mockResolvedValueOnce({ error: null, savedAt: 123, conflicts: [], pendingPlacement: null });
    const first = adjustRequest('event', match, 9);
    const result = await action(first.previous, first.form);
    expect(wasSaved(result)).toBe(false);
    expect(action).toHaveBeenCalledTimes(1);
    // The explicit human confirmation is a separate request with the returned state.
    const confirm = adjustRequest('event', match, 9, result);
    expect(confirm.previous).toBe(warning);
    expect(confirm.previous.pendingPlacement).toEqual({ courtNo: '9', startTime: '10:00' });
    expect(confirm.form.get('confirm')).toBe('1');
    expect(wasSaved(await action(confirm.previous, confirm.form))).toBe(true);
  });
});
