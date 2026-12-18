// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginForm } from '@/app/login/LoginForm';
import { MISSING_FIELDS, readSignInFields, SIGN_IN_FAILED } from '@/app/login/sign-in-rules';

const browserAuth = vi.hoisted(() => ({ signInWithPassword: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: browserAuth }) }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  browserAuth.signInWithPassword.mockResolvedValue({ error: null });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function submit({ email = 'owner@example.test', password = 'test-only', redirectTo = '/t/demo' } = {}) {
  act(() => root.render(createElement(LoginForm, { redirectTo })));
  container.querySelector<HTMLInputElement>('#email')!.value = email;
  container.querySelector<HTMLInputElement>('#password')!.value = password;
  await act(async () => {
    // Dispatch the submit directly to exercise validation behind native input constraints.
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('browser password login', () => {
  it.each([{ email: '' }, { password: '' }, { email: '   ' }])('shows the missing-fields message for %o', async (fields) => {
    await submit(fields);
    expect(container.querySelector('#auth-error')?.textContent).toContain(MISSING_FIELDS);
    expect(browserAuth.signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    { field: 'email', fields: { email: `${'a'.repeat(243)}@example.test` } },
    { field: 'password', fields: { password: 'p'.repeat(1025) } },
  ])('refuses an overlong $field before contacting Auth', async ({ fields }) => {
    await submit(fields);
    expect(container.querySelector('#auth-error')?.textContent).toContain(SIGN_IN_FAILED);
    expect(browserAuth.signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'invalid_credentials', status: 400 },
    { code: 'user_not_found', status: 400 },
    { code: 'over_request_rate_limit', status: 429 },
  ])('shows only the shared failure message for $code', async (error) => {
    browserAuth.signInWithPassword.mockResolvedValue({ error });
    await submit();
    expect(container.querySelector('#auth-error')?.textContent).toContain(SIGN_IN_FAILED);
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('uses the same public failure message when browser Auth throws', async () => {
    browserAuth.signInWithPassword.mockRejectedValue(new Error('synthetic network failure'));
    await submit();
    expect(container.querySelector('#auth-error')?.textContent).toContain(SIGN_IN_FAILED);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each(['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)'])(
    'falls back to / for %s after successful authentication', async (redirectTo) => {
      await submit({ redirectTo });
      expect(router.replace).toHaveBeenCalledExactlyOnceWith('/');
      expect(router.refresh).toHaveBeenCalledOnce();
    },
  );

  it('sends credentials once through the browser client, replaces the route and refreshes it', async () => {
    const password = '  keep spaces  ';
    const redirectTo = '/t/demo?tab=teams';
    await submit({ password, redirectTo });
    expect(browserAuth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({ email: 'owner@example.test', password });
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(redirectTo);
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(router.replace).toHaveBeenCalledBefore(router.refresh);
  });

  it('accepts both exact length limits and trims only the email', () => {
    const data = new FormData();
    const email = `${'a'.repeat(241)}@example.test`;
    const password = ` ${'p'.repeat(1022)} `;
    data.set('email', ` ${email} `);
    data.set('password', password);
    expect(readSignInFields(data)).toEqual({ email, password, target: '/' });
  });
});
