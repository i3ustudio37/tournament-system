'use client';

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthFormView } from '@/components/auth/AuthFormView';
import { createClient } from '@/lib/supabase/client';
import { readSignInFields, SIGN_IN_FAILED } from './sign-in-rules';

const INITIAL_STATE: { error: string | null } = { error: null };

export function LoginForm({ redirectTo, autoFocus }: { redirectTo: string; autoFocus?: boolean }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(async (_previous: typeof INITIAL_STATE, formData: FormData) => {
    const fields = readSignInFields(formData);
    if ('error' in fields) return fields;

    const { email, password, target } = fields;
    try {
      const { error } = await createClient().auth.signInWithPassword({ email, password });
      if (error) return { error: SIGN_IN_FAILED };
    } catch {
      return { error: SIGN_IN_FAILED };
    }

    router.replace(target);
    router.refresh();
    return INITIAL_STATE;
  }, INITIAL_STATE);

  return <AuthFormView mode="login" action={formAction} error={state.error}
    pending={pending} redirectTo={redirectTo} autoFocus={autoFocus} />;
}
