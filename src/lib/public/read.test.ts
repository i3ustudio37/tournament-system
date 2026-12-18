import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
// #54 F1: public reads use the cookieless anon client; the cookie client must
// stay unused (it would read and re-write the caller's session cookies).
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/supabase/public', () => ({ createPublicClient: vi.fn() }));

import { PUBLIC_TOURNAMENT_COLUMNS } from '@/lib/supabase/database.types';
import { createPublicClient } from '@/lib/supabase/public';
import { createClient } from '@/lib/supabase/server';
import { getPublicTournament, readPublicBoard } from './read';
import { publicTournamentV1Response } from './api-v1';

const TOURNAMENT_RPC = 'get_public_tournament_v1';
const BOARD_RPC = 'get_public_board_v1';

/** What `get_public_board_v1` returns for a public tournament with no children. */
const EMPTY_BOARD = {
  teams: [], stages: [], stage_entries: [], matches: [], divisions: [], event_days: [], courts: [],
  tie_resolutions: [], advancement_overrides: [], award_settings: [],
};

/** An anon client whose only tournament read is the M16a RPC (`.rpc(...).maybeSingle()`). */
function rpcOnlyClient(result: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  const rpc = vi.fn().mockReturnValue({ maybeSingle });
  const from = vi.fn();
  vi.mocked(createPublicClient).mockReturnValue({ rpc, from } as never);
  return { rpc, from, maybeSingle };
}

describe('getPublicTournament publication boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('treats an unpublished or missing slug as the same null result', async () => {
    const { rpc, from, maybeSingle } = rpcOnlyClient({ data: null, error: null });

    await expect(getPublicTournament('spring-cup-abc234')).resolves.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    // #173 A1-2: one exact code through the RPC; the table is never selected.
    expect(rpc.mock.calls).toEqual([[TOURNAMENT_RPC, { p_slug: 'spring-cup-abc234' }]]);
    expect(from).not.toHaveBeenCalled();
    expect(maybeSingle).toHaveBeenCalledOnce();
  });

  it('maps the RPC row (the shared anon column list, including units and never owner_id)', async () => {
    const { from } = rpcOnlyClient({
      data: {
        id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234',
        is_public: true, created_at: '2026-10-06T00:00:00Z',
        units: { sponsor: ['E 公司'], supervisor: ['雲月運動推廣處'] },
      },
      error: null,
    });

    const tournament = await getPublicTournament('spring-cup-abc234');

    expect(from).not.toHaveBeenCalled();
    expect(tournament).toEqual({
      id: 't1', name: '春季盃', venue: null, publicSlug: 'spring-cup-abc234',
      units: { supervisor: ['雲月運動推廣處'], sponsor: ['E 公司'] },
    });
    expect(PUBLIC_TOURNAMENT_COLUMNS.split(', ')).toContain('units');
    expect(PUBLIC_TOURNAMENT_COLUMNS).not.toMatch(/owner_id|published_at|schedule_revision|listed_in_directory/);
    expect(Object.keys(tournament?.units ?? {})).toEqual(['supervisor', 'sponsor']);
  });

  it('throws (never a quiet null) when the RPC fails', async () => {
    rpcOnlyClient({ data: null, error: { code: '42501', message: 'permission denied' } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(getPublicTournament('spring-cup-abc234')).rejects.toThrow('無法載入賽事資料。');
      expect(log).toHaveBeenCalledWith('[public] tournament lookup failed:', '42501', 'permission denied');
    } finally { log.mockRestore(); }
  });

  it('rejects an impossible slug before making a database request', async () => {
    await expect(getPublicTournament('../private')).resolves.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(createPublicClient).not.toHaveBeenCalled();
  });
});

/**
 * A PostgREST-shaped fake: every builder method chains, awaiting resolves to
 * `rows[table]`. `rows.tournaments` is what the M16a RPC returns (its first
 * row, or no row); `board` is what the M18a board RPC answers (`{ data }` or
 * `{ error }`, default an empty board); every other RPC goes to `otherRpc`
 * (announcements).
 */
