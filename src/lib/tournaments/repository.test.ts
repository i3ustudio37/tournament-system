import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { createClient } from '@/lib/supabase/server';
import {
  cancelTournamentAtomically,
  publishTournamentAtomically,
  readCancelTournamentResponse,
  readPublishTournamentResponse,
} from './repository';

const publishedAt = '2026-09-25T03:00:00.000Z';

function installRpcResponse(data: unknown, error: { code: string; message: string } | null = null) {
  const rpc = vi.fn().mockResolvedValue({ data, error });
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
  return rpc;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('readPublishTournamentResponse', () => {
  it('accepts the exact success shape and the next revision', () => {
    expect(
      readPublishTournamentResponse(
        { version: 1, ok: true, revision: 8, publishedAt },
        7,
      ),
    ).toEqual({ ok: true, revision: 8, publishedAt });
  });

  it('accepts only the published failure codes with the exact failure shape', () => {
    const codes = [
      'not_found',
      'stale_revision',
      'already_published',
      'no_schedule',
      'unplaced_matches',
      'court_time_clash',
      'invalid_transaction_state',
    ] as const;

    for (const code of codes) {
      expect(readPublishTournamentResponse({ version: 1, ok: false, code }, 7)).toEqual({
        ok: false,
        code,
      });
    }
  });

  it('fails closed on unknown codes, extra or missing keys, wrong types, and a non-next revision', () => {
    const invalidResponses: unknown[] = [
      { version: 1, ok: false, code: 'future_code' },
      { version: 1, ok: false, code: 'not_found', detail: 'leak' },
      { version: 1, ok: false },
      { version: 1, ok: true, revision: 8, publishedAt, code: 'published' },
      { version: 1, ok: true, revision: 9, publishedAt },
      { version: 1, ok: true, revision: '8', publishedAt },
      { version: 1, ok: true, revision: 8, publishedAt: 'not-a-timestamp' },
      { version: 1, ok: true, revision: 8, publishedAt: '2026-09-25 03:00:00' },
      { version: 1, ok: true, revision: 8, publishedAt: '2026-02-30T03:00:00Z' },
      { version: 1, ok: true, revision: 8, publishedAt: '2025-02-29T03:00:00Z' },
      { version: 1, ok: true, revision: 8, publishedAt: '2026-09-25T24:00:00Z' },
      { version: 1, ok: true, revision: 8, publishedAt: '2026-09-25T03:00:00+24:00' },
      null,
      [],
    ];

    for (const response of invalidResponses) {
      expect(readPublishTournamentResponse(response, 7)).toEqual({ ok: false, code: 'unknown' });
    }
  });

  it('rejects an unsafe expected revision before trusting a response', () => {
    expect(
      readPublishTournamentResponse({ version: 1, ok: true, revision: 1, publishedAt }, -1),
    ).toEqual({ ok: false, code: 'unknown' });
    expect(
      readPublishTournamentResponse(
        { version: 1, ok: true, revision: Number.MAX_SAFE_INTEGER, publishedAt },
        Number.MAX_SAFE_INTEGER,
      ),
    ).toEqual({ ok: false, code: 'unknown' });
  });
});

describe('readCancelTournamentResponse', () => {
  it('accepts the exact success shape and rejects impossible counts', () => {
    expect(
      readCancelTournamentResponse(
        {
          version: 1,
          ok: true,
          revision: 8,
          clearedMatchCount: 5,
          scoredMatchCount: 2,
        },
        7,
      ),
    ).toEqual({
      ok: true,
      revision: 8,
      clearedMatchCount: 5,
      scoredMatchCount: 2,
    });

    for (const response of [
      { version: 1, ok: true, revision: 8, clearedMatchCount: -1, scoredMatchCount: 0 },
      { version: 1, ok: true, revision: 8, clearedMatchCount: 1, scoredMatchCount: 2 },
      { version: 1, ok: true, revision: 8, clearedMatchCount: 1.5, scoredMatchCount: 0 },
      { version: 1, ok: true, revision: 8, clearedMatchCount: 1, scoredMatchCount: 0, extra: true },
    ]) {
      expect(readCancelTournamentResponse(response, 7)).toEqual({ ok: false, code: 'unknown' });
    }
  });

  it('accepts only known failures with the exact failure shape', () => {
    for (const code of [
      'not_found',
      'stale_revision',
      'not_published',
      'confirm_mismatch',
      'invalid_transaction_state',
    ] as const) {
      expect(readCancelTournamentResponse({ version: 1, ok: false, code }, 7)).toEqual({
        ok: false,
        code,
      });
    }

    expect(
      readCancelTournamentResponse({ version: 1, ok: false, code: 'future_code' }, 7),
    ).toEqual({ ok: false, code: 'unknown' });
    expect(
      readCancelTournamentResponse(
        { version: 1, ok: false, code: 'not_published', revision: 8 },
        7,
      ),
    ).toEqual({ ok: false, code: 'unknown' });
  });
});

describe('lifecycle repository RPCs', () => {
  it('calls publish_tournament with the expected revision and parses its result', async () => {
    const rpc = installRpcResponse({ version: 1, ok: true, revision: 8, publishedAt });

    await expect(publishTournamentAtomically('tournament-1', 7)).resolves.toEqual({
      ok: true,
      revision: 8,
      publishedAt,
    });
    expect(rpc).toHaveBeenCalledWith('publish_tournament', {
      p_tournament_id: 'tournament-1',
      p_expected_revision: 7,
    });
  });

  it('calls cancel_tournament with the exact confirmation name and parses its result', async () => {
    const rpc = installRpcResponse({
      version: 1,
      ok: true,
      revision: 8,
      clearedMatchCount: 5,
      scoredMatchCount: 2,
    });

    await expect(cancelTournamentAtomically('tournament-1', 7, 'Open Cup')).resolves.toEqual({
      ok: true,
      revision: 8,
      clearedMatchCount: 5,
      scoredMatchCount: 2,
    });
    expect(rpc).toHaveBeenCalledWith('cancel_tournament', {
      p_tournament_id: 'tournament-1',
      p_expected_revision: 7,
      p_confirm_name: 'Open Cup',
    });
  });

  it('fails closed on transport errors and invalid revisions', async () => {
    const rpc = installRpcResponse(null, { code: '42501', message: 'permission denied' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(publishTournamentAtomically('tournament-1', 7)).resolves.toEqual({
      ok: false,
      code: 'unknown',
    });
    await expect(cancelTournamentAtomically('tournament-1', -1, 'Open Cup')).resolves.toEqual({
      ok: false,
      code: 'unknown',
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
  });
});
