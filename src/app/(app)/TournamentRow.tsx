'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button, Icon, IconButton, SegmentedControl } from '@/ds';
import { Callout } from '@/components/Callout';
import { EmptyState } from '@/components/EmptyState';
import { ProductDialog } from '@/components/ProductDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import { organizerRowActions } from '@/lib/tournaments/organizer-list';
import { defaultTournamentFilter, filterTournaments, type TournamentFilter } from '@/lib/tournaments/status';
import type { TournamentSummary } from '@/lib/tournaments/queries';
import { DeleteTournamentControl } from './DeleteTournamentControl';
import { TournamentShare } from './t/[id]/publish/TournamentShare';
import styles from './TournamentList.module.css';

const FILTERS = [
  { value: 'ongoing', label: '進行中', icon: 'radio', empty: '目前沒有進行中的賽事' },
  { value: 'upcoming', label: '準備中', icon: 'calendar', empty: '目前沒有準備中的賽事' },
  { value: 'ended', label: '已結束', icon: 'flag', empty: '目前沒有已結束的賽事' },
  { value: 'all', label: '全部', icon: 'trophy', empty: '尚無賽事' },
] as const;

/** Local UI state only; all rows come from the original server query. */
export function TournamentList({ tournaments, today, failed = false, initialFilter, initialShareId, specimen = false }: {
  tournaments: TournamentSummary[];
  today: string;
  failed?: boolean;
  initialFilter?: TournamentFilter;
  initialShareId?: string;
  specimen?: boolean;
}) {
  const [selected, setSelected] = useState<TournamentFilter | null>(initialFilter ?? null);
  const [shareId, setShareId] = useState(initialShareId ?? null);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const filter = selected ?? defaultTournamentFilter(tournaments, today);
  const visible = filterTournaments(tournaments, filter, today);
  const empty = FILTERS.find((item) => item.value === filter)!;
  const share = visible.find((tournament) => tournament.id === shareId && tournament.isPublic);
  const closeShare = () => setShareId(null);

  return <div className={styles.listContent} data-organizer-list>
    <div className={styles.pageHeading}>
      <div className={styles.heading}>
        <h1>我的賽事</h1>
      </div>
      <span className={styles.headingActions}><CreateTournamentLink /></span>
    </div>

    {deletedName !== null && <Callout tone="success" title={`已刪除「${deletedName}」。`} />}

    {!failed && <SegmentedControl options={[...FILTERS]} value={filter} size="md"
      onChange={(value) => {
        const option = FILTERS.find((item) => item.value === value);
        if (option) setSelected(option.value);
      }}
      role="group" aria-label="賽事狀態" className={styles.filters} />}

    {failed ? <div role="alert" className={styles.errorPanel}>
      <EmptyState icon="triangle-alert" title="無法載入賽事列表"
        body="連線中斷或服務暫時無法使用，請稍後再試。"
        action={<Button type="button" variant="secondary" iconLeft="rotate-cw" onClick={() => window.location.reload()}>重新整理</Button>} />
    </div> : visible.length === 0 && filter !== 'all' ? <div className={styles.emptyPanel}>
      <EmptyState icon={empty.icon} title={empty.empty} />
    </div> : visible.length === 0 ? <div className={styles.emptyPanel}>
      <EmptyState icon="trophy" title={empty.empty}
        body="建立第一場賽事，接著設定比賽日、場地、組別與隊伍。"
        action={<CreateTournamentLink />} />
    </div> : <ul className={styles.list} aria-label="賽事清單">
      {visible.map((tournament) => <TournamentRow key={tournament.id} tournament={tournament}
        onShare={() => setShareId(tournament.id)}
        onDeleted={() => setDeletedName(tournament.name)}
        specimen={specimen} />)}
    </ul>}
    <div className={styles.shareDialog}>
      <ProductDialog surfaceInset="well" open={share !== undefined} onClose={closeShare} width={520}
        title={share ? `分享 ${share.name}` : ''}
        footer={<Button variant="secondary" type="button" onClick={closeShare}>關閉</Button>}>
        {share && <TournamentShare name={share.name} slug={share.publicSlug} layout="dialog" />}
      </ProductDialog>
    </div>
  </div>;
}

function CreateTournamentLink() {
  return <Link href="/new" style={{
    display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)',
    height: 'var(--control-md)', paddingInline: 'var(--space-5)',
    border: 'var(--border-w) solid transparent', borderRadius: 'var(--radius-md)',
    color: 'var(--on-accent)', background: 'var(--accent)', boxShadow: 'var(--shadow-accent)',
    font: 'var(--fw-bold) var(--fs-sm)/1 var(--font-sans)', letterSpacing: 'var(--ls-tight)',
    whiteSpace: 'nowrap',
  }}><Icon name="plus" size={18} />建立賽事</Link>;
}

export function TournamentRow({ tournament, onShare, onDeleted, specimen = false }: {
  tournament: TournamentSummary;
  onShare?: () => void;
  onDeleted?: () => void;
  specimen?: boolean;
}) {
  const actions = organizerRowActions(tournament);
  const { setupProgress, eventDate, eventEndDate } = tournament;
  const dateText = eventDate
    ? [eventDate, ...(eventEndDate && eventEndDate !== eventDate ? [eventEndDate] : [])].map(shortDateWithWeekday).join(' – ')
    : '尚未設定比賽日';

  return <li className={styles.row}>
    <div className={styles.rowMain}>
      <Link href={`/t/${tournament.id}`} title={tournament.name} className={styles.name}>{tournament.name}</Link>
      <span className={styles.rowCode} title={tournament.publicSlug}>{tournament.publicSlug}</span>
      <div className={styles.venue} title={tournament.venue || '尚未設定地點'}>
        <Icon name="map-pin" size={14} />
        <span>{tournament.venue || '尚未設定地點'}</span>
      </div>
    </div>
    <span className={styles.date}>
      {eventDate ? <time dateTime={eventDate}>{dateText}</time> : dateText}
    </span>
    <span className={styles.teamCount}>{tournament.teamCount} 隊</span>
    <StatusBadge semanticColor status={tournament.isPublic ? 'lifecycle.pub' : 'unpub'} />
    <div className={styles.rowActions}>
      {actions.share ? <>
        <Button variant="ghost" type="button" iconLeft="share-2" onClick={onShare} aria-haspopup="dialog">分享</Button>
        <Link href={actions.settingsHref} className={`${styles.actionLink} ${styles.settingsLink}`}>
          設定
        </Link>
        <Link href={actions.boardHref} className={`${styles.actionLink} ${styles.boardLink}`} aria-label={`主控板：${tournament.name}`}>
          <Icon name="monitor" size={16} />主控板
        </Link>
      </> : <>
        {setupProgress && <div className={styles.progress}>
          <div className={styles.progressTrack} aria-hidden="true">
            {setupProgress.completed.map((done, index) => <i key={index} data-current={index + 1 === setupProgress.number}
              data-done={done} />)}
          </div>
          <span>做到第 {setupProgress.number} 步：{setupProgress.label}</span>
        </div>}
        <Link href={actions.resumeHref} className={styles.actionLink}>
          繼續設定<Icon name="arrow-right" size={18} />
        </Link>
      </>}
      <div>{specimen
        ? <IconButton type="button" icon="trash-2" variant="ghost" size="md"
          aria-label={`刪除 ${tournament.name}`} aria-disabled="true" />
        : <DeleteTournamentControl id={tournament.id} name={tournament.name} onDeleted={onDeleted} />}
      </div>
    </div>
  </li>;
}
