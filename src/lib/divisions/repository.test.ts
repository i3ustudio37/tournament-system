import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { createClient } from '@/lib/supabase/server';
import {
  buildDivisionResourcePayload,
  buildEventDayBreakPayload,
  copyDivisionAtomically,
  deleteCourtAtomically,
  deleteDivisionAtomically,
  deleteEventDayAtomically,
  divisionFromRow,
  editEventDayAtomically,
  insertCourts,
  insertDivision,
  readCopyDivisionResponse,
  readDeleteCourtResponse,
  readDeleteDivisionResponse,
  readDeleteEventDayResponse,
  readDivisionResourceResponse,
  readEventDayEditResponse,
  readReorderDivisionResponse,
  listDivisions,
  replaceDivisionResourcesAtomically,
  reorderDivisionAtomically,
  updateCourtName,
  updateDivisionDetails,
} from './repository';

describe('court batch and rename writes', () => {
  function mockOwner() {
    const owner = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: 't' }, error: null }) };
    return owner;
  }

  it('uses one INSERT with consecutive numbers and distinct optional labels', async () => {
    const owner = mockOwner();
    const list = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockResolvedValue({ data: [{ id: 'c1', court_no: 1, name: null }], error: null }) };
    const insert = vi.fn().mockResolvedValue({ error: null });
    const from = vi.fn((table: string) => table === 'tournaments' ? owner : {
      ...list, insert,
    });
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    await expect(insertCourts('t', 'u', 2, '中央')).resolves.toEqual({ ok: true });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith([
      { tournament_id: 't', court_no: 2, name: '中央 2' },
      { tournament_id: 't', court_no: 3, name: '中央 3' },
    ]);
  });

  it('names blank-prefixed courts 球場 plus their number, for one court or many', async () => {
    const owner = mockOwner();
    const list = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockResolvedValue({ data: [{ id: 'c1', court_no: 1, name: null }], error: null }) };
    const insert = vi.fn().mockResolvedValue({ error: null });
    vi.mocked(createClient).mockResolvedValue({ from: (table: string) => table === 'tournaments' ? owner : { ...list, insert } } as never);

    await expect(insertCourts('t', 'u', 2, null)).resolves.toEqual({ ok: true });
    expect(insert).toHaveBeenLastCalledWith([
      { tournament_id: 't', court_no: 2, name: '球場 2' },
      { tournament_id: 't', court_no: 3, name: '球場 3' },
    ]);
    await expect(insertCourts('t', 'u', 1, null)).resolves.toEqual({ ok: true });
    expect(insert).toHaveBeenLastCalledWith([{ tournament_id: 't', court_no: 2, name: '球場 2' }]);
  });

  it('preserves an exact maximum-length label when adding one court', async () => {
    const owner = mockOwner();
    const list = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockResolvedValue({ data: [], error: null }) };
    const insert = vi.fn().mockResolvedValue({ error: null });
    vi.mocked(createClient).mockResolvedValue({ from: (table: string) => table === 'tournaments' ? owner : { ...list, insert } } as never);
    const label = '中'.repeat(40);
    await expect(insertCourts('t', 'u', 1, label)).resolves.toEqual({ ok: true });
    expect(insert).toHaveBeenCalledWith([{ tournament_id: 't', court_no: 1, name: label }]);
  });

  it('rejects capacity and maps a unique number race without another INSERT', async () => {
    const owner = mockOwner();
    const list = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockResolvedValue({ data: [{ id: 'c64', court_no: 64, name: null }], error: null }) };
    const insert = vi.fn().mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } });
    const from = vi.fn((table: string) => table === 'tournaments' ? owner : { ...list, insert });
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    expect((await insertCourts('t', 'u', 2, null)).ok).toBe(false);
    expect(insert).not.toHaveBeenCalled();
    list.order.mockResolvedValueOnce({ data: [{ id: 'c1', court_no: 1, name: null }], error: null });
    await expect(insertCourts('t', 'u', 2, null)).resolves.toEqual({
      ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。',
    });
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('filters a rename by old name, including null, while old callers remain unconditional', async () => {
    const owner = mockOwner();
    const updateQuery = {
      eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const update = vi.fn().mockReturnValue(updateQuery);
    const from = vi.fn((table: string) => table === 'tournaments' ? owner : { update });
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    await expect(updateCourtName('t', 'u', 'c', '新名', '舊名')).resolves.toEqual({
      ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true,
    });
    expect(updateQuery.eq).toHaveBeenCalledWith('name', '舊名');
    await updateCourtName('t', 'u', 'c', '新名', null);
    expect(updateQuery.is).toHaveBeenCalledWith('name', null);
    const nameFilterCalls = updateQuery.eq.mock.calls.length;
    await updateCourtName('t', 'u', 'c', '新名');
    expect(updateQuery.eq.mock.calls.length).toBe(nameFilterCalls + 2);
    expect(updateQuery.is).toHaveBeenCalledTimes(1);
  });
});

