import { beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { callScheduleDraftRpc, readScheduleDraft } from './schedule-draft-repository';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const id = 'f3200000-0000-4000-8000-000000000001';
const other = 'f3200000-0000-4000-8000-000000000002';
const rpc = vi.fn();
const range = vi.fn();
const maybeSingle = vi.fn();
const eq = vi.fn();
const order = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  eq.mockReturnValue({ order, maybeSingle, abortSignal: vi.fn().mockReturnValue({ order, maybeSingle }) });
  order.mockReturnValue({ range });
  vi.mocked(createClient).mockResolvedValue({
    rpc, from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq }) }),
  } as never);
});

it('C-19b retries an inconsistent snapshot and supplies a fresh signal for every query and page', async () => {
  const old = { match_id: id };
  const current = { match_id: other };
  maybeSingle.mockResolvedValueOnce({ data: { version: 8 }, error: null })
    .mockResolvedValue({ data: { version: 9 }, error: null });
  range.mockResolvedValueOnce({ data: [old], error: null })
    .mockResolvedValueOnce({ data: Array(1000).fill(current), error: null })
    .mockResolvedValueOnce({ data: [current], error: null });

  const draft = await readScheduleDraft(id);
  expect(draft).toEqual({ version: 9, rows: Array(1001).fill(current) });
  const [versionBefore, versionAfter, retryBefore, retryAfter] = maybeSingle.mock.invocationCallOrder;
  const [firstPage, retryPage, retryLastPage] = range.mock.invocationCallOrder;
  expect([versionBefore, firstPage, versionAfter, retryBefore, retryPage, retryLastPage, retryAfter])
    .toEqual([...maybeSingle.mock.invocationCallOrder, ...range.mock.invocationCallOrder].sort((a, b) => a - b));
  const { abortSignal } = eq.mock.results[0].value;
  const signals = abortSignal.mock.calls.map(([signal]: [AbortSignal]) => signal);
  expect(signals).toEqual(Array(7).fill(expect.any(AbortSignal)));
  expect(new Set(signals).size).toBe(7);
});

it('C-19b rejects the draft after three inconsistent snapshots', async () => {
  for (let version = 1; version <= 6; version++) {
    maybeSingle.mockResolvedValueOnce({ data: { version }, error: null });
  }
  range.mockResolvedValue({ data: [], error: null });
  await expect(readScheduleDraft(id)).rejects.toThrow('無法載入賽程草稿。');
  expect(maybeSingle).toHaveBeenCalledTimes(6);
  expect(range).toHaveBeenCalledTimes(3);
});

it('B-2 reads 1,001 draft rows in order across two ranges', async () => {
  const row = {
    match_id: id, court_no: 2, scheduled_at: '2026-12-12T09:00:00+08:00', schedule_locked: true,
    source_court_no: 1, source_scheduled_at: '2026-12-12T10:00:00+08:00', source_schedule_locked: false,
  };
  maybeSingle.mockResolvedValue({ data: { version: 9 }, error: null });
  range.mockResolvedValueOnce({ data: Array(1000).fill(row), error: null })
    .mockResolvedValueOnce({ data: [{ ...row, match_id: other }], error: null });
  const draft = await readScheduleDraft(id);
  expect(draft.version).toBe(9);
  expect(draft.rows).toHaveLength(1001);
  expect(draft.rows[1000]).toEqual({ ...row, match_id: other });
  expect(order).toHaveBeenCalledWith('match_id');
  expect(eq).toHaveBeenCalledWith('tournament_id', id);
  expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
});

it('B-2 reads version zero without a draft header', async () => {
  maybeSingle.mockResolvedValue({ data: null, error: null });
  range.mockResolvedValue({ data: [], error: null });
  await expect(readScheduleDraft(id)).resolves.toEqual({ version: 0, rows: [] });
});

it('B-19 distinguishes overlap format version 1 from the draft version', async () => {
  const args = { p_tournament_id: id, p_expected_version: 7, p_expected_revision: 3 };
  const overlap = {
    ok: false, code: 'court_overlap_active', version: 1,
    match: { stage_id: id, match_id: id, match_key: 'a' },
    other_match: { stage_id: id, match_id: other, match_key: 'b' },
    blocked_matches: [{ match_id: other, called: true, started: false }],
  };
  rpc.mockResolvedValueOnce({ data: overlap, error: null });
  await expect(callScheduleDraftRpc('apply_schedule_draft_v1', args)).resolves.toEqual({
    ok: false, code: 'court_overlap_active',
    activeOverlap: {
      match: { stageId: id, matchId: id, matchKey: 'a' },
      other: { stageId: id, matchId: other, matchKey: 'b' },
      blocked: [{ matchId: other, called: true, started: false }],
    },
  });
  for (const data of [
    { ...overlap, version: 8 }, { ...overlap, extra: true },
    { ok: false, code: 'stale_draft', version: 8 },
    { ok: false, code: 'draft_conflicts', conflicts: [{ match_id: id, reason: 'unknown' }] },
    { ok: true, version: 8, revision: 4, applied: 1, count: 1 },
    { ok: true, version: 8, revision: 3, applied: 1 },
  ]) {
    rpc.mockResolvedValueOnce({ data, error: null });
    await expect(callScheduleDraftRpc('apply_schedule_draft_v1', args)).resolves.toEqual({ ok: false, code: 'unknown' });
  }
});

