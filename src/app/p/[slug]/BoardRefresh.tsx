'use client';

import { useRouter } from 'next/navigation';
import { RefreshControl } from '@/components/RefreshControl';

/** 公開頁頁首的重新整理（按鈕＋下拉，#123）：重新讀伺服器的看板，和 `LiveStatus` 同一條路。 */
export function BoardRefresh({ className }: { className?: string }) {
  const router = useRouter();

  return <RefreshControl pullScope="[data-viewer-content]" className={className} label="重新整理賽況" onRefresh={() => new Promise<void>((resolve) => {
    router.refresh();
    // router.refresh() 沒有完成通知；短暫顯示「更新中」讓下拉有回應。
    window.setTimeout(resolve, 600);
  })} />;
}
