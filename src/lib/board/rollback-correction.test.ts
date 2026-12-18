import { describe, expect, it } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { rollbackFailureMessage, canApplyRollback, readRollbackResult, rollbackRows, rollbackSlotLabel, type RollbackPreview } from './rollback-correction';
const fixture = boardFixture(16);
const ids = new Map<string, string>();
function teamId(id: string | null) {
  if (id === null) return null;
  if (!ids.has(id)) ids.set(id, `f3600000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`);
  return ids.get(id)!;
}
const data = { ...fixture, matches: fixture.matches.map((m) => ({ ...m, teamAId: teamId(m.teamAId), teamBId: teamId(m.teamBId) })) };
const done = data.matches.find((m) => m.boardStatus === 'dn')!;
const live = data.matches.find((m) => m.boardStatus === 'lv')!;
const uuid = 'f3600000-0000-4000-8000-000000000205';
const preview: RollbackPreview = { revision: 3, moved: [], voids: [{ match_id: uuid, match_key: 'se:r2:m1', match_no: 5,
  team_a_id: done.teamAId!, team_b_id: done.teamBId!, score_a: 13, score_b: 6, status: 'done', court_no: 1, depth: 1,
  next_a: { kind: 'team', team_id: done.teamBId! }, next_b: { kind: 'team', team_id: done.teamAId! } }] };
const wire = (p = preview) => ({ version: 1, ok: true, code: 'preview', ...p });
describe('rollback confirmation model', () => {
  it('reads valid preview and labels known team, winner and loser sources', () => {
    expect(readRollbackResult(wire())).toEqual(wire());
    expect(rollbackSlotLabel({ kind: 'team', team_id: done.teamAId! }, data.matches)).toBe(done.teamA);
    expect(rollbackSlotLabel({ kind: 'winner_of', match_no: 5 }, data.matches)).toBe('#5勝隊');
    expect(rollbackSlotLabel({ kind: 'loser_of', match_no: 5 }, data.matches)).toBe('#5敗隊');
    expect(rollbackRows(preview, data.matches)?.[0]).toMatchObject({ matchNo: '#5', teamA: done.teamA, teamB: done.teamB, score: '13：6', detail: `→ 比分作廢，改由 ${done.teamB}－${done.teamA} 重打`, cascade: false });
  });
  it('describes interrupted chained match with source supplied by server', () => {
    const p = { ...preview, voids: [{ ...preview.voids[0], team_a_id: live.teamAId!, team_b_id: live.teamBId!, status: 'playing' as const, depth: 2, next_a: { kind: 'winner_of' as const, match_no: 5 }, next_b: { kind: 'loser_of' as const, match_no: 6 } }] };
    expect(rollbackRows(p, data.matches)?.[0]).toMatchObject({ matchNo: '#5', teamA: live.teamA, teamB: live.teamB, score: '進行中', detail: '→ 中止，改由 #5勝隊－#6敗隊 重打', cascade: true });
  });
  it('cannot apply without explicit check and while busy', () => {
    expect(canApplyRollback(preview, false, false)).toBe(false);
    expect(canApplyRollback(preview, true, false)).toBe(true);
    expect(canApplyRollback(preview, true, true)).toBe(false);
    expect(canApplyRollback(null, true, false)).toBe(false);
  });
  it('rejects unknown next kind and unavailable names', () => {
    expect(readRollbackResult({ ...wire(), voids: [{ ...preview.voids[0], next_a: { kind: 'unknown' } }] })).toEqual({ ok: false, code: 'unknown' });
    expect(rollbackRows(preview, [])).toBeNull();
  });
  it('preserves stale replacement list and unsupported refusal codes', () => {
    expect(readRollbackResult({ ...wire(), ok: false, code: 'stale_cascade', revision: 4 })).toMatchObject({ ok: false, code: 'stale_cascade', revision: 4, voids: preview.voids });
    for (const code of ['unsupported_cascade', 'blocked_next_stage', 'unsupported_graph', 'no_cascade']) {
      expect(readRollbackResult({ version: 1, ok: false, code })).toEqual({ version: 1, ok: false, code });
    }
  });
});

it('reuses existing failure copy for stale, graph and unknown errors', () => {
  expect(rollbackFailureMessage('stale_target')).toBe('這場比賽的資料已更新，請重新整理頁面後再試。');
  expect(rollbackFailureMessage('unsupported_graph')).toBe('目前的淘汰賽結構無法安全更正比分。請重新整理並檢查賽程。');
  expect(rollbackFailureMessage('unknown')).toBe('無法確認比分是否已儲存。請先重新整理並核對目前比分，確認前不要再次送出。');
});
