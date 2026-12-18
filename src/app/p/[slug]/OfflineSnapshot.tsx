'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { fetchFollowSnapshot } from '@/lib/public/follow-reader';
import { parseTournamentCodeInput } from '@/lib/public/follows';
import { purgeSnapshot } from '@/lib/public/offline-snapshots';

/** readAt 在 router.refresh() 完成後更新；只抓公開 API，不保存頁面的資料。 */
export function BoardOfflineSnapshot({ code, readAt }: { code: string; readAt: string }) {
  useEffect(() => {
    void fetchFollowSnapshot(code);
  }, [code, readAt]);
  return null;
}

export function PurgeOfflineSnapshot({ code }: { code: string }) {
  useEffect(() => {
    void purgeSnapshot(code);
  }, [code]);
  return null;
}

export function NotFoundOfflineSnapshot() {
  const pathname = usePathname();
  useEffect(() => {
    const match = pathname?.match(/^\/p\/([^/]+)\/?$/);
    const code = match ? parseTournamentCodeInput(match[1]) : null;
    if (code !== null) void purgeSnapshot(code);
  }, [pathname]);
  return null;
}
