'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

export function SpecimenNavigation({ tournamentId, children }: { tournamentId: string; children: ReactNode }) {
  const router = useRouter();

  return <div style={{ display: 'contents' }} onSubmitCapture={event => {
    event.preventDefault();
    event.stopPropagation();
  }} onClickCapture={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!(event.target instanceof Element)) return;
    const href = event.target.closest('a')?.getAttribute('href');
    const prefix = `/t/${tournamentId}`;
    if (href?.startsWith(`${prefix}/d/`) && href.endsWith('/standings')) {
      event.preventDefault();
      event.stopPropagation();
      router.push(`/style-check/organizer-v2/standings${href.slice(prefix.length)}`);
    }
  }}>
    {children}
  </div>;
}
