'use client';

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { unstable_rethrow, useRouter } from 'next/navigation';
import {
  clearQuickSetupCompletion, markQuickSetupCompletion, takeQuickSetupCompletion, type QuickSetupCompletion,
} from '@/lib/tournaments/quick-setup-completion';
import {
  clearOtherQuickSetupDrafts, INITIAL_FIELDS, quickSetupStorageKey, readQuickSetupFields, type QuickSetupFields,
} from '@/lib/tournaments/quick-setup-draft';
import type { QuickSetupDraft } from '@/lib/tournaments/quick-setup';
import { createTournament } from '../actions';
import { createTournamentQuick } from './actions';
import { QUICK_SETUP_ERROR, QuickSetupWizard } from './QuickSetupWizard';

const subscribe = () => () => {};
const browserReady = () => true;
const serverReady = () => false;

export function QuickSetupPageClient({ userId }: { userId: string }) {
  const hydrated = useSyncExternalStore(subscribe, browserReady, serverReady);
  return hydrated
    ? <StoredQuickSetup storageKey={quickSetupStorageKey(userId)} />
    : <QuickSetupWizard initial={INITIAL_FIELDS} disabled />;
}

function withSessionStorage<T>(operation: (storage: Storage) => T): T | undefined {
  try {
    return operation(sessionStorage);
  } catch {
    // The wizard remains usable when browser storage is unavailable.
  }
}

function StoredQuickSetup({ storageKey }: { storageKey: string }) {
  const router = useRouter();
  const [initial] = useState(() => withSessionStorage((storage) => readQuickSetupFields(storage, storageKey)) ?? INITIAL_FIELDS);
  const [completion, setCompletion] = useState<QuickSetupCompletion>();
  const redirecting = useRef(false);
  const sending = useRef(false);
  const mounted = useRef(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    withSessionStorage((storage) => clearOtherQuickSetupDrafts(storage, storageKey));
    if (!redirecting.current) {
      const completed = withSessionStorage(takeQuickSetupCompletion);
      if (completed) {
        redirecting.current = true;
        router.replace(`/t/${completed}`);
      }
    }
    return () => { mounted.current = false; };
  }, [router, storageKey]);

  useEffect(() => {
    if (!completion) return;
    return () => {
      withSessionStorage(clearQuickSetupCompletion);
    };
  }, [completion]);

  function save(fields: QuickSetupFields) {
    if (redirecting.current) return;
    setError(null);
    withSessionStorage((storage) => storage.setItem(storageKey, JSON.stringify(fields)));
  }

  function clear() {
    withSessionStorage((storage) => storage.removeItem(storageKey));
  }

  function submit(draft: QuickSetupDraft, skip: boolean) {
    // Guard before React commits the disabled controls.
    if (sending.current || redirecting.current) return;
    sending.current = true;
    setError(null);

    startTransition(async () => {
      try {
        if (skip) {
          const formData = new FormData();
          formData.set('name', draft.name);
          if (draft.venue) formData.set('venue', draft.venue);
          await createTournament({ error: null, savedAt: null }, formData);
        } else {
          const result = await createTournamentQuick(draft);
          if (result.status === 'created') {
            clear();
            if (mounted.current) {
              withSessionStorage((storage) => markQuickSetupCompletion(storage, result.tournamentId));
              setCompletion({ tournamentId: result.tournamentId, divisionIds: result.divisionIds, draft });
            }
            return;
          }
        }
      } catch (cause) {
        if (skip) {
          try {
            unstable_rethrow(cause);
          } catch (redirect) {
            clear();
            throw redirect;
          }
        }
        unstable_rethrow(cause);
      }
      sending.current = false;
      setError(QUICK_SETUP_ERROR);
    });
  }

  return <QuickSetupWizard initial={initial} onChange={save} onSubmit={submit}
    pending={pending} submitError={error} completion={completion} />;
}
