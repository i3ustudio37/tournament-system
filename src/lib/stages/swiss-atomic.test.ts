import { describe, expect, it, vi } from 'vitest';
import type { TablesInsert } from '@/lib/supabase/database.types';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import {
  buildSwissRoundPayload,
  readSwissRoundWriteResponse,
  SWISS_ROUND_STALE_ERROR,
} from './repository';

const row: TablesInsert<'matches'> = {
  tournament_id: '11111111-1111-4111-8111-111111111111',
  division_id: '22222222-2222-4222-8222-222222222222',
  stage_id: '33333333-3333-4333-8333-333333333333',
  match_key: 'swiss:r2:m1',
  round_no: 2,
  group_no: null,
  team_a_id: '44444444-4444-4444-8444-444444444444',
  team_b_id: '55555555-5555-4555-8555-555555555555',
  court_no: 1,
  scheduled_at: '2026-09-25T02:00:00.000Z',
  exact_time: true,
  conditional: false,
  match_no: 8,
  score_a: 13,
  score_b: 7,
  status: 'done',
};

describe('Swiss atomic payload', () => {
  it('emits only the columns accepted by the Swiss RPC', () => {
    const payload = buildSwissRoundPayload([row]);

    expect(payload).toEqual([
      {
        tournament_id: row.tournament_id,
        division_id: row.division_id,
        stage_id: row.stage_id,
        match_key: row.match_key,
        round_no: row.round_no,
        group_no: null,
        team_a_id: row.team_a_id,
        team_b_id: row.team_b_id,
        court_no: row.court_no,
        scheduled_at: row.scheduled_at,
        exact_time: true,
        conditional: false,
        match_no: 8,
      },
    ]);
    expect(Object.keys(payload[0]).sort()).toEqual(
      [
        'tournament_id',
        'division_id',
        'stage_id',
        'match_key',
        'round_no',
        'group_no',
        'team_a_id',
        'team_b_id',
        'court_no',
        'scheduled_at',
        'exact_time',
        'conditional',
        'match_no',
      ].sort(),
    );
    expect(Object.keys(payload[0])).toEqual([
      'tournament_id',
      'division_id',
      'stage_id',
      'match_key',
      'round_no',
      'group_no',
      'team_a_id',
      'team_b_id',
      'court_no',
      'scheduled_at',
      'exact_time',
      'conditional',
      'match_no',
    ]);
    expect(payload[0]).not.toHaveProperty('score_a');
    expect(payload[0]).not.toHaveProperty('status');
  });
});

describe('readSwissRoundWriteResponse', () => {
  it('accepts only the exact success shape with revision +1 and positive safe count', () => {
    expect(
      readSwissRoundWriteResponse(
        { version: 1, ok: true, revision: 9, inserted: 4 },
        8,
      ),
    ).toEqual({ ok: true, revision: 9, inserted: 4 });

    for (const malformed of [
      { version: 1, ok: true, revision: 8, inserted: 4 },
      { version: 1, ok: true, revision: 9, inserted: 0 },
      { version: 1, ok: true, revision: 9, inserted: Number.MAX_SAFE_INTEGER + 1 },
      { version: 1, ok: true, revision: 9, inserted: 4, extra: true },
      { version: 1, ok: true, revision: 9 },
    ]) {
      expect(readSwissRoundWriteResponse(malformed, 8)).toEqual({
        ok: false,
        error: '儲存失敗，請稍後再試一次。',
      });
    }
  });

  it('maps stale revision to the Swiss-specific message and rejects unknown codes', () => {
    expect(
      readSwissRoundWriteResponse(
        { version: 1, ok: false, code: 'stale_revision' },
        8,
      ),
    ).toEqual({ ok: false, error: SWISS_ROUND_STALE_ERROR });
    expect(
      readSwissRoundWriteResponse(
        { version: 1, ok: false, code: 'future_code' },
        8,
      ),
    ).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
    expect(
      readSwissRoundWriteResponse(
        { version: 1, ok: false, code: 'stale_revision', detail: 'unexpected' },
        8,
      ),
    ).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
  });

  it('rejects unsafe expected revisions before accepting any response', () => {
    expect(
      readSwissRoundWriteResponse(
        { version: 1, ok: true, revision: Number.MAX_SAFE_INTEGER, inserted: 1 },
        Number.MAX_SAFE_INTEGER,
      ),
    ).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
  });
});
