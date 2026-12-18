'use client';

import { useState, type ReactNode } from 'react';
import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';
import { Icon } from '@/ds';
import type { PublicBoardView } from '@/lib/public/board';
import { usePhoneChrome } from './PhoneChrome';
import { PublicBoardLink } from '../PublicBoardLink';
import styles from './phone.module.css';

export interface PhoneTab {
  value: PublicBoardView;
  label: string;
  href: string;
}

/**
 * 底部分頁列（同 App `TournamentBottomTabs`）：五個分頁、圖示、選中樣式。分頁切換沿用
 * `?view=` 網址，所以上一頁、舊連結都照舊；比賽日 `?day=` 取網址當下的值（賽程分頁選了日期不會重新請求頁面），換分頁再回賽程仍在同一天。id 加 `phone-` 前綴，不和舊版面的分頁列重複。
 */
export function PhoneTabBar({ tabs, active, onNavigate }: {
  tabs: readonly PhoneTab[];
  active: PhoneTab['value'];
  onNavigate?: (value: PhoneTab['value'], href: string) => void;
}) {
  // 點擊當下先記下選的分頁；網址（active）一變就以網址為準。
  const [picked, setPicked] = useState<{ value: PhoneTab['value']; from: PhoneTab['value'] } | null>(null);
  const current = !onNavigate && picked !== null && picked.from === active ? picked.value : active;
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(current);

  return (
    <nav className={styles.tabBar} aria-label="賽事分頁" data-phone-tab-bar>
      <div ref={trackRef} data-indicator-ready={ready || undefined} className={styles.tabList} role="tablist" aria-label="賽事分頁">
        <SegmentIndicator indicatorRef={indicatorRef} className={styles.tabIndicator} />
        {tabs.map((tab) => {
          const selected = tab.value === current;

          return (
            <PublicBoardLink
              key={tab.value}
              href={tab.href}
              carryDay
              carryInfo
              id={`phone-tab-${tab.value}`}
              role="tab"
              aria-label={tab.label}
              aria-selected={selected}
              aria-controls={`public-panel-${tab.value}`}
              aria-current={selected ? 'page' : undefined}
              tabIndex={selected ? 0 : -1}
              data-visual-selected={!ready && selected}
              className={styles.tab}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                if (onNavigate) {
                  if (event.defaultPrevented) return;
                  event.preventDefault();
                  // Use the rendered Link's relative URL, with the latest day, group and info filters.
                  onNavigate(tab.value, event.currentTarget.getAttribute('href') ?? tab.href);
                } else {
                  setPicked({ value: tab.value, from: active });
                }
              }}
            >
              <Icon name={`5071-tab-${tab.value}`} size={24} className={styles.tabIcon} color="var(--tab-icon-color)" />
              <span className={styles.tabLabel}>{tab.label}</span>
            </PublicBoardLink>
          );
        })}
      </div>
    </nav>
  );
}

/** The dock's top anchors the bell and provides a measurable edge for tab content. */
export function PhoneDock({ children }: { children: ReactNode }) {
  const { collapsed } = usePhoneChrome();
  return <div className={styles.dock} data-phone-dock data-collapsed={collapsed || undefined}>{children}</div>;
}
