'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AnnouncementItem } from '@participant/push/announcements';
import { findFollowedTournament } from '@/lib/public/follows';
import { useFollows } from '../follow-store';
import { markSeen, unreadOf, useSeenAt } from './announcement-seen';
import { AnnouncementList } from './AnnouncementList';
import { closeLayer, openLayer, useLayerDepth } from './layers';
import { PausedVeil } from './PausedVeil';
import { PhoneLayer } from './PhoneLayer';
import { SettingsContent } from './SettingsContent';
import { UnreadSheet } from './UnreadSheet';
import { useScrollCollapse } from './useScrollCollapse';

interface PhoneChromeValue {
  collapsed: boolean;
  registerOverlay: () => () => void;
  /** 已加入追蹤：右格是重新整理，浮動鈴鐺才會出現。 */
  joined: boolean;
  /** 有未讀公告（只有已加入才算）。 */
  hasUnread: boolean;
  openSettings: () => void;
  openUnread: () => void;
}

const PhoneChromeContext = createContext<PhoneChromeValue | null>(null);

export function usePhoneChrome(): PhoneChromeValue {
  const value = useContext(PhoneChromeContext);

  if (value === null) throw new Error('usePhoneChrome needs PhoneChrome');

  return value;
}

/** Register mounted panels; standalone panel renders also work without chrome. */
export function usePhoneOverlay(open = true) {
  const register = useContext(PhoneChromeContext)?.registerOverlay;
  useEffect(() => {
    if (open) return register?.();
  }, [register, open]);
}

/**
 * 標題列、浮動鈴鐺與兩層疊層共用的狀態。畫面本身（標題列、分頁列）是它的 children，
 * 這裡沒有輪詢、計時器或資料來源：公告由伺服器傳進來，已讀與追蹤讀瀏覽器儲存。
 */
export function PhoneChrome({
  code,
  announcements,
  view,
  children,
}: {
  code: string;
  announcements: AnnouncementItem[];
  view: string;
  children?: ReactNode;
}) {
  const [overlays, setOverlays] = useState(0);
  const registerOverlay = useCallback(() => {
    setOverlays((count) => count + 1);
    return () => setOverlays((count) => count - 1);
  }, []);
  const collapsed = useScrollCollapse(view, overlays > 0);
  const follows = useFollows();
  const joined = findFollowedTournament(follows, code) !== undefined;
  const seen = useSeenAt(code);
  // 預覽（還沒加入）沒地方存已讀，所以不判斷未讀、不寫紀錄。
  const unread = useMemo(() => (joined ? unreadOf(announcements, seen) : []), [joined, announcements, seen]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const depth = useLayerDepth();
  const hasAnnouncements = announcements.length > 0;
  const previousDepth = useRef(depth);

  // 返回後焦點回到 ☰。
  useEffect(() => {
    if (previousDepth.current > 0 && depth === 0) {
      document.querySelector<HTMLElement>('[data-phone-menu]')?.focus({ preventScroll: true });
    }
    previousDepth.current = depth;
  }, [depth]);

  const value = useMemo<PhoneChromeValue>(() => ({
    collapsed,
    registerOverlay,
    joined,
    hasUnread: unread.length > 0,
    openSettings: () => openLayer(1),
    openUnread: () => setSheetOpen(true),
  }), [collapsed, registerOverlay, joined, unread.length]);

  return (
    <PhoneChromeContext.Provider value={value}>
      {children}
      {sheetOpen && unread.length > 0 && (
        <UnreadSheet
          code={code}
          items={unread}
          onClose={() => {
            setSheetOpen(false);
            // 關掉列表才記為已讀；鈴鐺立刻消失。
            if (joined) markSeen(code, announcements);
          }}
        />
      )}
      <PhoneLayer open={depth >= 1} title="設定" onBack={closeLayer} inert={depth >= 2}>
        <SettingsContent
          code={code}
          announcements={announcements}
          joined={joined}
          onOpenAll={() => openLayer(2)}
        />
      </PhoneLayer>
      <PhoneLayer open={depth >= 2 && hasAnnouncements} title="全部公告" onBack={closeLayer}>
        <AnnouncementList code={code} items={announcements} />
      </PhoneLayer>
      <PausedVeil />
    </PhoneChromeContext.Provider>
  );
}