function fakeAnonClient(
  rows: Record<string, unknown[]>,
  board: { data: unknown; error: unknown } = { data: EMPTY_BOARD, error: null },
) {
  const tables: string[] = [];
  const rpcs: string[] = [];
  const from = vi.fn((table: string) => {
    tables.push(table);
    const result = { data: rows[table] ?? [], error: null };
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'order', 'range']) builder[method] = () => builder;
    builder.maybeSingle = async () => ({ data: (rows[table] ?? [])[0] ?? null, error: null });
    builder.then = (resolve: (value: typeof result) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject);
    return builder;
  });
  const announcementSignals: AbortSignal[] = [];
  const otherRpc = vi.fn().mockResolvedValue({ data: [], error: null });
  const rpc = vi.fn((name: string, args: unknown) => {
    rpcs.push(name);
    if (name === TOURNAMENT_RPC) {
      return { maybeSingle: async () => ({ data: (rows.tournaments ?? [])[0] ?? null, error: null }) };
    }
    if (name === BOARD_RPC) return boardRpc(name, args);
    const result = otherRpc(name, args);
    return { then: result.then.bind(result), abortSignal: (signal: AbortSignal) => {
      announcementSignals.push(signal);
      return result;
    } };
  });
  const boardRpc = vi.fn().mockResolvedValue(board);
  return { client: { from, rpc }, announcementSignals, otherRpc, boardRpc, tables, rpcs };
}

