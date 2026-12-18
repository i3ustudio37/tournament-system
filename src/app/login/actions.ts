'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { LOGIN_PATH } from '@/lib/supabase/redirect';
import { createSignOutClient } from '@/lib/supabase/server';

export async function signOut(): Promise<void> {
  const supabase = await createSignOutClient();

  try {
    const { error } = await supabase.auth.signOut();

    if (error) {
      console.error('[auth] sign-out failed:', error.code ?? error.name, error.message);
    }
  } catch (cause) {
    console.error('[auth] sign-out threw:', cause);
  }

  // Unconditional. `signOut()` clears the local session cookies before it calls
  // the auth server, so even when the revocation round-trip fails this browser
  // no longer holds a session — and leaving someone on a protected page after
  // they pressed "sign out" is the worse outcome either way.
  revalidatePath('/', 'layout');
  redirect(LOGIN_PATH);
}
