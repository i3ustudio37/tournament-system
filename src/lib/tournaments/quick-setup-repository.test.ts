import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createQuickSetup,
  listQuickSetup,
  setQuickSetupApplied,
} from './quick-setup-repository';
import type { QuickSetupPayload } from './quick-setup';

const { createClient, rpc, from, select, eq } = vi.hoisted(() => ({
  createClient: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient }));

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const payload: QuickSetupPayload = {
  version: 1,
  name: '快速建立',
  venue: null,
  public_slug: 'quick-123',
  days: [],
  courtCount: 0,
  divisions: [{ name: '公開組', templateId: null, estimatedTeamCount: null, dayNos: [] }],
};
const created = { version: 1, ok: true, code: 'created', tournament_id: tournamentId, division_ids: [divisionId] };
const days = ['2028-02-29', '2028-03-01'].map((date) => ({
  date, startMinute: 480, endMinute: 1080, breaks: [],
}));
const maxPayload: QuickSetupPayload = {
  ...payload,
  name: '賽'.repeat(120),
  venue: '場'.repeat(200),
  public_slug: `s05-quick-max-${'x'.repeat(50)}`,
  courtCount: 64,
  days: Array.from({ length: 14 }, (_, index) => ({
    ...days[0],
    date: new Date(Date.UTC(2028, 1, 29 + index)).toISOString().slice(0, 10),
    breaks: Array.from({ length: 16 }, (_, position) => ({ startMinute: 600 + 10 * position, durationMinutes: 5 })),
  })),
  divisions: Array.from({ length: 32 }, (_, index) => ({
    name: `${'組'.repeat(78)}${String(index + 1).padStart(2, '0')}`,
    templateId: 'groups-round-robin-final',
    estimatedTeamCount: 200,
    dayNos: Array.from({ length: 14 }, (_, dayIndex) => dayIndex + 1),
  })),
};

beforeEach(() => {
  vi.resetAllMocks();
  createClient.mockResolvedValue({ rpc, from });
  from.mockReturnValue({ select });
  select.mockReturnValue({ eq });
});

describe('createQuickSetup', () => {
  it('returns only UUIDs from the matching v1 success envelope', async () => {
    rpc.mockResolvedValue({ data: { ...created, location: '//invalid.example' }, error: null });

    await expect(createQuickSetup(payload)).resolves.toEqual({ status: 'created', tournamentId, divisionIds: [divisionId] });
    expect(rpc).toHaveBeenCalledWith('create_tournament_quick_v1', { p_payload: payload });
  });

  it('returns an empty list for a tournament without divisions', async () => {
    rpc.mockResolvedValue({ data: { ...created, division_ids: [] }, error: null });

    await expect(createQuickSetup({ ...payload, divisions: [] })).resolves.toEqual({
      status: 'created', tournamentId, divisionIds: [],
    });
  });

  it('returns all division IDs in RPC order', async () => {
    const divisionIds = ['00000000-0000-4000-8000-000000000003', divisionId];
    const divisions = [payload.divisions[0], { ...payload.divisions[0], name: '青年組' }];
    rpc.mockResolvedValue({ data: { ...created, division_ids: divisionIds }, error: null });

    await expect(createQuickSetup({ ...payload, divisions })).resolves.toEqual({ status: 'created', tournamentId, divisionIds });
  });

  it('forwards explicit selections for each division on date-ordered days', async () => {
    const request: QuickSetupPayload = {
      ...payload,
      days,
      divisions: [[1], [2], [1, 2], [2, 1], [1.0]].map((dayNos, index) => ({
        ...payload.divisions[0], name: `組別 ${index + 1}`, dayNos,
      })),
    };
    const divisionIds = [
      divisionId, '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004',
      '00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000006',
    ];
    rpc.mockResolvedValue({ data: { ...created, division_ids: divisionIds }, error: null });

    await expect(createQuickSetup(request)).resolves.toEqual({ status: 'created', tournamentId, divisionIds });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('create_tournament_quick_v1', { p_payload: request });
  });

  it('forwards all 14 days for each of the 32 divisions in the maximum legal request', async () => {
    const divisionIds = Array.from({ length: 32 }, (_, index) =>
      `00000000-0000-4000-8000-${String(index + 2).padStart(12, '0')}`);
    rpc.mockResolvedValue({ data: { ...created, division_ids: divisionIds }, error: null });

    await expect(createQuickSetup(maxPayload)).resolves.toEqual({ status: 'created', tournamentId, divisionIds });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('create_tournament_quick_v1', { p_payload: maxPayload });
    expect(new TextEncoder().encode(JSON.stringify(maxPayload)).byteLength).toBeLessThan(65_536);
  });

  const allDaysDivision = { ...payload.divisions[0], dayNos: [1, 2] };
  const validSecondDivision = { ...allDaysDivision, name: '青年組' };
  const divisionWithoutDayNos = { name: '公開組', templateId: null, estimatedTeamCount: null };
  const invalidDayNos = [
    ['a number', 1], ['a string', '1'], ['an object', { 0: 1 }], ['a boolean', true], ['null', null],
    ['an empty selection with event days', []], ['zero', [0]], ['the day count plus one', [3]],
    ['a negative value', [-1]], ['a fraction', [1.5]], ['a string element', ['1']], ['a boolean element', [true]],
    ['duplicate numbers', [1, 1]], ['a duplicate with decimal notation', [1, 1.0]],
    ['a nested array', [[1]]], ['an object element', [{}]], ['a null element', [null]],
    ['integer overflow', [2147483648]], ['a large exponential number', [1e20]],
    ['an invalid first division before a valid one', [2, 0]],
  ] as const;

  it.each([
    ...invalidDayNos.map(([label, dayNos]) => ({
      label, request: { ...payload, days, divisions: [{ ...allDaysDivision, dayNos }, validSecondDivision] },
    })),
    { label: 'a missing key', request: { ...payload, days, divisions: [divisionWithoutDayNos] } },
    { label: 'a missing key on one later division', request: {
      ...payload, days, divisions: [validSecondDivision, divisionWithoutDayNos],
    } },
    { label: 'a selection without event days', request: { ...payload, divisions: [{ ...allDaysDivision, dayNos: [1] }] } },
    { label: '15 selections with 14 days', request: {
      ...maxPayload,
      divisions: [{ ...allDaysDivision, dayNos: Array.from({ length: 15 }, (_, index) => index + 1) }],
    } },
    { label: 'an invalid 32nd division', request: {
      ...maxPayload, divisions: [...maxPayload.divisions.slice(0, 31), { ...maxPayload.divisions[31], dayNos: [15] }],
    } },
  ])('returns a fixed error when the RPC rejects $label', async ({ request }) => {
    rpc.mockResolvedValue({ data: { version: 1, ok: false, code: 'invalid_payload' }, error: null });

    await expect(createQuickSetup(request as QuickSetupPayload)).resolves.toEqual({ status: 'error' });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('create_tournament_quick_v1', { p_payload: request });
  });

  it.each([
    { ...created, tournament_id: '../wrong' },
    { ...created, division_ids: ['//invalid.example'] },
    { ...created, division_ids: [] },
    { ...created, version: 2 },
    { ...created, ok: false },
    { ...created, code: 'unknown' },
    null,
  ])('rejects an invalid RPC response', async (data) => {
    rpc.mockResolvedValue({ data, error: null });
    await expect(createQuickSetup(payload)).resolves.toEqual({ status: 'error' });
  });

  it('validates every returned division id before releasing navigation ids', async () => {
    rpc.mockResolvedValue({
      data: { ...created, division_ids: [divisionId, 'bad-id'] }, error: null,
    });
    await expect(createQuickSetup({ ...payload, divisions: [payload.divisions[0], { ...payload.divisions[0], name: '青年組' }] }))
      .resolves.toEqual({ status: 'error' });
  });

  it('recognizes only the v1 slug conflict envelope as retryable', async () => {
    rpc.mockResolvedValue({ data: { version: 1, ok: false, code: 'slug_conflict' }, error: null });
    await expect(createQuickSetup(payload)).resolves.toEqual({ status: 'slug_conflict' });
  });

  it('hides database diagnostics even when they contain 23505 and public_slug', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '23505', message: 'public_slug and private details' } });
    await expect(createQuickSetup(payload)).resolves.toEqual({ status: 'error' });
  });
});