describe('readPublicBoard reads every part as anon (#54 F1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hands one cookieless client to the tournament, board and announcement RPCs and selects no table (issue 181)', async () => {
    const { client, tables, rpcs } = fakeAnonClient({
      tournaments: [{
        id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234',
        is_public: true, created_at: '2026-10-06T00:00:00Z', units: null,
      }],
    });
    vi.mocked(createPublicClient).mockReturnValue(client as never);

    const board = await readPublicBoard('spring-cup-abc234');

    expect(board?.tournament.name).toBe('春季盃');
    expect(createPublicClient).toHaveBeenCalledOnce();
    // The cookie client is never constructed, so no request cookie is read or written.
    expect(createClient).not.toHaveBeenCalled();
    // #173: the tournament comes from the RPC; `tournaments` is never selected.
    expect(rpcs[0]).toBe(TOURNAMENT_RPC);
    expect(client.rpc).toHaveBeenCalledWith(TOURNAMENT_RPC, { p_slug: 'spring-cup-abc234' });
    // #181: every child array comes from the exact-code board RPC; no table is selected.
    expect(client.rpc).toHaveBeenCalledWith(BOARD_RPC, { p_slug: 'spring-cup-abc234' });
    expect([...rpcs].sort()).toEqual([TOURNAMENT_RPC, BOARD_RPC, 'public_announcements_v1'].sort());
    expect(tables).toEqual([]);
  });

  it('returns null for an unpublished slug without reading the children', async () => {
    const { client, tables, rpcs } = fakeAnonClient({});
    vi.mocked(createPublicClient).mockReturnValue(client as never);

    await expect(readPublicBoard('spring-cup-abc234')).resolves.toBeNull();
    expect(tables).toEqual([]);
    expect(rpcs).toEqual([TOURNAMENT_RPC]);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('returns null (the 404 path) when the board RPC answers null after the tournament read', async () => {
    // Unpublished between the two calls: the board RPC applies the same
    // `is_public` predicate and answers null; that is a miss, not an error.
    const { client, tables } = fakeAnonClient(
      { tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }] },
      { data: null, error: null },
    );
    vi.mocked(createPublicClient).mockReturnValue(client as never);

    await expect(readPublicBoard('spring-cup-abc234')).resolves.toBeNull();
    expect(client.rpc).toHaveBeenCalledWith(BOARD_RPC, { p_slug: 'spring-cup-abc234' });
    expect(tables).toEqual([]);
  });

  it.each([
    ['a database error', { data: null, error: { code: '42501', message: 'permission denied' } }],
    ['a non-object answer', { data: [], error: null }],
    ['a missing array key', { data: { ...EMPTY_BOARD, courts: undefined }, error: null }],
    ['a non-array key', { data: { ...EMPTY_BOARD, teams: {} }, error: null }],
  ])('throws (never a quiet null or partial board) on %s from the board RPC', async (_label, answer) => {
    const { client } = fakeAnonClient(
      { tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }] },
      answer,
    );
    vi.mocked(createPublicClient).mockReturnValue(client as never);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(readPublicBoard('spring-cup-abc234')).rejects.toThrow('無法載入賽事資料。');
    } finally { log.mockRestore(); }
  });

  it('maps the board RPC rows into the board the page renders', async () => {
    // The board RPC's arrays (already in the readers' order) map to exactly
    // this board. Since M18c the RPC is the only path to these rows.
    const raw = {
      teams: [{
        id: 'tm1', division_id: 'd1', name: '甲隊', org: '甲校', seed: 1, team_no: 1,
        leader: '甲', manager: null, coach: null, member_1: 'a', member_2: null, member_3: null, member_4: null,
      }],
      stages: [{
        id: 's1', division_id: 'd1', stage_order: 1, name: '預賽', format: 'round_robin',
        config: { pointsToWin: 11 }, status: 'in_progress',
      }],
      stage_entries: [{ stage_id: 's1', team_id: 'tm1', group_no: 1, seed_in_stage: 1 }],
      matches: [{
        id: 'm1', stage_id: 's1', match_key: 'r1-g1-1', round_no: 1, group_no: 1, team_a_id: 'tm1',
        team_b_id: null, score_a: null, score_b: null, match_no: 1, court_no: 1,
        scheduled_at: '2026-11-03T01:00:00+00:00', actual_started_at: null, exact_time: false,
        conditional: false, status: 'scheduled',
      }],
      divisions: [{
        id: 'd1', division_order: 1, name: '公開組', team_cap: null, play_format: 'triples',
        play_format_custom: null, target_distance_min: null, target_distance_max: null,
        division_courts: [{ court_no: 2 }, { court_no: 1 }],
        division_days: [{ event_day_id: 'e1', start_minute: 540, end_minute: 720, window_no: 1 }],
      }],
      event_days: [{
        id: 'e1', day_date: '2026-11-03', day_order: 1, start_minute: 480, end_minute: 1020,
        breaks: [{ startMinute: 720, endMinute: 780 }],
      }],
      courts: [{ id: 'c1', court_no: 1, name: null }, { id: 'c2', court_no: 2, name: 'B' }],
      tie_resolutions: [{
        id: 'r1', stage_id: 's1', group_no: 1, scope: 'group', team_ids: ['tm1', 'tm2'],
        method: 'lot', created_at: '2026-11-03T02:00:00+00:00',
      }],
      advancement_overrides: [{
        stage_id: 's1', team_id: 'tm1', kind: 'withdrawn', replacement_team_id: 'tm2',
        created_at: '2026-11-03T03:00:00+00:00',
      }],
      award_settings: [{ division_id: 'd1', award_places: 3 }],
    };
    const tournaments = [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }];
    const viaRpc = fakeAnonClient({ tournaments }, { data: raw, error: null });
    vi.mocked(createPublicClient).mockReturnValue(viaRpc.client as never);
    const current = await readPublicBoard('spring-cup-abc234');

    expect(viaRpc.tables).toEqual([]);
    // Pinned from the last run that compared this result with the legacy
    // table reader (removed with M18c): both mapped these rows identically.
    expect({ ...current, readAt: null }).toEqual({
      tournament: { id: 't1', name: '春季盃', venue: null, publicSlug: 'spring-cup-abc234', units: {} },
      announcements: [],
      groupConfirmations: [],
      teams: [{
        id: 'tm1', divisionId: 'd1', name: '甲隊', org: '甲校', seed: 1, teamNo: 1,
        leader: '甲', manager: null, coach: null, member1: 'a', member2: null, member3: null, member4: null,
      }],
      stages: [{
        id: 's1', divisionId: 'd1', stageOrder: 1, name: '預賽', format: 'round_robin',
        config: {
          format: 'round_robin', pointsToWin: 11, time: { mode: 'open', bufferMinutes: 10, minutes: 45 },
          groupCount: 1, advanceCount: null,
        },
        status: 'in_progress',
      }],
      matches: [{
        id: 'm1', stageId: 's1', matchKey: 'r1-g1-1', roundNo: 1, groupNo: 1, teamAId: 'tm1',
        teamBId: null, scoreA: null, scoreB: null, matchNo: 1, courtNo: 1,
        scheduledAt: '2026-11-03T01:00:00+00:00', actualStartedAt: null, exactTime: false,
        conditional: false, status: 'scheduled',
      }],
      entries: [{ stageId: 's1', teamId: 'tm1', groupNo: 1, seedInStage: 1 }],
      tieResolutions: [{
        id: 'r1', stageId: 's1', groupNo: 1, scope: 'group', teamIds: ['tm1', 'tm2'],
        method: 'lot', note: null, createdAt: '2026-11-03T02:00:00+00:00',
      }],
      advancementOverrides: [{
        stageId: 's1', teamId: 'tm1', kind: 'withdrawn', replacementTeamId: 'tm2',
        createdAt: '2026-11-03T03:00:00+00:00',
      }],
      awardSettings: [{ divisionId: 'd1', awardPlaces: 3 }],
      schedule: {
        days: [{ id: 'e1', date: '2026-11-03', dayOrder: 1, startMinute: 480, endMinute: 1020, breaks: [] }],
        courts: [{ id: 'c1', courtNo: 1, name: null }, { id: 'c2', courtNo: 2, name: 'B' }],
        divisions: [{
          id: 'd1', divisionOrder: 1, name: '公開組',
          details: {
            teamCap: null, playFormat: 'triples', playFormatCustom: null,
            targetDistanceMin: null, targetDistanceMax: null,
          },
          courtNos: [1, 2],
          dayIndexes: [0],
          dayWindows: [{ eventDayId: 'e1', startMinute: 540, endMinute: 720 }],
        }],
      },
      readAt: null,
    });
  });

  it('rejects an impossible slug before constructing any client', async () => {
    await expect(readPublicBoard('../private')).resolves.toBeNull();
    expect(createPublicClient).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe('public API over the RPC read (issue 173, A1-2)', () => {
  beforeEach(() => vi.clearAllMocks());

  const read = async (slug: string) => ({ board: await readPublicBoard(slug), rules: null });

  /** Status, every header and the raw body bytes. */
  async function wire(response: Response) {
    return {
      status: response.status,
      headers: [...response.headers.entries()].sort(),
      body: Buffer.from(await response.arrayBuffer()).toString('hex'),
    };
  }

  it('answers 200 for an unlisted code: the RPC finds public tournaments by exact code, listed or not', async () => {
    // The RPC knows nothing of the directory: an unlisted public tournament is
    // simply its row. (pgTAP pins the database side: public_tournament_rpc_test.sql.)
    const { client } = fakeAnonClient({ tournaments: [{
      id: 't9', name: '未列入盃', venue: null, public_slug: 'unlisted-cup-k3m9px',
      is_public: true, created_at: '2026-10-06T00:00:00Z', units: {},
    }] });
    vi.mocked(createPublicClient).mockReturnValue(client as never);

    const response = await publicTournamentV1Response('unlisted-cup-k3m9px', read);

    expect(response.status).toBe(200);
    expect((await response.json()).tournament).toMatchObject({ name: '未列入盃', code: 'unlisted-cup-k3m9px' });
    expect(client.rpc).toHaveBeenCalledWith(TOURNAMENT_RPC, { p_slug: 'unlisted-cup-k3m9px' });
  });

  it('keeps the board-RPC-null 404 byte-identical to the invalid-code 404 (issue 181)', async () => {
    const invalid = await publicTournamentV1Response('ab_cdef', read);

    const { client } = fakeAnonClient(
      { tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }] },
      { data: null, error: null },
    );
    vi.mocked(createPublicClient).mockReturnValue(client as never);
    const boardMiss = await publicTournamentV1Response('spring-cup-abc234', read);
    expect(client.rpc).toHaveBeenCalledWith(BOARD_RPC, { p_slug: 'spring-cup-abc234' });

    const [a, b] = await Promise.all([wire(invalid), wire(boardMiss)]);
    expect(a.status).toBe(404);
    expect(b).toEqual(a);
  });

  it('keeps the invalid-code 404 byte-identical to the RPC-miss 404', async () => {
    const invalid = await publicTournamentV1Response('ab_cdef', read);
    expect(createPublicClient).not.toHaveBeenCalled();

    const { client } = fakeAnonClient({});
    vi.mocked(createPublicClient).mockReturnValue(client as never);
    const miss = await publicTournamentV1Response('no-such-event-zz9999', read);
    expect(client.rpc).toHaveBeenCalledWith(TOURNAMENT_RPC, { p_slug: 'no-such-event-zz9999' });

    const [a, b] = await Promise.all([wire(invalid), wire(miss)]);
    expect(a.status).toBe(404);
    expect(Buffer.from(a.body, 'hex').toString('utf8')).toBe('{"error":"not_found"}');
    expect(a.headers).toEqual([
      ['cache-control', 'no-store'],
      ['content-type', 'application/json; charset=utf-8'],
      ['x-contract-version', '1'],
    ]);
    expect(b).toEqual(a);
  });
});

