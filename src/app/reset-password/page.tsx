import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { getCurrentUser } from '@/lib/supabase/auth';
import { ResetPasswordForm } from './ResetPasswordForm';

export const metadata: Metadata = { title: '設定新密碼 · 賽事資訊' };
export const dynamic = 'force-dynamic';

export default async function ResetPasswordPage() {
  if (!(await getCurrentUser())) redirect('/login?recovery=invalid');
  return (
    <AuthLayout mode="reset" title="設定新密碼" description="儲存後回到登入頁，請用新密碼登入。">
      <ResetPasswordForm />
    </AuthLayout>
  );
}