describe('single division creation', () => {
  it('returns the inserted id to the allocation step', async () => {
    const owner = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: 't' }, error: null }) };
    const inserted = { select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'division-new' }, error: null }) };
    const divisions = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockResolvedValue({ data: [], error: null }),
      insert: vi.fn().mockReturnValue(inserted),
    };
    const from = vi.fn((table: string) => table === 'tournaments' ? owner : divisions);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    await expect(insertDivision('t', 'u', '公開組')).resolves.toEqual({ ok: true, id: 'division-new' });
  });
});

describe('buildDivisionResourcePayload', () => {
  it('preserves exact court IDs and emits the strict day-window schema', () => {
    expect(
      buildDivisionResourcePayload(['court-2', 'court-1'], [
        { eventDayId: 'day-1', startMinute: null, endMinute: 1080 },
        { eventDayId: 'day-2', startMinute: 540, endMinute: null },
      ]),
    ).toEqual({
      courtIds: ['court-2', 'court-1'],
      dayWindows: [
        { event_day_id: 'day-1', start_minute: null, end_minute: 1080 },
        { event_day_id: 'day-2', start_minute: 540, end_minute: null },
      ],
    });
  });
});

describe('divisionFromRow (several windows per day)', () => {
  const indexByDayId = new Map([
    ['day-1', 0],
    ['day-2', 1],
  ]);
  const row = (divisionDays: { event_day_id: string; start_minute: number | null; end_minute: number | null; window_no: number }[]) => ({
    id: 'division-1',
    division_order: 1,
    name: '公開組',
    team_cap: null,
    play_format: null,
    play_format_custom: null,
    target_distance_min: null,
    target_distance_max: null,
    division_courts: [{ court_no: 2 }, { court_no: 1 }],
    division_days: divisionDays,
  });

  it('lists a day with two windows once and orders windows by day then window_no', () => {
    expect(
      divisionFromRow(
        row([
          { event_day_id: 'day-2', start_minute: null, end_minute: null, window_no: 1 },
          { event_day_id: 'day-1', start_minute: 780, end_minute: 900, window_no: 2 },
          { event_day_id: 'day-1', start_minute: 480, end_minute: 600, window_no: 1 },
        ]),
        indexByDayId,
      ),
    ).toEqual({
      id: 'division-1',
      divisionOrder: 1,
      name: '公開組',
      details: { teamCap: null, playFormat: null, playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null },
      courtNos: [1, 2],
      dayIndexes: [0, 1],
      dayWindows: [
        { eventDayId: 'day-1', startMinute: 480, endMinute: 600 },
        { eventDayId: 'day-1', startMinute: 780, endMinute: 900 },
        { eventDayId: 'day-2', startMinute: null, endMinute: null },
      ],
    });
  });

  it('keeps a one-sided single window as stored and drops unknown days from the indexes', () => {
    expect(
      divisionFromRow(
        row([
          { event_day_id: 'day-gone', start_minute: 540, end_minute: 600, window_no: 1 },
          { event_day_id: 'day-1', start_minute: 600, end_minute: null, window_no: 1 },
        ]),
        indexByDayId,
      ),
    ).toMatchObject({
      dayIndexes: [0],
      dayWindows: [
        { eventDayId: 'day-1', startMinute: 600, endMinute: null },
        { eventDayId: 'day-gone', startMinute: 540, endMinute: 600 },
      ],
    });
  });

  it('maps the rules details and drops custom text unless the format is custom', () => {
    expect(
      divisionFromRow(
        { ...row([]), team_cap: 16, play_format: 'custom', play_format_custom: '混合 3 對 3', target_distance_min: 6, target_distance_max: 10 },
        indexByDayId,
      ).details,
    ).toEqual({ teamCap: 16, playFormat: 'custom', playFormatCustom: '混合 3 對 3', targetDistanceMin: 6, targetDistanceMax: 10 });
    expect(
      divisionFromRow({ ...row([]), play_format: 'singles', play_format_custom: 'x' }, indexByDayId).details,
    ).toMatchObject({ playFormat: null, playFormatCustom: null });
  });

  it('selects window_no from division_days', async () => {
    const order = vi.fn().mockResolvedValue({ data: [], error: null });
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order };
    vi.mocked(createClient).mockResolvedValue({ from: vi.fn(() => query) } as never);

    await expect(listDivisions('t', [])).resolves.toEqual([]);
    expect(query.select).toHaveBeenCalledWith(
      expect.stringContaining('division_days(event_day_id, start_minute, end_minute, window_no)'),
    );
    expect(query.select).toHaveBeenCalledWith(
      expect.stringContaining('team_cap, play_format, play_format_custom, target_distance_min, target_distance_max'),
    );
  });
});