describe('setQuickSetupApplied', () => {
  it('passes exactly two IDs and accepts a valid count from SQL', async () => {
    rpc.mockResolvedValue({
      data: { version: 1, ok: true, code: 'applied', applied_team_count: 3 },
      error: null,
    });
    await expect(setQuickSetupApplied(tournamentId, divisionId)).resolves.toEqual({ status: 'applied' });
    expect(rpc).toHaveBeenCalledWith('set_division_quick_setup_applied_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
    });
  });

  it('hides thrown database diagnostics', async () => {
    rpc.mockRejectedValue(new Error('private details'));
    await expect(setQuickSetupApplied(tournamentId, divisionId)).resolves.toEqual({ status: 'error' });
  });
});

describe('listQuickSetup', () => {
  const metadata = { division_id: divisionId, template_id: 'groups-double-elim-final', estimated_team_count: 16, applied_team_count: null };

  it('reads the requested tournament with the session client and maps only known fields', async () => {
    eq.mockResolvedValue({ data: [metadata], error: null });
    await expect(listQuickSetup(tournamentId)).resolves.toEqual({
      status: 'ready',
      divisions: [{ divisionId, templateId: 'groups-double-elim-final', estimatedTeamCount: 16, appliedTeamCount: null }],
    });
    expect(from).toHaveBeenCalledWith('division_quick_setup');
    expect(eq).toHaveBeenCalledWith('tournament_id', tournamentId);
  });

  it('returns an empty list when no rows are visible under RLS', async () => {
    eq.mockResolvedValue({ data: [], error: null });
    await expect(listQuickSetup(tournamentId)).resolves.toEqual({ status: 'ready', divisions: [] });
  });

  it.each([
    { ...metadata, division_id: 'invalid' },
    { ...metadata, template_id: 'unsupported' },
    { ...metadata, estimated_team_count: 201 },
    { ...metadata, applied_team_count: 1001 },
  ])('rejects malformed metadata', async (row) => {
    eq.mockResolvedValue({ data: [row], error: null });
    await expect(listQuickSetup(tournamentId)).resolves.toEqual({ status: 'error' });
  });

  it('hides read diagnostics', async () => {
    eq.mockResolvedValue({ data: null, error: { message: 'private details' } });
    await expect(listQuickSetup(tournamentId)).resolves.toEqual({ status: 'error' });
  });
});
