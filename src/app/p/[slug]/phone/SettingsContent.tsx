'use client';

import { useEffect, type ReactNode } from 'react';
import type { AnnouncementItem } from '@participant/push/announcements';
import { Icon } from '@/ds';
import { markSeen } from './announcement-seen';
import { AnnouncementList } from './AnnouncementList';
import { AppearanceCards } from './AppearanceCards';
import { APP_STORE_URL } from '@/lib/public/site';
import { useIsIphone } from './device';
import styles from './phone.module.css';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

/**
 * 設定頁內容，由上而下（同 App `SettingsScreen`）：公告（最新一則＋「全部公告」）、
 * 通知、外觀。已加入的賽事打開設定頁就把公告記為已讀；預覽（未加入）不記。
 * 通知在網頁只有「下載 App 收通知」，而且只給 iPhone（Android 與電腦沒有這一區）。
 */
export function SettingsContent({
  code,
  announcements,
  joined,
  onOpenAll,
}: {
  code: string;
  announcements: AnnouncementItem[];
  joined: boolean;
  onOpenAll: () => void;
}) {
  const iphone = useIsIphone();

  // 打開算已讀，清單開著時有新公告進來也算看過。
  useEffect(() => {
    if (joined) markSeen(code, announcements);
  }, [joined, code, announcements]);

  return (
    <>
      {announcements.length > 0 && (
        <Section title="公告">
          <AnnouncementList code={code} items={announcements.slice(0, 1)} withReport={false} />
          <button type="button" className={styles.row} onClick={onOpenAll}>
            <span>全部公告</span>
            <Icon name="5071-forward" size={16} color="var(--text-muted)" />
          </button>
        </Section>
      )}
      {joined && iphone && APP_STORE_URL && (
        <Section title="通知">
          <a className={styles.row} href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
            <span>下載 App 收通知</span>
            <Icon name="5071-forward" size={16} color="var(--text-muted)" />
          </a>
        </Section>
      )}
      <Section title="外觀">
        <AppearanceCards />
      </Section>
    </>
  );
}