describe('updateDivisionDetails', () => {
  const details = { teamCap: 16, playFormat: 'custom' as const, playFormatCustom: '混合 3 對 3', targetDistanceMin: 6, targetDistanceMax: 10 };

  function mockClient(result: { data: unknown; error: unknown }, owned = true) {
    const owner = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: owned ? { id: 't' } : null, error: null }),
    };
    const write = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue(result),
    };
    vi.mocked(createClient).mockResolvedValue({
      from: vi.fn((table: string) => (table === 'tournaments' ? owner : write)),
    } as never);
    return { owner, write };
  }

  it('writes the five named columns, scoped by id and tournament_id', async () => {
    const { write } = mockClient({ data: { id: 'd' }, error: null });

    await expect(updateDivisionDetails('t', 'u', 'd', details)).resolves.toEqual({ ok: true });
    expect(write.update).toHaveBeenCalledWith({
      team_cap: 16,
      play_format: 'custom',
      play_format_custom: '混合 3 對 3',
      target_distance_min: 6,
      target_distance_max: 10,
    });
    expect(write.eq).toHaveBeenCalledWith('id', 'd');
    expect(write.eq).toHaveBeenCalledWith('tournament_id', 't');
  });

  it('never sends custom text for a non-custom format', async () => {
    const { write } = mockClient({ data: { id: 'd' }, error: null });

    await updateDivisionDetails('t', 'u', 'd', { ...details, playFormat: 'doubles' });
    expect(write.update).toHaveBeenCalledWith(expect.objectContaining({ play_format: 'doubles', play_format_custom: null }));
  });

  it('refuses without writing when the user does not own the tournament', async () => {
    const { write } = mockClient({ data: { id: 'd' }, error: null }, false);

    await expect(updateDivisionDetails('t', 'u', 'd', details)).resolves.toMatchObject({ ok: false });
    expect(write.update).not.toHaveBeenCalled();
  });

  it('fails when no row matched or the database refused', async () => {
    mockClient({ data: null, error: null });
    await expect(updateDivisionDetails('t', 'u', 'd', details)).resolves.toMatchObject({ ok: false });

    mockClient({ data: null, error: { code: '23514', message: 'check' } });
    await expect(updateDivisionDetails('t', 'u', 'd', details)).resolves.toMatchObject({ ok: false });
  });
});

