'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Icon, SlantWaveLoader } from '@/ds';
import { FOLLOW_MESSAGES, joinTournament } from '@/lib/public/follows';
import { updateFollows } from '../follow-store';
import { useClientNow, useHydrated } from './device';
import { usePhoneChrome } from './PhoneChrome';
import { useLiveOffline } from './live-context';
import { headerStatusLine } from './status-line';
import styles from './phone.module.css';

/**
 * 標題列（同 App `TournamentScreen`）：中間兩行是賽事名與狀態，右格依有沒有加入追蹤
 * 是「加入、設定」或「重新整理、設定」。網頁沒有返回，左格空著。
 * 資料是否過期由頁面上唯一的 `LiveStatus` 提供（`live-context`），這裡不輪詢。
 */
export function PhoneHeader({
  code,
  name,
  readAt,
  timeZone,
  finished,
}: {
  code: string;
  name: string;
  readAt: string;
  timeZone: string;
  finished: boolean;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const offline = useLiveOffline();
  const now = useClientNow(readAt);
  const hydrated = useHydrated();
  const { joined, openSettings, collapsed } = usePhoneChrome();
  const line = headerStatusLine({ loading: refreshing, offline, finished, readAt, timeZone, now });

  const join = () => {
    let outcome = 'joined';

    updateFollows((current) => {
      const result = joinTournament(current, code, name);

      outcome = result.outcome;

      return result.state;
    });
    setJoinNotice(outcome === 'limit' ? FOLLOW_MESSAGES.tournamentLimit : null);
  };

  return (
    <header className={styles.header} data-phone-header data-collapsed={collapsed || undefined} inert={collapsed}>
      <div className={styles.nav}>
        <div className={styles.nameWrap}>
          <h1 className={styles.name}>{name}</h1>
          <p
            className={styles.status}
            data-warning={offline && !refreshing ? '' : undefined}
            aria-live="polite"
          >
            {line}
          </p>
        </div>
        <div className={styles.navEnd}>
          {hydrated && (joined ? (
            <div className={styles.refresh}>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="重新整理"
                aria-busy={refreshing}
                disabled={refreshing}
                onClick={() => startRefresh(() => router.refresh())}
              >
                {!refreshing && <Icon name="5071-refresh" size={22} />}
              </button>
              {refreshing && <SlantWaveLoader compact />}
            </div>
          ) : (
            <button type="button" className={`${styles.iconButton} ${styles.joinButton}`} aria-label="加入我的賽況" onClick={join}>
              <Icon name="5071-plus" size={22} />
            </button>
          ))}
          <button type="button" className={styles.iconButton} aria-label="設定" data-phone-menu onClick={openSettings}>
            <Icon name="5071-menu" size={22} />
          </button>
        </div>
      </div>
      {joinNotice !== null && <p role="status" className={styles.notice}>{joinNotice}</p>}
    </header>
  );
}
