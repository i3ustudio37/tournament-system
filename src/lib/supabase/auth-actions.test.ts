import { beforeEach, describe, expect, it, vi } from 'vitest';

// Replace only the SDK and request runtime boundaries. Exercise real actions,
// validation, client construction and redirect sanitization without an account.
const auth = vi.hoisted(() => ({
  getUser: vi.fn(), updateUser: vi.fn(), signOut: vi.fn(),
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ auth }) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));

import { resetPassword } from '@/app/reset-password/actions';

function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://auth.example.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon');
  auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic-owner' } }, error: null });
  auth.updateUser.mockResolvedValue({ error: null });
  auth.signOut.mockResolvedValue({ error: null });
});

describe('auth action outcomes', () => {
  it('reports expired recovery sessions', async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await resetPassword({ error: null }, fields({ password: 'new-test-password', passwordConfirmation: 'new-test-password' })))
      .toEqual({ error: '重設連結已失效，請重新寄送密碼復原信。' });
  });

  it('reports rejected password updates', async () => {
    auth.updateUser.mockResolvedValue({ error: { code: 'same_password', message: 'synthetic rejection' } });
    expect(await resetPassword({ error: null }, fields({ password: 'new-test-password', passwordConfirmation: 'new-test-password' })))
      .toEqual({ error: '無法更新密碼，請改用其他密碼後再試一次。' });
  });

  it('redirects successful password updates to the login confirmation', async () => {
    await expect(resetPassword({ error: null }, fields({ password: 'new-test-password', passwordConfirmation: 'new-test-password' })))
      .rejects.toThrow('REDIRECT:/login?passwordReset=1');
  });
});
