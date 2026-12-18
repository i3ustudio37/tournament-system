'use client';

import { useState } from 'react';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { AuthFormView } from '@/components/auth/AuthFormView';
import { LoginNotices } from '@/components/auth/LoginNotices';
import { Button } from '@/ds';
import { Stack } from '@/components/layout';

/** Real presentation components, synthetic outcomes; never calls Auth. */
export default function AuthSpecimen() {
  const [mode, setMode] = useState<'login' | 'reset'>('login');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [success, setSuccess] = useState(false);
  const [recovery, setRecovery] = useState(false);
  return <AuthLayout title={mode === 'login' ? '賽事管理登入' : '設定新密碼'}
    description={mode === 'login' ? '登入後即可建立賽事、匯入隊伍並產生賽程。' : '更新完成後會回到登入頁，請使用新密碼登入。'}>
    <Stack direction="row" wrap gap={2} className="no-print">
      <Button variant="secondary" onClick={() => { setMode(mode === 'login' ? 'reset' : 'login'); setError(null); }} size="lg">切換表單</Button>
      <Button variant="secondary" onClick={() => setPending(!pending)} size="lg">切換等待</Button>
      <Button variant="secondary" onClick={() => setRecovery(!recovery)} size="lg">復原失效</Button>
      <Button variant="secondary" onClick={() => { setSuccess(!success); setError(null); }} size="lg">更新成功</Button>
    </Stack>
    <LoginNotices passwordWasReset={success} recoveryFailed={recovery} />
    <AuthFormView key={mode} mode={mode} error={error} pending={pending} redirectTo="/"
      action={() => { setError(mode === 'login' ? '無法登入。請確認電子郵件與密碼後再試一次。' : '無法更新密碼，請改用其他密碼後再試一次。'); }} />
  </AuthLayout>;
}
