import { describe, expect, it, vi } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import {
  callVoidMatchResult, canConfirmVoid, readVoidResult, VOID_COPY, voidBlockedLabels, voidBlockedMessage, voidBlockedRows,
  voidExpectedFromMatch, voidExpectedPayload, voidFailureMessage, type VoidExpected, type VoidRpcClient,
} from './void-result';

const data = boardFixture(16);
const done = data.matches.find((m) => m.boardStatus === 'dn')!;
const T = '10000000-0000-4000-8000-000000000000';
const M = '20000000-0000-4000-8000-000000000000';
const S = '30000000-0000-4000-8000-000000000000';
const expected: VoidExpected = { id: M, tournamentId: T, divisionId: S, stageId: S, matchKey: 'se:r2:m1', teamAId: S, teamBId: null,
  scoreA: 13, scoreB: 7, endScores: [{ a: 2, b: 0 }], status: 'done', actualStartedAt: '2026-11-25T03:00:00Z' };

describe('void result wire contract', () => {
  it('sends exactly the closed expected key set, ends as stored pairs', () => {
    const payload = voidExpectedPayload(expected);
    expect(Object.keys(payload).sort()).toEqual(['actual_started_at', 'division_id', 'end_scores', 'id', 'match_key', 'score_a', 'score_b',
      'stage_id', 'status', 'team_a_id', 'team_b_id', 'tournament_id']);
    expect(payload).toMatchObject({ id: M, tournament_id: T, team_b_id: null, end_scores: [[2, 0]], actual_started_at: '2026-11-25T03:00:00Z' });
  });
  it('builds the expected state from the board row', () => {
    expect(voidExpectedFromMatch(done, T)).toMatchObject({ id: done.id, tournamentId: T, stageId: done.stageId, matchKey: done.matchKey,
      teamAId: done.teamAId, teamBId: done.teamBId, scoreA: done.scoreA, scoreB: done.scoreB, status: done.status });
    expect(voidExpectedFromMatch({ ...done, divisionId: null }, T)).toBeNull();
  });
  it('reads applied and blocked results', () => {
    expect(readVoidResult({ version: 1, ok: true, code: 'applied', revision: 9, cleared_count: 1 })).toEqual({ ok: true, code: 'applied', revision: 9, clearedCount: 1 });
    const blocked = [{ match_id: M, match_no: 13, stage_id: S }];
    expect(readVoidResult({ version: 1, ok: false, code: 'blocked_dependency', blocked, truncated: false })).toEqual({ ok: false, code: 'blocked_dependency', blocked, truncated: false });
  });
  it.each(['stale_revision', 'stale_target', 'not_done', 'unsupported_format', 'team_withdrawn', 'advancement_submitted', 'not_owner',
    'not_published', 'invalid_payload', 'invalid_transaction_state', 'version_exhausted', 'unsupported_graph'])('keeps refusal code %s', (code) => {
    expect(readVoidResult({ version: 1, ok: false, code })).toEqual({ ok: false, code });
  });
  it.each([
    null, [], { version: 2, ok: true, code: 'applied', revision: 1, cleared_count: 0 },
    { version: 1, ok: true, code: 'applied', revision: -1, cleared_count: 0 },
    { version: 1, ok: true, code: 'preview', revision: 1, cleared_count: 0 },
    { version: 1, ok: false, code: 'blocked_dependency', blocked: [], truncated: false },
    { version: 1, ok: false, code: 'blocked_dependency', blocked: [{ match_id: 'x', match_no: 1, stage_id: S }], truncated: false },
    { version: 1, ok: false, code: 'blocked_dependency', blocked: Array(9).fill({ match_id: M, match_no: 1, stage_id: S }), truncated: true },
    { version: 1, ok: false, code: 'blocked_dependency', blocked: [{ match_id: M, match_no: 1, stage_id: S }] },
    { version: 1, ok: false, code: 'something_new' },
  ])('treats an off-contract response as unknown: %j', (raw) => {
    expect(readVoidResult(raw)).toEqual({ ok: false, code: 'unknown' });
  });
  it('calls only void_match_result_v1 with the four named arguments', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { version: 1, ok: true, code: 'applied', revision: 4, cleared_count: 0 }, error: null });
    expect(await callVoidMatchResult({ rpc } as VoidRpcClient, T, expected, 3)).toEqual({ ok: true, code: 'applied', revision: 4, clearedCount: 0 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('void_match_result_v1', { p_tournament_id: T, p_match_id: M, p_expected: voidExpectedPayload(expected), p_revision: 3 });
  });
  it('maps transport errors and throws to unknown', async () => {
    expect(await callVoidMatchResult({ rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'x' } }) } as VoidRpcClient, T, expected, 3)).toEqual({ ok: false, code: 'unknown' });
    expect(await callVoidMatchResult({ rpc: vi.fn().mockRejectedValue(new Error('net')) } as VoidRpcClient, T, expected, 3)).toEqual({ ok: false, code: 'unknown' });
  });
});

