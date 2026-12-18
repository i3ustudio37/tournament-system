'use client';

import { useState, type ComponentProps, type FormEvent } from 'react';
import { Button, Field, Input } from '@/ds';
import { Callout } from '@/components/Callout';
import { validateNewPassword } from '@/lib/supabase/recovery';
import styles from './auth.module.css';

type FieldErrors = { email?: string; password?: string; passwordConfirmation?: string };

export function AuthFormView({ mode, action, error, pending, redirectTo, autoFocus = true }: {
  mode: 'login' | 'reset';
  action: ComponentProps<'form'>['action'];
  error: string | null;
  pending: boolean;
  redirectTo?: string;
  /** Focus the email field on mount (`/login`). The home tab turns it off. */
  autoFocus?: boolean;
}) {
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [passwordLength, setPasswordLength] = useState(0);
  const failed = error !== null;
  const reset = mode === 'reset';
  const errorDescription = failed ? 'auth-error' : undefined;

  function invalid(event: FormEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const message = input.validity.valueMissing
      ? (input.name === 'email' ? '請輸入電子郵件' : input.name === 'passwordConfirmation'
        ? '請再輸入一次新密碼' : reset ? '請輸入新密碼' : '請輸入密碼')
      : input.validity.typeMismatch ? '請輸入有效的電子郵件'
        : `至少 8 字元（目前 ${input.value.length} 字元）`;
    setFieldErrors((previous) => ({ ...previous, [input.name]: message }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (pending) { event.preventDefault(); return; }
    if (!reset) return;
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password') ?? '');
    const confirmation = String(data.get('passwordConfirmation') ?? '');
    if (validateNewPassword(password, confirmation) === null) return;
    event.preventDefault();
    setFieldErrors({
      password: !password ? '請輸入新密碼' : password.length < 8
        ? `至少 8 字元（目前 ${password.length} 字元）` : password.length > 1024 ? '最多 1024 字元' : undefined,
      passwordConfirmation: !confirmation ? '請再輸入一次新密碼'
        : confirmation.length > 1024 ? '最多 1024 字元'
          : confirmation !== password ? '兩次輸入的密碼不一致' : undefined,
    });
  }

  return <>
    {failed && <div id="auth-error">
      <Callout tone="danger" title={reset ? '無法儲存新密碼' : '無法登入'} body={error} />
    </div>}
    <form action={action} onSubmit={submit} className={reset ? styles.form : `${styles.form} ${styles.loginForm}`} aria-busy={pending}>
      {!reset && <>
        <input type="hidden" name="redirectTo" value={redirectTo} />
        <Field label="電子郵件" htmlFor="email" required>
          <Input size="lg" id="email" name="email" type="email" autoComplete="username"
            placeholder="you@example.com" required autoFocus={autoFocus} disabled={pending}
            invalid={Boolean(fieldErrors.email)} aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={[fieldErrors.email && 'email-error', errorDescription].filter(Boolean).join(' ') || undefined}
            onInvalid={invalid} onChange={() => setFieldErrors((previous) => ({ ...previous, email: undefined }))} />
          {fieldErrors.email && <span id="email-error" className={styles.fieldError}>{fieldErrors.email}</span>}
        </Field>
      </>}
      <Field label={reset ? '新密碼' : '密碼'} htmlFor="password" required>
        <Input size="lg" id="password" name="password" type="password"
          autoComplete={reset ? 'new-password' : 'current-password'}
          minLength={reset ? 8 : undefined} maxLength={reset ? 1024 : undefined}
          required autoFocus={reset} disabled={pending}
          invalid={Boolean(fieldErrors.password)} aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={[
            fieldErrors.password ? 'password-error' : reset && 'password-hint', errorDescription,
          ].filter(Boolean).join(' ') || undefined}
          onInvalid={invalid} onChange={(event) => {
            setPasswordLength(event.currentTarget.value.length);
            setFieldErrors((previous) => ({ ...previous, password: undefined, passwordConfirmation: undefined }));
          }} />
        {fieldErrors.password ? <span id="password-error" className={styles.fieldError}>{fieldErrors.password}</span>
          : reset && <span id="password-hint" className={styles.hint}>8–1024 字元 · 目前 {passwordLength} 字元</span>}
      </Field>
      {reset && <Field label="確認新密碼" htmlFor="passwordConfirmation" required>
        <Input size="lg" id="passwordConfirmation" name="passwordConfirmation" type="password"
          autoComplete="new-password" minLength={8} maxLength={1024} required disabled={pending}
          invalid={Boolean(fieldErrors.passwordConfirmation)} aria-invalid={Boolean(fieldErrors.passwordConfirmation)}
          aria-describedby={[
            fieldErrors.passwordConfirmation ? 'confirmation-error' : 'confirmation-hint', errorDescription,
          ].filter(Boolean).join(' ')}
          onInvalid={invalid} onChange={() => setFieldErrors((previous) => ({ ...previous, passwordConfirmation: undefined }))} />
        {fieldErrors.passwordConfirmation
          ? <span id="confirmation-error" className={styles.fieldError}>{fieldErrors.passwordConfirmation}</span>
          : <span id="confirmation-hint" className={styles.hint}>請再輸入一次新密碼，兩欄必須一致。</span>}
      </Field>}
      <Button type="submit" variant="primary" size="lg" block loading={pending} disabled={pending}>
        {reset ? (pending ? '儲存中…' : '儲存新密碼') : (pending ? '登入中…' : '登入')}
      </Button>
    </form>
  </>;
}