it('B-19 decodes code-specific failure details and successful counts', async () => {
  const common = { p_tournament_id: id, p_expected_version: 7 };
  const change = {
    match_id: id, court_no: 2, scheduled_at: '2026-12-12T09:00:00+08:00', schedule_locked: false,
    expected_court_no: 1, expected_scheduled_at: '2026-12-12T09:00:00+08:00', expected_schedule_locked: false,
  };
  const save = () => callScheduleDraftRpc('save_schedule_draft_v1', { ...common, p_changes: [change] });
  for (const code of ['stale_match', 'schedule_locked']) {
    rpc.mockResolvedValueOnce({ data: { ok: false, code, match_ids: [id] }, error: null });
    await expect(save()).resolves.toEqual({ ok: false, code, matchIds: [id] });
    rpc.mockResolvedValueOnce({ data: { ok: false, code }, error: null });
    await expect(save()).resolves.toEqual({ ok: false, code: 'unknown' });
  }
  rpc.mockResolvedValueOnce({ data: { ok: true, version: 8, count: 0 }, error: null });
  await expect(save()).resolves.toEqual({ ok: true, version: 8, count: 0 });
  rpc.mockResolvedValueOnce({ data: { ok: true, version: 8, count: 0 }, error: null });
  await expect(callScheduleDraftRpc('remove_schedule_draft_matches_v1', { ...common, p_match_ids: [id] }))
    .resolves.toEqual({ ok: true, version: 8, count: 0 });
  rpc.mockResolvedValueOnce({ data: { ok: true, version: 8 }, error: null });
  await expect(callScheduleDraftRpc('discard_schedule_draft_v1', common)).resolves.toEqual({ ok: true, version: 8 });
  const apply = () => callScheduleDraftRpc('apply_schedule_draft_v1', { ...common, p_expected_revision: 3 });
  rpc.mockResolvedValueOnce({ data: { ok: true, version: 8, revision: 4, applied: 1 }, error: null });
  await expect(apply()).resolves.toEqual({ ok: true, version: 8, revision: 4, applied: 1 });
  rpc.mockResolvedValueOnce({
    data: { ok: false, code: 'draft_conflicts', conflicts: [{ match_id: id, reason: 'source_changed' }] }, error: null,
  });
  await expect(apply()).resolves.toEqual({
    ok: false, code: 'draft_conflicts', conflicts: [{ matchId: id, reason: 'source_changed' }],
  });
  rpc.mockResolvedValueOnce({ data: null, error: { code: '40001' } });
  await expect(apply()).resolves.toEqual({ ok: false, code: 'stale_revision' });
});

it('C-14b accepts M2 save and apply success with the original S1b keys', async () => {
  const common = { p_tournament_id: id, p_expected_version: 7 };
  const data = { ok: true, version: 8, count: 2 };
  rpc.mockResolvedValueOnce({ data, error: null });
  await expect(callScheduleDraftRpc('save_schedule_draft_v1', { ...common, p_changes: [] })).resolves.toEqual(data);
  const applied = { ok: true, version: 9, revision: 4, applied: 2 };
  rpc.mockResolvedValueOnce({ data: applied, error: null });
  await expect(callScheduleDraftRpc('apply_schedule_draft_v1', {
    ...common, p_expected_version: 8, p_expected_revision: 3,
  })).resolves.toEqual(applied);
});

it('C-20 parses renumber success including zero changes and rejects malformed or revoked replies', async () => {
  const renumber = () => callScheduleDraftRpc('renumber_schedule_draft_v1', {
    p_tournament_id: id, p_expected_version: 7,
  });
  const success = { ok: true, version: 8, count: 9, changed: 0 };
  rpc.mockResolvedValueOnce({ data: success, error: null });
  await expect(renumber()).resolves.toEqual(success);
  for (const data of [
    { ok: true, version: 8, count: 9 },
    { ...success, version: 7 }, { ...success, changed: -1 }, { ...success, extra: true },
  ]) {
    rpc.mockResolvedValueOnce({ data, error: null });
    await expect(renumber()).resolves.toEqual({ ok: false, code: 'unknown' });
  }
  rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
  await expect(renumber()).resolves.toEqual({ ok: false, code: 'unknown' });
});

it('C-21 parses number conflicts and logs a unique constraint error only for apply', async () => {
  const common = { p_tournament_id: id, p_expected_version: 7 };
  const apply = () => callScheduleDraftRpc('apply_schedule_draft_v1', { ...common, p_expected_revision: 3 });
  rpc.mockResolvedValueOnce({
    data: { ok: false, code: 'draft_conflicts', conflicts: [{ match_id: id, reason: 'number_taken' }] }, error: null,
  });
  await expect(apply()).resolves.toEqual({
    ok: false, code: 'draft_conflicts', conflicts: [{ matchId: id, reason: 'number_taken' }],
  });

  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    rpc.mockResolvedValue({ data: null, error: { code: '23505' } });
    await expect(callScheduleDraftRpc('discard_schedule_draft_v1', common)).resolves.toEqual({ ok: false, code: 'unknown' });
    expect(log).not.toHaveBeenCalled();
    await expect(apply()).resolves.toEqual({ ok: false, code: 'unknown' });
    expect(log).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
});