describe('void result messages', () => {
  it('lists blocked matches with names from the board', () => {
    const other = data.matches.find((m) => m.boardStatus === 'dn' && m.id !== done.id) ?? done;
    const blocked = [{ match_id: done.id, match_no: done.matchNo, stage_id: done.stageId }, { match_id: other.id, match_no: other.matchNo, stage_id: other.stageId }];
    const labels = voidBlockedLabels(blocked, data.matches);
    expect(labels[0]).toBe(`${done.stageName} #${done.matchNo} ${done.teamA}－${done.teamB}`);
    expect(voidBlockedMessage({ ok: false, code: 'blocked_dependency', blocked, truncated: false }, data.matches)).toBe(`後面的比賽已有賽果，請先取消：${labels.join('、')}`);
    expect(voidBlockedMessage({ ok: false, code: 'blocked_dependency', blocked, truncated: true }, data.matches)).toBe(`後面的比賽已有賽果，請先取消：${labels.join('、')}…`);
  });
  it('falls back to the match number when the board lacks the row', () => {
    expect(voidBlockedLabels([{ match_id: M, match_no: 21, stage_id: S }], [])).toEqual(['#21']);
    expect(voidBlockedRows({ ok: false, code: 'blocked_dependency', truncated: false, blocked: [{ match_id: M, match_no: 21, stage_id: S }, { match_id: S, match_no: 30, stage_id: S }] }, []))
      .toEqual([{ id: S, matchNo: '#30', match: null }, { id: M, matchNo: '#21', match: null }]);
    expect(voidBlockedRows({ ok: false, code: 'not_done' }, [])).toBeNull();
  });
  it('uses the provided copy for each resolvable refusal', () => {
    expect(voidBlockedMessage({ ok: false, code: 'advancement_submitted' }, [])).toBe('這個階段的晉級已送出，請先到「晉級處理」撤回。');
    expect(voidBlockedMessage({ ok: false, code: 'team_withdrawn' }, [])).toBe('這場有隊伍已退賽，請先恢復參賽。');
    expect(voidBlockedMessage({ ok: false, code: 'unsupported_format' }, [])).toBe('循環賽與瑞士制無法取消賽果，請用「更正比分」。');
    expect(voidBlockedMessage({ ok: false, code: 'not_done' }, [])).toBe('這場尚無賽果。');
    expect(voidBlockedMessage({ ok: false, code: 'stale_revision' }, [])).toBeNull();
    expect(voidBlockedMessage({ ok: true, code: 'applied', revision: 1, clearedCount: 0 }, [])).toBeNull();
    expect(VOID_COPY).toMatchObject({ action: '取消賽果', title: '取消賽果？', check: '我確定這場賽果作廢', confirm: '取消賽果', back: '返回' });
  });
  it('reuses the rollback path sentences for other failures', () => {
    expect(voidFailureMessage('stale_revision')).toBe('這場比賽的資料已更新，請重新整理頁面後再試。');
    expect(voidFailureMessage('stale_target')).toBe('這場比賽的資料已更新，請重新整理頁面後再試。');
    expect(voidFailureMessage('not_published')).toBe('賽事尚未發布，發布後才能記錄比分。');
    expect(voidFailureMessage('not_owner')).toBe('無法儲存，請稍後再試。');
    expect(voidFailureMessage('unknown')).toBe('無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。');
  });
  it('confirms only when checked, unblocked and idle', () => {
    expect(canConfirmVoid(true, false, false)).toBe(true);
    expect(canConfirmVoid(false, false, false)).toBe(false);
    expect(canConfirmVoid(true, true, false)).toBe(false);
    expect(canConfirmVoid(true, false, true)).toBe(false);
  });
});
