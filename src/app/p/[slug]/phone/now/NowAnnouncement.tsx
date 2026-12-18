'use client';

import { useSyncExternalStore } from 'react';
import { Button, Icon } from '@/ds';
import { dismissedAnnouncementKey, type AnnouncementItem } from '@participant/push/announcements';
import styles from './announcement.module.css';

const dismissedForSession = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function isDismissed(key: string): boolean {
  if (dismissedForSession.has(key)) return true;
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

// 等瀏覽器讀完本機紀錄再顯示公告卡。
const serverStatus = () => null;

export function NowAnnouncement({ code, item, onOpen }: { code: string; item: AnnouncementItem; onOpen: () => void }) {
  const key = dismissedAnnouncementKey(code, item.id);
  const dismissed = useSyncExternalStore<boolean | null>(subscribe, () => isDismissed(key), serverStatus);
  if (dismissed !== false) return null;

  const dismiss = () => {
    dismissedForSession.add(key);
    try {
      window.localStorage.setItem(key, '1');
    } catch {
      // 保留本次頁面執行期間的關閉紀錄。
    }
    listeners.forEach((listener) => listener());
  };

  return (
    <div className={styles.card}>
      <Button variant="ghost" block className={styles.contentButton} style={{ height: undefined, padding: 0, border: 0 }} aria-label="查看公告" onClick={onOpen}>
        <span className={styles.content}>
          <span className={styles.note}>公告 · {item.timeLabel.slice(-5)}</span>
          <span className={styles.body}>{item.body}</span>
        </span>
      </Button>
      <Button variant="ghost" className={styles.close} style={{ height: undefined, padding: 0 }} aria-label="關閉公告" onClick={dismiss}>
        <Icon name="5071-close" size={18} />
      </Button>
    </div>
  );
}
