import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { LoginNotices } from '@/components/auth/LoginNotices';
import { getCurrentUser } from '@/lib/supabase/auth';
import { safeRedirectTarget } from '@/lib/supabase/redirect';
import { LoginForm } from './LoginForm';
import { RecoveryRedirect } from './RecoveryRedirect';

export const metadata: Metadata = { title: '登入 · 賽事資訊' };
export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{
    redirectTo?: string | string[];
    passwordReset?: string | string[];
    recovery?: string | string[];
  }>;
}) {
  const { passwordReset, recovery, redirectTo } = await searchParams;
  // Validate here and again in the action: hidden fields remain untrusted.
  const target = safeRedirectTarget(redirectTo) ?? '/';
  if (await getCurrentUser()) redirect(target);

  return (
    <AuthLayout title="賽事資訊" description="主辦方登入"
      footer="僅限賽事管理人員使用。">
      <RecoveryRedirect />
      <LoginNotices passwordWasReset={passwordReset === '1'} recoveryFailed={recovery === 'invalid'} />
      <LoginForm redirectTo={target} />
    </AuthLayout>
  );
}
