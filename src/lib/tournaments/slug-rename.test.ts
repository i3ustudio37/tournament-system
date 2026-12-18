import { describe, expect, it } from 'vitest';

import { generateSlug } from './slug';
import {
  decideSlugSave,
  hasIllegalSlugCharacter,
  isValidCustomSlug,
  normalizeSlugInput,
  SLUG_ERROR_GENERIC,
  SLUG_ERROR_INVALID,
  SLUG_ERROR_RATE_LIMITED,
  SLUG_ERROR_TAKEN,
  SLUG_RULE_HINT,
  slugRenameOutcome,
} from './slug-rename';

describe('normalizeSlugInput', () => {
  it('lowers ASCII capitals as typed', () => {
    expect(normalizeSlugInput('Starfield-CUP-12')).toBe('starfield-cup-12');
  });

  it('leaves every other character visible for the error line', () => {
    expect(normalizeSlugInput('Star Field_１２ＡＢ')).toBe('star field_１２ＡＢ');
  });
});

describe('hasIllegalSlugCharacter', () => {
  it.each(['star field', 'star_field', 'ｓｔａｒ', '星芽盃', 'star.field'])('flags %s', (value) => {
    expect(hasIllegalSlugCharacter(value)).toBe(true);
  });

  it.each(['', 'star', '-star-', 'star--field'])('lets %s through to the full check', (value) => {
    expect(hasIllegalSlugCharacter(value)).toBe(false);
  });
});

describe('isValidCustomSlug (the RPC rule)', () => {
  it.each(['abcdef', 'a1-b2c', 'starfield-12', 'a'.repeat(64), '2026-autumn-open'])('accepts %s', (value) => {
    expect(isValidCustomSlug(value)).toBe(true);
  });

  it.each([
    ['------', 'hyphens only'],
    ['-abcdef', 'leading hyphen'],
    ['abcdef-', 'trailing hyphen'],
    ['ab--cd', 'double hyphen'],
    ['ABCDEF', 'capitals'],
    ['ａｂｃｄｅｆ', 'full-width'],
    ['abcde', 'too short'],
    ['a'.repeat(65), 'too long'],
    ['abc def', 'space'],
    ['abc_def', 'underscore'],
    ['', 'empty'],
  ])('rejects %s (%s)', (value) => {
    expect(isValidCustomSlug(value)).toBe(false);
  });

  it('accepts every generated code', () => {
    for (const name of ['2026 全國法式滾球錦標賽', 'Open -- Cup', '--x--', '全中文']) {
      expect(isValidCustomSlug(generateSlug(name, 'abcdef'))).toBe(true);
    }
  });
});

describe('decideSlugSave', () => {
  it('closes without saving when the code is unchanged, even a legacy one', () => {
    expect(decideSlugSave('starfield-12', 'starfield-12')).toBe('unchanged');
    expect(decideSlugSave('old--code', 'old--code')).toBe('unchanged');
  });

  it('stops an invalid code before sending', () => {
    expect(decideSlugSave('ab--cd', 'starfield-12')).toBe('invalid');
  });

  it('saves a valid new code', () => {
    expect(decideSlugSave('spring-cup-2026', 'starfield-12')).toBe('save');
  });
});

describe('slugRenameOutcome', () => {
  it('maps every RPC result code to the plan copy', () => {
    expect(slugRenameOutcome('ok')).toEqual({ kind: 'ok' });
    expect(slugRenameOutcome('unchanged')).toEqual({ kind: 'unchanged' });
    expect(slugRenameOutcome('taken')).toEqual({ kind: 'error', message: '這個代碼已被使用' });
    expect(slugRenameOutcome('invalid')).toEqual({
      kind: 'error',
      message: '只能用小寫英文、數字、連字號，6–64 字；連字號不能放頭尾或連用',
    });
    expect(slugRenameOutcome('rate_limited')).toEqual({ kind: 'error', message: '24 小時內最多改 5 次，請稍後再試' });
  });

  it.each(['not_found', 'pending', '', null, undefined, 42, { ok: true }])(
    'gives %s the generic line without a reason',
    (code) => {
      expect(slugRenameOutcome(code)).toEqual({ kind: 'error', message: '儲存未完成。' });
    },
  );

  it('keeps the exported copy equal to the plan table', () => {
    expect(SLUG_RULE_HINT).toBe('小寫英文、數字、連字號，6–64 字');
    expect(SLUG_ERROR_TAKEN).toBe('這個代碼已被使用');
    expect(SLUG_ERROR_INVALID).toBe('只能用小寫英文、數字、連字號，6–64 字；連字號不能放頭尾或連用');
    expect(SLUG_ERROR_RATE_LIMITED).toBe('24 小時內最多改 5 次，請稍後再試');
    expect(SLUG_ERROR_GENERIC).toBe('儲存未完成。');
  });
});