describe('PUBLIC_TOURNAMENT_COLUMNS (#14)', () => {
  it('is unchanged: the rules are read only through get_public_rules_v1, never as tournament columns', () => {
    expect(PUBLIC_TOURNAMENT_COLUMNS).toBe('id, name, venue, public_slug, is_public, created_at, units');
  });
});

describe('announcement availability in board and API', () => {
  beforeEach(() => vi.clearAllMocks());
  function clientForPublishedBoard() {
    const fake = fakeAnonClient({ tournaments: [{
      id: 't1', name: '公告盃', venue: null, public_slug: 'spring-cup-abc234', units: {},
    }] });
    vi.mocked(createPublicClient).mockReturnValue(fake.client as never);
    return fake;
  }
  it.each(['error', 'reject'])('serves board and API without the key when the announcement read fails (%s)', async (mode) => {
    const { otherRpc } = clientForPublishedBoard();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      if (mode === 'error') otherRpc.mockResolvedValue({ data: null, error: { message: 'secret' } } as never);
      else otherRpc.mockRejectedValue(new Error('secret'));
      const board = await readPublicBoard('spring-cup-abc234');
      expect(board).not.toBeNull();
      expect(board).not.toHaveProperty('announcements');
      const response = await publicTournamentV1Response('spring-cup-abc234', async () => ({
        board: await readPublicBoard('spring-cup-abc234'), rules: null,
      }));
      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty('announcements');
      expect(log.mock.calls).toEqual([
        ['[public] announcements unavailable'], ['[public] announcements unavailable'],
      ]);
    } finally { log.mockRestore(); }
  });
  it('keeps the empty announcements array on successful reads through the API', async () => {
    const { otherRpc } = clientForPublishedBoard();
    const board = await readPublicBoard('spring-cup-abc234');
    expect(board).toHaveProperty('announcements', []);
    const response = await publicTournamentV1Response('spring-cup-abc234', async () => ({ board, rules: null }));
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty('announcements', []);
    expect(otherRpc).toHaveBeenCalledWith('public_announcements_v1', { p_tournament_id: 't1' });
  });
  it('does not read announcements until the publication guard passes', async () => {
    const { client, otherRpc } = fakeAnonClient({});
    vi.mocked(createPublicClient).mockReturnValue(client as never);
    expect(await readPublicBoard('spring-cup-abc234')).toBeNull();
    expect(otherRpc).not.toHaveBeenCalled();
  });
});

