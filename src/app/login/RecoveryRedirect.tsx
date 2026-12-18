'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

import { isRecoveryHash, recoverySessionFromHash } from '@/lib/supabase/recovery';
import { createClient } from '@/lib/supabase/client';

/**
 * Supabase's default recovery template returns an implicit-flow session in the
 * URL fragment, which lands on the site URL (`/`) or on `/login`. Both pages
 * mount this component (the home page on every tab and auth state). Consume it once,
 * establish the normal cookie-backed session, then remove the tokens from the
 * address bar before navigating to the password form.
 */
export function RecoveryRedirect() {
  const router = useRouter();

  useEffect(() => {
    const recoveryHash = window.location.hash;

    if (!isRecoveryHash(recoveryHash)) {
      return;
    }

    const recoverySession = recoverySessionFromHash(recoveryHash);

    // Scrub first, before any network request can fail or the component can
    // unmount. The tokens remain only in this function's in-memory value.
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}`,
    );

    if (!recoverySession) {
      router.replace('/login?recovery=invalid');
      return;
    }

    let cancelled = false;
    const supabase = createClient();

    void supabase.auth
      .setSession(recoverySession)
      .then(({ error }) => {
        if (cancelled) {
          return;
        }

        router.replace(error ? '/login?recovery=invalid' : '/reset-password');
      })
      .catch(() => {
        if (cancelled) {
          return;
        }

        router.replace('/login?recovery=invalid');
      });

    return () => {
      cancelled = true;
    };
  }, [router]);

  return null;
}
