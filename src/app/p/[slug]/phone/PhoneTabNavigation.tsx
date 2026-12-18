'use client';

import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore, useTransition, type ReactNode } from 'react';
import { PhoneBell } from './PhoneBell';
import { PhoneDock, PhoneTabBar, type PhoneTab } from './PhoneTabBar';
import { PhoneTabLoading, type TabLoad } from './PhoneTabLoading';
import { PhoneTabTransition } from './PhoneTabTransition';

const phoneWidth = '(width < 40rem)';

function subscribeToPhoneWidth(notify: () => void) {
  const media = window.matchMedia?.(phoneWidth);
  media?.addEventListener?.('change', notify);
  return () => media?.removeEventListener?.('change', notify);
}

const isPhoneWidth = () => window.matchMedia?.(phoneWidth).matches ?? false;
const serverPhoneWidth = () => false;

export function PhoneTabNavigation({ tabs, view, children }: {
  tabs: readonly PhoneTab[];
  view: PhoneTab['value'];
  children: ReactNode;
}) {
  const router = useRouter();
  const isPhone = useSyncExternalStore(subscribeToPhoneWidth, isPhoneWidth, serverPhoneWidth);
  const [isPending, startTransition] = useTransition();
  const [request, setRequest] = useState<(TabLoad & { view: PhoneTab['value'] }) | null>(null);
  const pending = isPhone && isPending;
  const selected = pending && request ? request.view : view;

  function navigate(next: PhoneTab['value'], href: string) {
    if (next === selected) return;
    setRequest({ view: next, startedAt: performance.now() });
    startTransition(() => router.push(href));
  }

  return (
    <>
      <PhoneTabTransition view={view} pending={pending}>{children}</PhoneTabTransition>
      {isPhone && <PhoneTabLoading request={request} pending={pending} />}
      <PhoneDock>
        <PhoneBell />
        <PhoneTabBar tabs={tabs} active={selected} onNavigate={isPhone ? navigate : undefined} />
      </PhoneDock>
    </>
  );
}
