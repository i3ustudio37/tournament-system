import { Callout } from '@/components/Callout';

export function LoginNotices({ passwordWasReset, recoveryFailed }: {
  passwordWasReset: boolean;
  recoveryFailed: boolean;
}) {
  return <>
    {passwordWasReset && <Callout tone="success" title="密碼已重設" body="請用新密碼登入。" />}
    {recoveryFailed && <Callout tone="warning" title="重設連結無效或過期" body="請重新申請密碼重設信。" />}
  </>;
}
