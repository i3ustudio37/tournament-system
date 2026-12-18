'use client';

import { useEffect, useState } from 'react';
import { SlantWaveLoader } from '@/ds';
import styles from './phone.module.css';

export interface TabLoad {
  startedAt: number;
}

export function PhoneTabLoading({ request, pending }: { request: TabLoad | null; pending: boolean }) {
  const [elapsed, setElapsed] = useState<{ request: TabLoad; tenths: number } | null>(null);

  useEffect(() => {
    if (!pending || request === null) return;
    const timer = window.setInterval(() => {
      const tenths = Math.floor((performance.now() - request.startedAt) / 100);
      setElapsed({ request, tenths });
    }, 100);
    return () => window.clearInterval(timer);
  }, [pending, request]);

  const tenths = elapsed && elapsed.request === request ? elapsed.tenths : 0;
  return (
    <div className={styles.tabLoader} data-phone-tab-loader data-chrome-follow data-pending={pending || undefined}>
      <SlantWaveLoader active={pending} elapsedTenths={tenths} />
    </div>
  );
}
