export interface RecoverySession {
  access_token: string;
  refresh_token: string;
}

export function isRecoveryHash(hash: string): boolean {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;

  return new URLSearchParams(fragment).get('type') === 'recovery';
}

/**
 * Extracts only a password-recovery session from Supabase's implicit-flow
 * fragment. URL fragments are never sent to the server, so the login page must
 * consume this in the browser before it can establish the cookie-backed SSR
 * session used by the rest of the application.
 */
export function recoverySessionFromHash(hash: string): RecoverySession | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;

  if (!fragment) {
    return null;
  }

  const params = new URLSearchParams(fragment);

  if (!isRecoveryHash(hash)) {
    return null;
  }

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');

  if (!accessToken || !refreshToken) {
    return null;
  }

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
  };
}

export function validateNewPassword(
  password: string,
  confirmation: string,
): string | null {
  if (!password || !confirmation) {
    return '請輸入並確認新密碼。';
  }

  if (password.length < 8) {
    return '新密碼至少需要 8 個字元。';
  }

  if (password.length > 1024 || confirmation.length > 1024) {
    return '無法使用這組新密碼，請改用其他密碼。';
  }

  if (password !== confirmation) {
    return '兩次輸入的密碼不一致。';
  }

  return null;
}
