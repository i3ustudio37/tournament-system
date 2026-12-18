import { describe, expect, it } from 'vitest';

import {
  isRecoveryHash,
  recoverySessionFromHash,
  validateNewPassword,
} from './recovery';

describe('isRecoveryHash', () => {
  it('identifies incomplete recovery fragments so callers can still scrub them', () => {
    expect(isRecoveryHash('#type=recovery&access_token=partial-token')).toBe(true);
    expect(isRecoveryHash('#type=signup&access_token=partial-token')).toBe(false);
    expect(isRecoveryHash('')).toBe(false);
  });
});

describe('recoverySessionFromHash', () => {
  it('extracts a complete password-recovery session from the URL fragment', () => {
    expect(
      recoverySessionFromHash(
        '#access_token=access.jwt&refresh_token=refresh-token&type=recovery',
      ),
    ).toEqual({
      access_token: 'access.jwt',
      refresh_token: 'refresh-token',
    });
  });

  it('decodes token values without treating plus signs as literal spaces', () => {
    expect(
      recoverySessionFromHash(
        '#type=recovery&access_token=access%2Btoken&refresh_token=refresh%2Btoken',
      ),
    ).toEqual({
      access_token: 'access+token',
      refresh_token: 'refresh+token',
    });
  });

  it('rejects non-recovery and incomplete fragments', () => {
    expect(
      recoverySessionFromHash(
        '#access_token=access.jwt&refresh_token=refresh-token&type=signup',
      ),
    ).toBeNull();
    expect(
      recoverySessionFromHash('#access_token=access.jwt&type=recovery'),
    ).toBeNull();
    expect(recoverySessionFromHash('')).toBeNull();
  });
});

describe('validateNewPassword', () => {
  it('accepts matching passwords with at least eight characters', () => {
    expect(validateNewPassword('new-password', 'new-password')).toBeNull();
  });

  it('requires both fields, a minimum length, and an exact match', () => {
    expect(validateNewPassword('', '')).toBe('請輸入並確認新密碼。');
    expect(validateNewPassword('short', 'short')).toBe('新密碼至少需要 8 個字元。');
    expect(validateNewPassword('new-password', 'different-password')).toBe(
      '兩次輸入的密碼不一致。',
    );
  });
});
