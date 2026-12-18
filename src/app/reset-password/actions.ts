'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { validateNewPassword } from '@/lib/supabase/recovery';
import { createClient } from '@/lib/supabase/server';

export interface ResetPasswordState {
  error: string | null;
}

const SESSION_EXPIRED = '重設連結已失效，請重新寄送密碼復原信。';
const UPDATE_FAILED = '無法更新密碼，請改用其他密碼後再試一次。';

export async function resetPassword(
  _previousState: ResetPasswordState,
  formData: FormData,
): Promise<ResetPasswordState> {
  const password = readText(formData, 'password');
  const confirmation = readText(formData, 'passwordConfirmation');
  const validationError = validateNewPassword(password, confirmation);

  if (validationError) {
    return { error: validationError };
  }

  const supabase = await createClient();
  const { data: userData, error: userError } = await supabase.auth.getUser();

  if (userError || !userData.user) {
    return { error: SESSION_EXPIRED };
  }

  const { error: updateError } = await supabase.auth.updateUser({ password });

  if (updateError) {
    console.error(
      '[auth] password reset rejected:',
      updateError.code ?? updateError.name,
      updateError.message,
    );
    return { error: UPDATE_FAILED };
  }

  const { error: signOutError } = await supabase.auth.signOut();

  if (signOutError) {
    console.error(
      '[auth] post-reset sign-out failed:',
      signOutError.code ?? signOutError.name,
      signOutError.message,
    );
  }

  revalidatePath('/', 'layout');
  redirect('/login?passwordReset=1');
}

function readText(formData: FormData, name: string): string {
  const value = formData.get(name);

  return typeof value === 'string' ? value : '';
}
