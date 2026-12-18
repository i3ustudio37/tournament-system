import { describe, expect, it } from 'vitest';

import {
  readDeleteTieResolutionResponse,
  readRecordTieResolutionResponse,
  readTieResolutionRow,
  tieResolutionsFor,
  TIE_RESOLUTION_ERRORS,
} from './tie-resolution-records';

const row = {
  id: 'r1',
  stage_id: 's1',
  group_no: 2,
  scope: 'group',
  team_ids: ['c', 'a', 'b'],
  method: 'playoff',
  note: '加賽 13：9',
  created_at: '2026-10-08T01:00:00+00:00',
};

describe('readTieResolutionRow', () => {
  it('reads a stored row', () => {
    expect(readTieResolutionRow(row)).toEqual({
      id: 'r1',
      stageId: 's1',
      groupNo: 2,
      scope: 'group',
      teamIds: ['c', 'a', 'b'],
      method: 'playoff',
      note: '加賽 13：9',
      createdAt: '2026-10-08T01:00:00+00:00',
    });
  });

  it('reads a public row without the note', () => {
    const { note, ...publicRow } = row;
    void note;
    expect(readTieResolutionRow(publicRow)?.note).toBeNull();
  });

  it.each([
    ['scope', { scope: 'tournament' }],
    ['method', { method: 'coin' }],
    ['group_no', { group_no: 0 }],
    ['one team', { team_ids: ['a'] }],
    ['nine teams', { team_ids: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] }],
    ['duplicates', { team_ids: ['a', 'a'] }],
    ['non-string ids', { team_ids: ['a', 1] }],
  ])('drops a row with a bad %s', (_label, change) => {
    expect(readTieResolutionRow({ ...row, ...change })).toBeNull();
  });
});

describe('tieResolutionsFor', () => {
  const records = [
    readTieResolutionRow(row)!,
    readTieResolutionRow({ ...row, id: 'r2', group_no: 1, team_ids: ['x', 'y'] })!,
    readTieResolutionRow({ ...row, id: 'r3', group_no: null, scope: 'cross_group', team_ids: ['a', 'x'], method: 'lot' })!,
  ];

  it('keeps only the table it is asked for', () => {
    expect(tieResolutionsFor(records, 's1', 'group', 2)).toEqual([
      { teamIds: ['c', 'a', 'b'], method: 'playoff' },
    ]);
    expect(tieResolutionsFor(records, 's1', 'cross_group', null)).toEqual([
      { teamIds: ['a', 'x'], method: 'lot' },
    ]);
    expect(tieResolutionsFor(records, 's2', 'group', 2)).toEqual([]);
  });
});

describe('RPC responses', () => {
  it('accepts an exact +1 success', () => {
    expect(readRecordTieResolutionResponse({ version: 1, ok: true, revision: 8, id: 'r1' }, 7))
      .toEqual({ ok: true, revision: 8, id: 'r1' });
    expect(readDeleteTieResolutionResponse({ version: 1, ok: true, revision: 8 }, 7))
      .toEqual({ ok: true, revision: 8 });
  });

  it('fails closed on a wrong revision, extra keys or an unknown code', () => {
    expect(readRecordTieResolutionResponse({ version: 1, ok: true, revision: 9, id: 'r1' }, 7).ok).toBe(false);
    expect(readRecordTieResolutionResponse({ version: 1, ok: true, revision: 8, id: 'r1', x: 1 }, 7))
      .toEqual({ ok: false, code: 'unknown' });
    expect(readRecordTieResolutionResponse({ version: 1, ok: false, code: 'nope' }, 7))
      .toEqual({ ok: false, code: 'unknown' });
    expect(readDeleteTieResolutionResponse({ version: 2, ok: true, revision: 8 }, 7))
      .toEqual({ ok: false, code: 'unknown' });
  });

  it('maps known refusal codes', () => {
    expect(readRecordTieResolutionResponse({ version: 1, ok: false, code: 'stage_incomplete' }, 7))
      .toEqual({ ok: false, code: 'stage_incomplete' });
    expect(readDeleteTieResolutionResponse({ version: 1, ok: false, code: 'not_found' }, 7))
      .toEqual({ ok: false, code: 'not_found' });
    expect(TIE_RESOLUTION_ERRORS.advancement_submitted).toContain('晉級已送出');
  });
});
