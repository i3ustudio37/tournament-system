import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: m.rpc, from: m.from }) }));
import { listManualRankings, writeManualRanking } from './manual-rankings';
import { readManualRanking } from './manual-ranking-records';
beforeEach(() => { vi.resetAllMocks(); m.from.mockReturnValue({ select: m.select }); m.select.mockReturnValue({ eq: m.eq }); });
it('reads only the requested tournament and validates records', async () => {
  const raw = { stage_id: 's', group_no: 0, team_ids: ['b','a'], basis: [['a'],['b']] };
  m.eq.mockResolvedValue({ data: [raw], error: null });
  expect(await listManualRankings('t')).toEqual([{ stageId: 's', groupNo: 0, teamIds: ['b','a'], basis: [['a'],['b']] }]);
  expect(m.from).toHaveBeenCalledWith('stage_group_manual_rankings'); expect(m.select).toHaveBeenCalledWith('stage_id,group_no,team_ids,basis'); expect(m.eq).toHaveBeenCalledWith('tournament_id', 't');
  for (const invalid of [null, {}, { ...raw, group_no: -1 }, { ...raw, team_ids: ['a','a'] }, { ...raw, basis: [[]] }]) expect(readManualRanking(invalid)).toBeNull();
  m.eq.mockResolvedValueOnce({ data: null, error: {} }).mockResolvedValueOnce({ data: [{}], error: null });
  await expect(listManualRankings('t')).rejects.toThrow(); await expect(listManualRankings('t')).rejects.toThrow();
});
it('sends the exact set and clear RPC contracts and preserves failure statuses', async () => {
  const args = { p_tournament_id: 't', p_expected_revision: 7, p_stage_id: 's', p_group_no: 0 };
  m.rpc.mockResolvedValue({ data: { status: 'ok', revision: 8 }, error: null });
  expect(await writeManualRanking('t', 7, 's', 0, { teamIds: ['b','a'], basis: [['a'],['b']] })).toEqual({ status: 'ok', revision: 8 });
  expect(m.rpc).toHaveBeenLastCalledWith('set_stage_group_manual_ranking_v1', { ...args, p_team_ids: ['b','a'], p_basis: [['a'],['b']] });
  await writeManualRanking('t', 7, 's', 0, null); expect(m.rpc).toHaveBeenLastCalledWith('clear_stage_group_manual_ranking_v1', args);
  m.rpc.mockResolvedValue({ data: { status: 'basis_mismatch' }, error: null }); expect(await writeManualRanking('t', 7, 's', 0, null)).toEqual({ status: 'basis_mismatch' });
  m.rpc.mockResolvedValue({ data: null, error: {} }); expect(await writeManualRanking('t', 7, 's', 0, null)).toEqual({ status: 'unknown' });
});
