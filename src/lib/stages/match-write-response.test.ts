import { describe, expect, it } from 'vitest';

import { matchWriteError, readAdjustMatchWriteResponse, readMatchWriteResponse } from './match-write-response';
import {
  NOT_PUBLISHED_ERROR,
  TOURNAMENT_PUBLISHED_ERROR,
  publicationErrorFromDatabase,
  publicationErrorForCode,
} from '@/lib/tournaments/publication-errors';

describe('readMatchWriteResponse', () => {
  it('accepts exactly version 1 success with revision CAS +1', () => {
    expect(readMatchWriteResponse({ version: 1, ok: true, revision: 8 }, 7))
      .toEqual({ ok: true, revision: 8 });
    for (const raw of [
      { version: 2, ok: true, revision: 8 },
      { version: 1, ok: true, revision: 7 },
      { version: 1, ok: true, revision: 9 },
      { version: 1, ok: true, revision: '8' },
      { version: 1, ok: true, revision: 8, extra: true },
      { version: 1, ok: true },
      null,
    ]) {
      expect(readMatchWriteResponse(raw, 7)).toEqual({ ok: false, code: 'unknown' });
    }
    expect(readMatchWriteResponse({ version: 1, ok: true, revision: 1 }, Number.MAX_SAFE_INTEGER))
      .toEqual({ ok: false, code: 'unknown' });
  });

  it('accepts only exact known failure codes', () => {
    for (const code of ['stale_revision', 'stale_target', 'not_published', 'tournament_published', 'blocked_dependency']) {
      expect(readMatchWriteResponse({ version: 1, ok: false, code }, 7))
        .toEqual({ ok: false, code });
    }
    for (const raw of [
      { version: 1, ok: false, code: 'future_code' },
      { version: 1, ok: false, code: 'stale_revision', revision: 7 },
      { version: 1, ok: false, code: 42 },
      { version: 1, ok: false },
    ]) {
      expect(readMatchWriteResponse(raw, 7)).toEqual({ ok: false, code: 'unknown' });
    }
  });
});

it('accepts the closed court_busy reply only through adjust', () => {
  const busy = { version: 1, ok: false, code: 'court_busy' };
  expect(readAdjustMatchWriteResponse(busy, 7)).toEqual({ ok: false, code: 'court_busy' });
  expect(readMatchWriteResponse(busy, 7)).toEqual({ ok: false, code: 'unknown' });
  expect(readAdjustMatchWriteResponse({ ...busy, extra: true }, 7)).toEqual({ ok: false, code: 'unknown' });
  expect(readAdjustMatchWriteResponse({ ...busy, version: 2 }, 7)).toEqual({ ok: false, code: 'unknown' });
  expect(readAdjustMatchWriteResponse(busy, Number.MAX_SAFE_INTEGER)).toEqual({ ok: false, code: 'unknown' });
});

describe('publication and match write messages', () => {
  it('maps publication codes to their approved copy', () => {
    expect(publicationErrorForCode('tournament_published')).toBe(TOURNAMENT_PUBLISHED_ERROR);
    expect(publicationErrorForCode('not_published')).toBe(NOT_PUBLISHED_ERROR);
    expect(matchWriteError('tournament_published', 'adjust')).toBe(TOURNAMENT_PUBLISHED_ERROR);
    expect(matchWriteError('not_published', 'advance')).toBe(NOT_PUBLISHED_ERROR);
    expect(publicationErrorForCode('unknown')).toBeNull();
  });

  it('recognizes only the published setting lock database error', () => {
    expect(publicationErrorFromDatabase({ code: '55000', message: 'tournament_published' }))
      .toBe(TOURNAMENT_PUBLISHED_ERROR);
    expect(publicationErrorFromDatabase({ code: '55000', message: 'other failure' })).toBeNull();
    expect(publicationErrorFromDatabase({ code: 'P0001', message: 'tournament_published' })).toBeNull();
  });

  it('keeps CAS conflicts and unknown errors distinct', () => {
    expect(matchWriteError('stale_revision', 'adjust')).toContain('重新整理');
    expect(matchWriteError('stale_revision', 'advance')).toContain('重新整理');
    expect(matchWriteError('unknown', 'adjust')).toBe('儲存失敗，請稍後再試一次。');
  });
});
