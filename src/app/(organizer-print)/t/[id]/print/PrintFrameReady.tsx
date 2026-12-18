'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { organizerPrintReady } from '@/lib/print/organizer-print';
import { NamedPrintPages } from '@/lib/print/PrintDocument';

export function PrintFrameReady({ className, title, children }: { className?: string; title: string; children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    root.current?.setAttribute('data-organizer-print-ready', '');
    if (window.parent !== window) window.parent.postMessage(organizerPrintReady, window.location.origin);
  }, []);
  return <main ref={root} className={className} data-organizer-print data-organizer-print-title={title}>
    <NamedPrintPages.Provider value>{children}</NamedPrintPages.Provider>
  </main>;
}
