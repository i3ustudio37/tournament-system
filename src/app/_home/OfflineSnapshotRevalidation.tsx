'use client';

import { useEffect } from 'react';
import { revalidateOfflineSnapshots } from '@/lib/public/offline-revalidation';

export function OfflineSnapshotRevalidation() {
  useEffect(() => {
    const revalidate = () => { void revalidateOfflineSnapshots(); };
    revalidate();
    window.addEventListener('online', revalidate);
    return () => window.removeEventListener('online', revalidate);
  }, []);
  return null;
}
