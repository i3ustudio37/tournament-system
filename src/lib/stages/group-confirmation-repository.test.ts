import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: m.rpc, from: m.from }) }));
import { listGroupConfirmations, writeGroupConfirmation } from './group-confirmations';
beforeEach(() => { vi.resetAllMocks(); m.from.mockReturnValue({ select: m.select }); m.select.mockReturnValue({ eq: m.eq }); });
it('reads owner records with tournament scope and maps legacy and current ranks', async () => {
  m.eq.mockResolvedValue({ data: [
    { stage_id: 's', group_no: 0, legacy: false, ranking: [{ teamId: 'a', rank: 1 }], confirmed_at: 'now' },
    { stage_id: 's', group_no: 1, legacy: true, ranking: null, confirmed_at: 'then' },
  ], error: null });
  expect(await listGroupConfirmations('t')).toEqual([
    { stageId: 's', groupNo: 0, legacy: false, ranking: [{ teamId: 'a', rank: 1 }], confirmedAt: 'now' },
    { stageId: 's', groupNo: 1, legacy: true, ranking: null, confirmedAt: 'then' },
  ]);
  expect(m.from).toHaveBeenCalledWith('stage_group_confirmations'); expect(m.eq).toHaveBeenCalledWith('tournament_id', 't');
});
it('fails closed when owner records cannot be read', async () => {
  m.eq.mockResolvedValueOnce({ error: {}, data: null }).mockResolvedValueOnce({ data: [{}], error: null });
  await expect(listGroupConfirmations('t')).rejects.toThrow(); await expect(listGroupConfirmations('t')).rejects.toThrow();
});
it('calls the exact RPC contracts and preserves status-only errors', async () => {
  m.rpc.mockResolvedValueOnce({ data: { status: 'ok', revision: 8 }, error: null }).mockResolvedValueOnce({ data: { status: 'not_found' }, error: null }).mockResolvedValueOnce({ data: null, error: {} });
  const args = { p_tournament_id: 't', p_expected_revision: 7, p_stage_id: 's', p_group_no: 0 };
  expect(await writeGroupConfirmation('t', 7, 's', 0, [{ teamId: 'a', rank: 1 }])).toEqual({ status: 'ok', revision: 8 });
  expect(m.rpc).toHaveBeenLastCalledWith('confirm_stage_group_v1', { ...args, p_ranking: [{ teamId: 'a', rank: 1 }] });
  expect(await writeGroupConfirmation('t', 7, 's', 0, null)).toEqual({ status: 'not_found' });
  expect(m.rpc).toHaveBeenLastCalledWith('unconfirm_stage_group_v1', args);
  expect(await writeGroupConfirmation('t', 7, 's', 0, null)).toEqual({ status: 'unknown' });
});
