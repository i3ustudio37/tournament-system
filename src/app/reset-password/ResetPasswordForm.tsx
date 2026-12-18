'use client';

import { useActionState } from 'react';
import { AuthFormView } from '@/components/auth/AuthFormView';
import { resetPassword, type ResetPasswordState } from './actions';

const INITIAL_STATE: ResetPasswordState = { error: null };

export function ResetPasswordForm() {
  const [state, formAction, pending] = useActionState(resetPassword, INITIAL_STATE);
  return <AuthFormView mode="reset" action={formAction} error={state.error} pending={pending} />;
}
