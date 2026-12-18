import { beforeEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ load: vi.fn(), write: vi.fn(), resolve: vi.fn(), overrides: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/advancement-core', () => ({ loadAdvanceContext: mock.load, planAdvancementWrite: mock.write, planSeatReuse: () => ({ kind: 'none', seatPlanKey: 'key' }), seatReusePreview: () => ({ kind: 'none', reason: null, swaps: [], seatPlanKey: 'key', error: null }), formPicks: (form: FormData) => form.getAll('pick') }));
vi.mock('@/lib/stages/advance', () => ({ resolveAdvancement: mock.resolve, applyAdvancementOverrides: mock.overrides }));
import { previewAdvancement } from '@/app/(board)/board/[id]/preview-actions';
beforeEach(() => {
  vi.clearAllMocks(); mock.load.mockResolvedValue({ ok: true, ctx: { plan: {}, overrides: [], teamNames: new Map() } });
  mock.resolve.mockReturnValue({ ok: true, order: ['a'], qualifiers: [] });
  mock.overrides.mockReturnValue({ order: ['a'], qualifiers: [], blockedReason: null });
});
it('refuses authorization/context failures before planning', async () => {
  mock.load.mockResolvedValue({ ok: false, error: '找不到這場賽事，或賽事已刪除。' });
  expect((await previewAdvancement(new FormData())).error).toBe('找不到這場賽事，或賽事已刪除。');
  expect(mock.write).not.toHaveBeenCalled();
});
it('passes picks through the existing resolution and returns fixed fills', async () => {
  const fills = [{ match_id: 'match', team_a_id: 'a', team_b_id: 'b' }];
  mock.write.mockReturnValue({ ok: true, payload: { fills } }); const form = new FormData(); form.append('pick', 'a');
  expect(await previewAdvancement(form)).toEqual({ error: null, random: false, fills, seatPlanKey: 'key', seatReuse: { kind: 'none', reason: null, swaps: [], seatPlanKey: 'key', error: null } });
  expect(mock.resolve).toHaveBeenCalledWith({}, ['a']);
});
it('detects RNG invocation and never exposes its sampled positions', async () => {
  mock.write.mockImplementation((_ctx, _list, _changes, rng) => { rng(); return { ok: true, payload: { fills: [{ match_id: 'random-position' }] } }; });
  expect(await previewAdvancement(new FormData())).toEqual({ error: null, random: true, fills: [], seatPlanKey: 'key', seatReuse: { kind: 'none', reason: null, swaps: [], seatPlanKey: 'key', error: null } });
});
it('keeps planner refusal text unchanged', async () => {
  mock.write.mockReturnValue({ ok: false, error: '規劃拒絕原文' }); expect((await previewAdvancement(new FormData())).error).toBe('規劃拒絕原文');
});