describe('replaceDivisionResourcesAtomically with several windows', () => {
  it('sends every window of a day to the RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { ok: true, revision: 5, court_count: 1, day_count: 1, cleared_match_count: 3 },
      error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(
      replaceDivisionResourcesAtomically('t', 'division-1', 4, ['court-1'], [
        { eventDayId: 'day-1', startMinute: 780, endMinute: 900 },
        { eventDayId: 'day-1', startMinute: 480, endMinute: 600 },
      ]),
    ).resolves.toEqual({ ok: true, revision: 5, courtCount: 1, dayCount: 1, clearedMatchCount: 3 });
    expect(rpc).toHaveBeenCalledWith('replace_division_resources', {
      p_tournament_id: 't',
      p_division_id: 'division-1',
      p_expected_revision: 4,
      p_court_ids: ['court-1'],
      p_day_windows: [
        { event_day_id: 'day-1', start_minute: 780, end_minute: 900 },
        { event_day_id: 'day-1', start_minute: 480, end_minute: 600 },
      ],
    });
  });

  it.each([
    [
      'touching windows',
      [
        { eventDayId: 'day-1', startMinute: 480, endMinute: 600 },
        { eventDayId: 'day-1', startMinute: 600, endMinute: 700 },
      ],
      '時段 1、2 相接，請合併成一段。',
    ],
    [
      'a whole day next to a window',
      [
        { eventDayId: 'day-1', startMinute: null, endMinute: null },
        { eventDayId: 'day-1', startMinute: 600, endMinute: 700 },
      ],
      '「整天」與指定時段不得同時使用，請移除空白的時段。',
    ],
    [
      'five windows',
      [0, 1, 2, 3, 4].map((index) => ({ eventDayId: 'day-1', startMinute: 480 + index * 60, endMinute: 510 + index * 60 })),
      '每個比賽日最多指定 4 段時段。',
    ],
  ])('stops %s before the RPC with a readable message', async (_label, windows, error) => {
    const rpc = vi.fn();
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(replaceDivisionResourcesAtomically('t', 'division-1', 4, ['court-1'], windows)).resolves.toEqual({
      ok: false,
      error,
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('readDivisionResourceResponse', () => {
  it('accepts exact success and maps stale revisions', () => {
    expect(
      readDivisionResourceResponse({
        ok: true,
        revision: 9,
        court_count: 3,
        day_count: 2,
        cleared_match_count: 7,
      }),
    ).toEqual({
      ok: true,
      revision: 9,
      courtCount: 3,
      dayCount: 2,
      clearedMatchCount: 7,
    });

    expect(readDivisionResourceResponse({ ok: false, code: 'stale_revision' })).toEqual({
      ok: false,
      error: '資料剛被其他分頁更新，請重新整理後再試。',
      conflict: true,
    });
  });

  it('maps playing and scored schedule blocks to stable operator messages', () => {
    expect(readDivisionResourceResponse({ ok: false, code: 'playing_matches' })).toEqual({
      ok: false,
      error: '目前有比賽正在進行，無法修改組別資源。',
      locked: true,
    });
    expect(readDivisionResourceResponse({ ok: false, code: 'scored_schedule_exists' })).toEqual({
      ok: false,
      error: '賽程已有比分或已完成的比賽，無法修改組別資源。',
      locked: true,
    });
  });

  it('fails closed on unknown or extra response fields', () => {
    expect(readDivisionResourceResponse({ ok: false, code: 'unexpected' })).toEqual({
      ok: false,
      error: '無法儲存，請稍後再試。',
      outcomeUnknown: true,
    });
    expect(
      readDivisionResourceResponse({
        ok: true,
        revision: 9,
        court_count: 3,
        day_count: 2,
        cleared_match_count: 0,
        extra: true,
      }),
    ).toEqual({ ok: false, error: '無法儲存，請稍後再試。', outcomeUnknown: true });
  });
});

describe('atomic resource-management wire payloads', () => {
  it('maps app camelCase breaks to the strict snake_case RPC wire schema', () => {
    expect(
      buildEventDayBreakPayload([
        { startMinute: 720, durationMinutes: 45, label: '午休' },
      ]),
    ).toEqual([{ start_minute: 720, duration_minutes: 45, label: '午休' }]);
  });

  it('calls edit_event_day_v2 with exact arguments and snake_case breaks', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { ok: true, revision: 4, cleared_match_count: 0 },
      error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(
      editEventDayAtomically('t-1', 'day-1', 3, {
        date: '2026-12-20', startMinute: 540,
        endMinute: 1080,
        breaks: [{ startMinute: 720, durationMinutes: 30, label: '午休' }],
      }),
    ).resolves.toEqual({ ok: true, revision: 4, clearedMatchCount: 0 });
    expect(rpc).toHaveBeenCalledWith('edit_event_day_v2', {
      p_tournament_id: 't-1',
      p_event_day_id: 'day-1',
      p_expected_revision: 3,
      p_day_date: '2026-12-20',
      p_start_minute: 540,
      p_end_minute: 1080,
      p_breaks: [{ start_minute: 720, duration_minutes: 30, label: '午休' }],
    });
  });

  it('calls each destructive/reorder RPC with the exact CAS arguments', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: { ok: true, revision: 8, cleared_match_count: 2, deleted_day_order: 3 }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, revision: 9, cleared_match_count: 0, deleted_court_no: 2 }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, revision: 10, cleared_match_count: 1, new_order: 4 }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, revision: 11, deleted_order: 3, deleted_team_count: 4, deleted_stage_count: 2, deleted_match_count: 6 }, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await deleteEventDayAtomically('t', 'day', 7);
    await deleteCourtAtomically('t', 'court', 8);
    await reorderDivisionAtomically('t', 'division', 9, 'down');
    await deleteDivisionAtomically('t', 'division', 10, '公開組');

    expect(rpc.mock.calls).toEqual([
      ['delete_event_day_v1', { p_tournament_id: 't', p_event_day_id: 'day', p_expected_revision: 7 }],
      ['delete_court', { p_tournament_id: 't', p_court_id: 'court', p_expected_revision: 8 }],
      ['reorder_division', { p_tournament_id: 't', p_division_id: 'division', p_expected_revision: 9, p_direction: 'down' }],
      ['delete_division', { p_tournament_id: 't', p_division_id: 'division', p_expected_revision: 10, p_confirmation_name: '公開組' }],
    ]);
  });
});

