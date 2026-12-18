import { describe, expect, it } from 'vitest';

import { parseTeamId, TEAM_INPUT_MESSAGES, validateTeamInput } from './manual';
import { EMPTY_TEAM_STAFF } from './staff';
import { MAX_NAME_LENGTH, MAX_ORG_LENGTH, MAX_SEED } from './types';

function input(over: Record<string, unknown> = {}) {
  return { name: '台北磐石', org: '', seed: '', ...over };
}

describe('validateTeamInput', () => {
  it('accepts a name on its own', () => {
    expect(validateTeamInput(input())).toEqual({
      ok: true,
      value: { name: '台北磐石', org: null, seed: null, ...EMPTY_TEAM_STAFF },
    });
  });

  it('trims the values it keeps', () => {
    const result = validateTeamInput(input({ name: '  台北磐石  ', org: '  協會 ' }));

    expect(result).toEqual({
      ok: true,
      value: { name: '台北磐石', org: '協會', seed: null, ...EMPTY_TEAM_STAFF },
    });
  });

  it('models a blank org as null rather than an empty string', () => {
    const result = validateTeamInput(input({ org: '   ' }));

    expect(result.ok && result.value.org).toBeNull();
  });

  it('rejects a missing name', () => {
    expect(validateTeamInput(input({ name: '   ' }))).toEqual({
      ok: false,
      error: TEAM_INPUT_MESSAGES.nameMissing,
    });
  });

  it('rejects a name past the column ceiling but accepts one at it', () => {
    expect(validateTeamInput(input({ name: 'a'.repeat(MAX_NAME_LENGTH) })).ok).toBe(true);
    expect(validateTeamInput(input({ name: 'a'.repeat(MAX_NAME_LENGTH + 1) }))).toEqual({
      ok: false,
      error: TEAM_INPUT_MESSAGES.nameTooLong,
    });
  });

  it('rejects an org past the column ceiling', () => {
    expect(validateTeamInput(input({ org: 'a'.repeat(MAX_ORG_LENGTH) })).ok).toBe(true);
    expect(validateTeamInput(input({ org: 'a'.repeat(MAX_ORG_LENGTH + 1) }))).toEqual({
      ok: false,
      error: TEAM_INPUT_MESSAGES.orgTooLong,
    });
  });

  it('accepts a whole positive seed', () => {
    const result = validateTeamInput(input({ seed: '7' }));

    expect(result.ok && result.value.seed).toBe(7);
  });

  it('treats a blank seed as unseeded', () => {
    const result = validateTeamInput(input({ seed: '  ' }));

    expect(result.ok && result.value.seed).toBeNull();
  });

  it.each(['0', '-1', '2.5', '第一', '1e3', '0x10', '+2', ' 3 4'])(
    'rejects the seed %j rather than silently dropping it',
    (seed) => {
      // The spreadsheet path downgrades a bad seed to a warning because the
      // alternative is blocking a 60-row upload. A form with one seed box in
      // front of the director is the opposite case.
      expect(validateTeamInput(input({ seed }))).toEqual({
        ok: false,
        error: TEAM_INPUT_MESSAGES.seedInvalid,
      });
    },
  );

  it('rejects a seed past the int4 ceiling', () => {
    expect(validateTeamInput(input({ seed: String(MAX_SEED) })).ok).toBe(true);
    expect(validateTeamInput(input({ seed: String(MAX_SEED + 1) })).ok).toBe(false);
  });

  it('treats a non-string field as absent', () => {
    // `FormData.get` yields `string | File | null`, and a hand-rolled request
    // can put anything there.
    expect(validateTeamInput(input({ name: null })).ok).toBe(false);
    expect(validateTeamInput(input({ org: 42 })).ok).toBe(true);
  });
});

describe('validateTeamInput — staff and member names', () => {
  it('keeps trimmed names, stores blanks as null and moves members forward', () => {
    const result = validateTeamInput(input({
      leader: ' 風杏君\u3000',
      manager: '',
      coach: '風藍君',
      member1: '\u200B',
      member2: '甲',
      member4: '乙',
    }));

    expect(result).toEqual({
      ok: true,
      value: {
        name: '台北磐石',
        org: null,
        seed: null,
        ...EMPTY_TEAM_STAFF,
        leader: '風杏君',
        coach: '風藍君',
        member1: '甲',
        member2: '乙',
      },
    });
  });

  it('treats a form without staff fields (null from FormData) as not stated', () => {
    const result = validateTeamInput(input({ leader: null, member1: null }));

    expect(result.ok && result.value.leader).toBeNull();
    expect(result.ok && result.value.member1).toBeNull();
  });

  it('rejects a name over 40 code points, naming the field', () => {
    expect(validateTeamInput(input({ member3: '王'.repeat(41) }))).toEqual({
      ok: false,
      error: '第 3 位隊員的姓名不可超過 40 個字。',
    });
    expect(validateTeamInput(input({ member3: '\u{20000}'.repeat(40) })).ok).toBe(true);
  });

  it('rejects control and bidi characters inside a name', () => {
    expect(validateTeamInput(input({ leader: '王\u202E領隊' }))).toEqual({
      ok: false,
      error: '領隊的姓名不可包含控制字元或文字方向控制字元。',
    });
  });
});

describe('parseTeamId', () => {
  it('accepts a uuid in either case', () => {
    expect(parseTeamId('11111111-2222-3333-4444-555555555555')).toBe(
      '11111111-2222-3333-4444-555555555555',
    );
    expect(parseTeamId('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE')).toBe(
      'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
    );
  });

  it.each(['', '   ', 'not-a-uuid', '11111111-2222-3333-4444', null, 7])(
    'rejects %j',
    (value) => {
      expect(parseTeamId(value)).toBeNull();
    },
  );
});