describe('readPublicBoard announcement deadline', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it('serves a complete board without announcements after 3000ms when announcement RPC hangs', async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, otherRpc, announcementSignals } = fakeAnonClient({
      tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }],
    });
    otherRpc.mockReturnValue(new Promise(() => {}));
    vi.mocked(createPublicClient).mockReturnValue(client as never);
    const settled = vi.fn();
    void readPublicBoard('spring-cup-abc234').then(settled);
    await vi.advanceTimersByTimeAsync(2999);
    expect(settled).not.toHaveBeenCalled();
    expect(announcementSignals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(announcementSignals[0].aborted).toBe(true);
    expect(settled).toHaveBeenCalledOnce();
    const board = settled.mock.calls[0][0];
    expect(board).toMatchObject({
      tournament: { id: 't1', name: '春季盃' },
      teams: [], stages: [], matches: [], entries: [], tieResolutions: [],
      advancementOverrides: [], awardSettings: [],
      schedule: { days: [], courts: [], divisions: [] },
      readAt: expect.any(String),
    });
    expect(board).not.toHaveProperty('announcements');
    expect(log).toHaveBeenCalledExactlyOnceWith('[public] announcements unavailable: timed out');
  });
  it('does not abort a fast announcement read after the deadline', async () => {
    vi.useFakeTimers();
    const { client, announcementSignals } = fakeAnonClient({
      tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }],
    });
    vi.mocked(createPublicClient).mockReturnValue(client as never);
    expect(await readPublicBoard('spring-cup-abc234')).toHaveProperty('announcements', []);
    await vi.advanceTimersByTimeAsync(3000);
    expect(announcementSignals[0].aborted).toBe(false);
  });

});