describe('strict atomic resource-management response parsing', () => {
  it('accepts every exact success shape', () => {
    expect(readEventDayEditResponse({ ok: true, revision: 5, cleared_match_count: 0 })).toEqual({
      ok: true, revision: 5, clearedMatchCount: 0,
    });
    expect(readDeleteEventDayResponse({ ok: true, revision: 6, cleared_match_count: 3, deleted_day_order: 2 })).toEqual({
      ok: true, revision: 6, clearedMatchCount: 3, deletedDayOrder: 2,
    });
    expect(readDeleteCourtResponse({ ok: true, revision: 7, cleared_match_count: 1, deleted_court_no: 4 })).toEqual({
      ok: true, revision: 7, clearedMatchCount: 1, deletedCourtNo: 4,
    });
    expect(readReorderDivisionResponse({ ok: true, revision: 8, cleared_match_count: 2, new_order: 9 })).toEqual({
      ok: true, revision: 8, clearedMatchCount: 2, newOrder: 9,
    });
    expect(readDeleteDivisionResponse({
      ok: true, revision: 9, deleted_order: 3, deleted_team_count: 12,
      deleted_stage_count: 2, deleted_match_count: 20,
    })).toEqual({
      ok: true, revision: 9, deletedOrder: 3, deletedTeamCount: 12,
      deletedStageCount: 2, deletedMatchCount: 20,
    });
  });

  it('maps operation no-op/boundary and safety errors to stable messages', () => {
    expect(readEventDayEditResponse({ ok: true, revision: 12, cleared_match_count: 0 })).toEqual({
      ok: true, revision: 12, clearedMatchCount: 0,
    });
    expect(readEventDayEditResponse({ ok: false, code: 'division_window_conflict' })).toEqual({
      ok: false, error: '組別的比賽時段超出新的場館時間，請先調整組別時段。',
    });
    expect(readEventDayEditResponse({ ok: false, code: 'stale_revision' })).toEqual({
      ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。', conflict: true,
    });
    expect(readDeleteEventDayResponse({ ok: false, code: 'day_order_mismatch' })).toEqual({
      ok: false, error: '既有比賽日的順序與日期不一致，請重新整理後檢查設定。',
    });
    expect(readReorderDivisionResponse({ ok: false, code: 'order_boundary' })).toEqual({
      ok: false, error: '組別已在這個方向的最外側。',
    });
    expect(readDeleteDivisionResponse({ ok: false, code: 'confirmation_mismatch' })).toEqual({
      ok: false, error: '確認名稱與目前的組別名稱不一致。',
    });
    expect(readDeleteDivisionResponse({ ok: false, code: 'playing_matches' })).toEqual({
      ok: false, error: '這個組別目前有比賽正在進行，無法刪除。',
    });
  });

  it('fails closed on unknown codes, SQL-like values, extra keys, and unsafe counts', () => {
    const generic = { ok: false, error: '無法儲存，請稍後再試。' };
    expect(readDeleteCourtResponse({ ok: false, code: '23505' })).toEqual(generic);
    expect(readDeleteDivisionResponse({ ok: false, code: 'not_owner' })).toEqual(generic);
    expect(readEventDayEditResponse({ ok: false, code: 'future_code' })).toEqual(generic);
    expect(readDeleteEventDayResponse({ ok: false, code: 'day_order_mismatch', detail: 'x' })).toEqual(generic);
    expect(readReorderDivisionResponse({ ok: true, revision: 2, cleared_match_count: 0, new_order: 1, extra: true })).toEqual(generic);
    expect(readDeleteDivisionResponse({
      ok: true, revision: 2, deleted_order: 1, deleted_team_count: -1,
      deleted_stage_count: 0, deleted_match_count: 0,
    })).toEqual(generic);
  });
});

