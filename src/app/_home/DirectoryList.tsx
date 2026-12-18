'use client';

import Link from 'next/link';
import { formatEventDayTitle } from '@participant/model/event-day-title';
import { formatEventDateRange } from '@/lib/tournaments/format';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { PublicDirectoryWhenV1, PublicTournamentDirectoryV1 } from '@/lib/public/contract/v1-directory';
import { useFollows } from '../p/[slug]/follow-store';
import { Badge, Button, Callout, Icon } from '@/ds';
import { StatusBadge } from './StatusBadge';
import styles from './home.module.css';

const PERIODS = [
  { value: 'ongoing', label: '進行中' },
  { value: 'upcoming', label: '即將開始' },
  { value: 'recent', label: '最近結束' },
] as const;

export interface DirectoryListHandle { refresh: () => Promise<void> }

export function DirectoryList({ ref, when = 'ongoing', query: submitted = '' }: { ref?: Ref<DirectoryListHandle>; when?: PublicDirectoryWhenV1; query?: string }) {
  const follows = useFollows();
  const [items, setItems] = useState<PublicTournamentDirectoryV1['tournaments']>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [failedOffset, setFailedOffset] = useState<number | null>(null);
  const request = useRef(0);

  const load = useCallback(async (offset = 0) => {
    const id = ++request.current;
    setLoading(true);
    setFailedOffset(null);
    if (offset === 0) {
      setItems([]);
      setNextOffset(null);
    }
    const params = new URLSearchParams({ when, q: submitted, limit: '20', offset: String(offset) });
    if (when === 'upcoming') params.set('includeRegistration', '1');
    try {
      const response = await fetch(`/api/public/v1/tournaments?${params}`, { credentials: 'omit' });
      if (!response.ok) throw new Error('Directory unavailable');
      const result: PublicTournamentDirectoryV1 = await response.json();
      if (id !== request.current) return;
      setItems((current) => offset === 0 ? result.tournaments : [...current, ...result.tournaments]);
      setNextOffset(result.nextOffset);
    } catch {
      if (id === request.current) setFailedOffset(offset);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [when, submitted]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Query changes start an external request with its own loading and pagination state.
    void load();
    return () => { request.current += 1; };
  }, [load]);
  useImperativeHandle(ref, () => ({ refresh: () => load() }), [load]);

  const whenLabel = PERIODS.find((period) => period.value === when)!.label;
  return <div className={styles.follows} aria-busy={loading}>
    {loading && <Callout role="status" body="載入中…" />}
    {failedOffset !== null && <Callout tone="warning" role="status" body="暫時無法連線，請稍後再試。"
      action={<Button type="button" size="sm" variant="secondary" onClick={() => void load(failedOffset)}>重試</Button>}
    />}
    {!loading && failedOffset === null && items.length === 0 && <Callout role="status"
      body={submitted ? `找不到符合的${whenLabel}賽事。` : `目前沒有${whenLabel}的賽事。`}
    />}
    {items.length > 0 && <ul className={styles.followList}>
      {items.map((item) => {
        const boardPath = `/p/${item.code}`;
        const introPath = `${boardPath}/intro`;
        const registration = when === 'upcoming' && item.registrationOpen === true &&
          typeof item.schedulePublished === 'boolean' && item.introPath === introPath;
        // The intro needs its own document response to apply its CSP.
        const RowLink = registration ? 'a' : Link;
        const dateLabel = when === 'upcoming' && Array.isArray(item.dates) ? formatEventDayTitle(item.dates) : '';
        return <li key={item.code}>
          <RowLink className={styles.directoryRow} href={registration ? introPath : boardPath}>
            <div className={styles.rowText}>
              <h3 className={styles.directoryName}>{item.name}</h3>
              <p className={styles.directoryMeta}>{[
                dateLabel || formatEventDateRange(item.startDate, item.endDate),
                item.venue,
              ].filter(Boolean).join(' · ')}</p>
              <div className={styles.directoryBadges}>
                {(!registration || item.schedulePublished) && <StatusBadge status={item.status} />}
                {registration && <StatusBadge status="registration" />}
                {follows.tournaments.some((entry) => entry.code === item.code) &&
                  <Badge tone="neutral" variant="outline" className={styles.joinedBadge}>已加入</Badge>}
              </div>
            </div>
            <Icon name="chevron-right" size={18} className={styles.chevron} />
          </RowLink>
        </li>;
      })}
    </ul>}
    {nextOffset !== null && failedOffset === null && <Button type="button" size="sm" variant="secondary"
      className={styles.loadMore} disabled={loading} onClick={() => void load(nextOffset)}>載入更多</Button>}
  </div>;
}
