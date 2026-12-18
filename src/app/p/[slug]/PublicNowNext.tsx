import { matchCourtLabel } from '@participant/model/court-label';
import { StartTimingBadge } from '@/components/StartTimingBadge';
import { Badge, Icon } from '@/ds';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';

import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { formatEventDate } from '@/lib/tournaments/format';
import { NOW_NEXT_TITLE, formatNowSlot, type NowSlot, type PendingSwissRound } from '@participant/model/now';
import { CompactFixture } from './CompactFixture';
import { PendingSwissList } from './phone/now/parts';
import styles from './board.module.css';

export interface PublicNowNextProps {
  /** Every match being played, in court order (`selectPublicNowRounds`). */
  now: readonly MatchView[];
  /** The earliest unstarted time slot, in court order. */
  next: readonly MatchView[];
  courtNames?: ReadonlyMap<number, string | null>;
  nextSlot?: NowSlot;
  pendingSwiss?: readonly PendingSwissRound[];
  matchDates?: ReadonlyMap<string, string>;
  eventDays?: readonly { date: string; dayOrder: number }[];
  complete?: boolean;
}

function matchDayLabel(
  date: string | undefined,
  eventDays: readonly { date: string; dayOrder: number }[],
): string | null {
  if (eventDays.length < 2 || date === undefined) return null;
  const dayOrder = eventDays.find((day) => day.date === date)?.dayOrder;
  const formattedDate = formatEventDate(date);

  return [dayOrder === undefined ? null : `第 ${dayOrder} 天`, formattedDate]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

function Fixture({
  view,
  courtName,
  current,
  dayLabel,
  showScheduledTime,
}: {
  view: MatchView;
  courtName?: string | null;
  current: boolean;
  dayLabel: string | null;
  showScheduledTime: boolean;
}) {
  const scoreA = view.scoreEntry.scoreA;
  const scoreB = view.scoreEntry.scoreB;
  const displayedScoreA = scoreA ?? '—';
  const displayedScoreB = scoreB ?? '—';
  const timeLabel = view.timeLabel ?? '時間待定';
  const timeIsEstimated = view.timeLabel !== null && !view.exactTime;

  return (
    <div className={styles.matchCard}>
      <div className={styles.matchTopline}>
        <span className={styles.matchMeta}>
          {[matchCourtLabel(view.court, courtName, '場地待定'), view.divisionName, view.fullLabel].filter(Boolean).join(' · ')}
        </span>
        <span className={styles.matchDetails}>
          <StatusBadge status={current ? 'live' : 'sched'} />
          <StartTimingBadge timing={view.timing ?? null} overdueWindow={view.overdueWindow ?? null} />
        </span>
      </div>

      <div className={styles.fixture}>
        <div className={styles.scoreLine} aria-label={current ? `目前比分 ${displayedScoreA} 比 ${displayedScoreB}` : undefined}>
          <div className={styles.teamScoreRow}><span title={view.teamA} data-team-id={view.scoreEntry.teamAId ?? undefined}>{view.teamA}</span><strong className={styles.score}>{current ? displayedScoreA : '—'}</strong></div>
          <div className={styles.teamScoreRow}><span title={view.teamB} data-team-id={view.scoreEntry.teamBId ?? undefined}>{view.teamB}</span><strong className={styles.score}>{current ? displayedScoreB : '—'}</strong></div>
        </div>
      </div>

      <div className={styles.matchDetails}>
        {dayLabel !== null && <span className={styles.matchCourt}>{dayLabel}</span>}
        {showScheduledTime && <span
          className={`${styles.matchTime} ${timeIsEstimated ? styles.matchTimeEstimated : ''}`}
          aria-label={timeIsEstimated ? `預估開賽時間 ${timeLabel}` : `開賽時間 ${timeLabel}`}
        >
          <Icon name="clock" size={14} /><span>{timeLabel}</span>
          {timeIsEstimated && <span className={styles.estimateLabel}>估算</span>}
        </span>}
        {view.actualClock != null && <span data-start-timing className={styles.matchTime}><Icon name="play" size={12} />實際 {view.actualClock}</span>}
      </div>
    </div>
  );
}

function FixtureList({
  views,
  courtNames,
  current,
  eventDays,
  matchDates,
  slot,
}: {
  views: readonly MatchView[];
  courtNames?: PublicNowNextProps['courtNames'];
  current: boolean;
  eventDays: readonly { date: string; dayOrder: number }[];
  matchDates?: ReadonlyMap<string, string>;
  slot?: NowSlot;
}) {
  return (
    <ul className={styles.nowList}>
      {views.map((view) => {
        const courtName = view.court === null ? undefined : courtNames?.get(view.court);
        const estimate = slot?.mixedPrecision && !view.exactTime ? `約 ${slot.clock}` : null;
        return (
          <li key={view.id} className={styles.nowItem} data-my-team-row>
            <CompactFixture view={view} courtName={courtName} status={current ? 'live' : 'sched'} score={current} />
            <Fixture view={view} courtName={courtName} current={current} dayLabel={matchDayLabel(matchDates?.get(view.id), eventDays)} showScheduledTime={estimate === null} />
            {estimate && <Badge tone="neutral" size="sm" style={{ margin: '0 var(--space-4) var(--space-2)' }}>{estimate}</Badge>}
          </li>
        );
      })}
    </ul>
  );
}

export function PublicNowNext({
  now, next, courtNames, nextSlot, pendingSwiss = [], matchDates, eventDays = [], complete = false,
}: PublicNowNextProps) {
  const hasPending = pendingSwiss.length > 0;
  if (now.length === 0 && next.length === 0 && !hasPending) {
    return (
      <div className={`${styles.nowSections} ${styles.nowEmpty}`}>
        <EmptyState
          icon={complete ? '5071-finish-flag' : '5071-now-empty'}
          title={complete ? '全部比賽已結束' : '目前沒有進行中或已就緒的場次'}
          body={complete ? '到排名分頁查看排名與最終名次。' : '主辦單位更新賽程或前一場結束後，這裡會顯示最新場次。'}
        />
      </div>
    );
  }

  return (
    <div className={styles.nowSections}>
      {(now.length > 0 || next.length > 0) && <section className={`${styles.nowSection} ${styles.nowLive}`} aria-labelledby="public-now-live">
        <h2 id="public-now-live" className={styles.nowHeading}>
          進行中 <span className={`tnum ${styles.nowCount}`}>{now.length}</span>
        </h2>
        {now.length === 0
          ? <p className={styles.muted}>目前沒有進行中的比賽。</p>
          : <FixtureList courtNames={courtNames} views={now} current eventDays={eventDays} matchDates={matchDates} />}
      </section>}
      <div className={`${styles.nowSection} ${styles.nowNext}`}>
        <PendingSwissList rounds={pendingSwiss} />
        {(next.length > 0 || !hasPending) && <section className={styles.nowSection} aria-labelledby="public-now-next">
          <h2 id="public-now-next" className={styles.nowHeading}>{NOW_NEXT_TITLE}</h2>
          {nextSlot && <p className={`tnum ${styles.muted}`}>{formatNowSlot(nextSlot)}</p>}
          {next.length === 0
            ? <p className={styles.muted}>目前沒有已就緒的下一輪場次。</p>
            : <FixtureList courtNames={courtNames} views={next} current={false} eventDays={eventDays} matchDates={matchDates} slot={nextSlot} />}
        </section>}
      </div>
    </div>
  );
}