describe('copyDivisionAtomically (S06 DIV2)', () => {
  const GENERIC = '無法儲存，請稍後再試。';
  const DIVISION_CONFLICT = '組別名稱或順序剛被其他分頁使用，請重新整理後再試。';
  const CREATED_ID = '55555555-5555-4555-8555-555555555555';
  const success = { ok: true, revision: 8, division_id: CREATED_ID, division_order: 4, name: '公開組 複本' };

  it('calls copy_division_v1 with exactly the three CAS arguments and maps the five-key success', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: success, error: null });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(copyDivisionAtomically('t', 'source', 7)).resolves.toEqual({
      ok: true, revision: 8, divisionId: CREATED_ID, divisionOrder: 4, name: '公開組 複本',
    });
    expect(rpc.mock.calls).toEqual([
      ['copy_division_v1', { p_tournament_id: 't', p_source_division_id: 'source', p_expected_revision: 7 }],
    ]);
  });

  it('refuses an unsafe expected revision without calling the RPC', async () => {
    const rpc = vi.fn();
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(copyDivisionAtomically('t', 'source', -1)).resolves.toEqual({ ok: false, error: GENERIC });
    await expect(copyDivisionAtomically('t', 'source', 1.5)).resolves.toEqual({ ok: false, error: GENERIC });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('accepts only the exact five success keys with sane values', () => {
    expect(readCopyDivisionResponse(success)).toMatchObject({ ok: true, divisionId: CREATED_ID });
    expect(readCopyDivisionResponse({ ...success, extra: 1 })).toEqual({ ok: false, error: GENERIC });
    const missingName: Record<string, unknown> = { ...success };
    delete missingName.name;
    expect(readCopyDivisionResponse(missingName)).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ...success, team_count: 0 })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ...success, revision: -1 })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ...success, division_order: 0 })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ...success, division_id: 'not-a-uuid' })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ...success, name: '  ' })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse(null)).toEqual({ ok: false, error: GENERIC });
  });

  it('maps name_exhausted, division_conflict and stale_revision, and fails closed on others', () => {
    expect(readCopyDivisionResponse({ ok: false, code: 'name_exhausted' })).toEqual({
      ok: false, error: '複本名稱已用完，請先修改幾個複本的名稱後再試。',
    });
    expect(readCopyDivisionResponse({ ok: false, code: 'division_conflict' })).toEqual({ ok: false, error: DIVISION_CONFLICT });
    expect(readCopyDivisionResponse({ ok: false, code: 'stale_revision' })).toEqual({
      ok: false, error: '資料剛被其他分頁更新，請重新整理後再試。',
    });
    expect(readCopyDivisionResponse({ ok: false, code: 'not_owner' })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ok: false, code: 'invalid_payload' })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ok: false, code: '23505' })).toEqual({ ok: false, error: GENERIC });
    expect(readCopyDivisionResponse({ ok: false, code: 'name_exhausted', detail: 'x' })).toEqual({ ok: false, error: GENERIC });
  });

  it('maps a raw 23505 to DIVISION_CONFLICT_ERROR and 55000 through databaseWriteError', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "divisions_tournament_id_name_key"' } })
      .mockResolvedValueOnce({ data: null, error: { code: '55000', message: 'tournament_published' } })
      .mockResolvedValueOnce({ data: null, error: { code: '55000', message: 'something else' } })
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied' } });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);

    await expect(copyDivisionAtomically('t', 'source', 7)).resolves.toEqual({ ok: false, error: DIVISION_CONFLICT });
    await expect(copyDivisionAtomically('t', 'source', 7)).resolves.toEqual({
      ok: false, error: '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。',
    });
    await expect(copyDivisionAtomically('t', 'source', 7)).resolves.toEqual({ ok: false, error: GENERIC });
    await expect(copyDivisionAtomically('t', 'source', 7)).resolves.toEqual({ ok: false, error: GENERIC });
  });
});

describe('F2b allocation RPC failure markers', () => {
  it.each([
    ['transport', { code: '08006', message: 'connection lost' }, 'outcomeUnknown', '無法儲存，請稍後再試。'],
    ['publication lock', { code: '55000', message: 'tournament_published' }, 'locked',
      '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。'],
    ['unrecognized 55000', { code: '55000', message: 'other' }, 'outcomeUnknown', '無法儲存，請稍後再試。'],
  ] as const)('classifies the wire response for %s', async (_name, error, marker, message) => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error });
    vi.mocked(createClient).mockResolvedValue({ rpc } as never);
    await expect(replaceDivisionResourcesAtomically('t', 'd', 5, ['c1'], [])).resolves.toEqual({
      ok: false, error: message, [marker]: true,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('marks an incomplete success response unknown', () => {
    expect(readDivisionResourceResponse({ ok: true, court_count: 1, day_count: 0, cleared_match_count: 0 }))
      .toEqual({ ok: false, error: '無法儲存，請稍後再試。', outcomeUnknown: true });
  });
});