it.each([undefined, [], [
  { stage_id: 's', group_no: 0, ranking: [{ teamId: 'a', rank: 1 }], legacy: false, confirmed_at: 'now' },
  { stage_id: 's', group_no: 1, ranking: null, legacy: true, confirmed_at: 'then' },
]])('G2 reads optional group confirmations without a direct table read: %j', async records => {
  const data = { ...EMPTY_BOARD, ...(records === undefined ? {} : { group_confirmations: records }) };
  const { client, tables } = fakeAnonClient({ tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }] }, { data, error: null });
  vi.mocked(createPublicClient).mockReturnValue(client as never);
  const board = await readPublicBoard('spring-cup-abc234');
  expect(board?.groupConfirmations).toEqual((records ?? []).map(r => ({ stageId: r.stage_id, groupNo: r.group_no, ranking: r.ranking, legacy: r.legacy, confirmedAt: r.confirmed_at })));
  expect(tables).toEqual([]);
});

it.each([undefined, [], [{ stage_id: 's', group_no: 0, team_ids: ['b','a'], basis: [['a'],['b']] }]])('G4 reads optional manual rankings: %j', async records => {
  const data = { ...EMPTY_BOARD, ...(records === undefined ? {} : { group_manual_rankings: records }) };
  const { client, tables } = fakeAnonClient({ tournaments: [{ id: 't1', name: '春季盃', venue: null, public_slug: 'spring-cup-abc234', units: null }] }, { data, error: null });
  vi.mocked(createPublicClient).mockReturnValue(client as never);
  const board = await readPublicBoard('spring-cup-abc234');
  expect(board?.manualRankings ?? []).toEqual((records ?? []).map(r => ({ stageId: r.stage_id, groupNo: r.group_no, teamIds: r.team_ids, basis: r.basis })));
  expect(tables).toEqual([]);
});
