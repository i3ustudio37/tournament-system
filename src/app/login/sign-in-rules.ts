import { safeRedirectTarget } from '@/lib/supabase/redirect';

// Credential errors, throttling and outages all use the same public message.
export const SIGN_IN_FAILED = '無法登入。請確認電子郵件與密碼後再試一次。';
export const MISSING_FIELDS = '請輸入電子郵件與密碼。';

const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 1024;

export function readSignInFields(formData: FormData):
  { error: string } | { email: string; password: string; target: string } {
  const email = readText(formData, 'email').trim();
  // Leading and trailing spaces can be part of a password.
  const password = readText(formData, 'password');

  if (!email || !password) return { error: MISSING_FIELDS };
  if (email.length > MAX_EMAIL_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return { error: SIGN_IN_FAILED };
  }

  return { email, password, target: safeRedirectTarget(formData.get('redirectTo')) ?? '/' };
}

function readText(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}
