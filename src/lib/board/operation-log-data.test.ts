import { expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
import { createClient } from '@/lib/supabase/server';
import { loadOperationLog } from './operation-log-data';
import type { OperationLogRow } from './operation-log';
function mockQuery() {
 const query = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), range: vi.fn() };
 for (const method of ['select', 'eq', 'order'] as const) query[method].mockReturnValue(query);
 const from = vi.fn().mockReturnValue(query);
 vi.mocked(createClient).mockResolvedValue({ from } as never);
 return { query, from };
}
const rows = (n: number, start = 0): OperationLogRow[] => Array.from({ length: n }, (_, i) => ({ id: start + i, created_at: '2026-11-12T02:42:00Z', action: 'score', division_id: 'd', match_no: 1, court_no: 3, detail: {} }));
it('queries the whole tournament once with stable newest ordering and no date restriction', async () => {
 const { query, from } = mockQuery(); const data = rows(2);
 query.range.mockResolvedValue({ data, error: null });
 expect(await loadOperationLog('t')).toEqual({ available: true, rows: data, truncated: false });
 expect(from.mock.calls).toEqual([['operation_log']]);
 expect(query.select).toHaveBeenCalledWith('id,created_at,action,division_id,match_no,court_no,detail');
 expect(query.eq.mock.calls).toEqual([['tournament_id', 't']]);
 expect(query.order.mock.calls).toEqual([['created_at', { ascending: false }], ['id', { ascending: false }]]);
 expect(query.range.mock.calls).toEqual([[0, 999]]);
});
it('appends 1000-row pages without dropping rows', async () => {
 const { query } = mockQuery(); const first = rows(1000), second = rows(2, 1000);
 query.range.mockResolvedValueOnce({ data: first, error: null }).mockResolvedValueOnce({ data: second, error: null });
 expect(await loadOperationLog('t')).toEqual({ available: true, rows: [...first, ...second], truncated: false });
 expect(query.range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
});
it.each([0, 1])('caps at 5000 and probes one extra row to distinguish exact limit (extra=%s)', async (extra) => {
 const { query } = mockQuery(); const data = rows(5000);
 for (let offset = 0; offset < 5000; offset += 1000) query.range.mockResolvedValueOnce({ data: data.slice(offset, offset + 1000), error: null });
 query.range.mockResolvedValueOnce({ data: rows(extra, 5000), error: null });
 expect(await loadOperationLog('t')).toEqual({ available: true, rows: data, truncated: extra === 1 });
 expect(query.range.mock.calls).toEqual([[0,999],[1000,1999],[2000,2999],[3000,3999],[4000,4999],[5000,5000]]);
});
it.each(['42P01', 'PGRST205', '42501', 'XX000', 'transport'])('disables only the log and discards partial pages on %s', async (failure) => {
 const { query } = mockQuery(); query.range.mockResolvedValueOnce({ data: rows(1000), error: null });
 if (failure === 'transport') query.range.mockRejectedValueOnce(new Error('fetch failed'));
 else query.range.mockResolvedValueOnce({ data: null, error: { code: failure } });
 await expect(loadOperationLog('t')).resolves.toEqual({ available: false, rows: [], truncated: false });
});
it('handles empty history', async () => {
 const { query } = mockQuery(); query.range.mockResolvedValue({ data: [], error: null });
 expect(await loadOperationLog('t')).toEqual({ available: true, rows: [], truncated: false });
});
