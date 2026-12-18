import type { ReactNode } from 'react';
import { matchOutcome } from '@participant/model/outcome';
import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { matchStatusKey } from '@/app/(app)/t/[id]/schedule/model';
import { ScheduleFixture, ScheduleMatchBadges } from '@/app/(app)/t/[id]/schedule/ScheduleMatch';
import { EmptyState } from './EmptyState';
import { DrawScore } from './DrawScore';
import { timelineGroups, timelineStep } from '@/lib/schedule-timeline';
import { Icon } from '@/ds';
import styles from './ScheduleTimeline.module.css';

export function ScheduleTimeline({ views, courts, renderAction, focusedDivisionOrder = null, minutesByStage }: {
  views: readonly MatchView[];
  courts?: readonly { courtNo: number; name: string | null }[];
  focusedDivisionOrder?: number | null;
  renderAction?: (view: MatchView) => ReactNode;
  /** Estimated minutes per match (play plus buffer) for each stage, keyed by stage id. */
  minutesByStage?: ReadonlyMap<string, number>;
}) {
  if (views.length === 0) return <EmptyState icon="calendar-days" title="這個比賽日沒有場次" body="請切換其他比賽日查看賽程。" />;
  // One row is the shortest match on screen (#190); without estimates, one row per start time.
  const groups = timelineGroups(views, minutesByStage ? timelineStep(views, minutesByStage) : null);
  const courtNumbers = [...new Set([...(courts?.map((court) => court.courtNo) ?? []), ...views.flatMap((view) => view.court === null ? [] : [view.court])])].sort((a, b) => a - b);
  const columns: (number | null)[] = [...courtNumbers, ...(views.some((view) => view.court === null) ? [null] : [])];
  const table = (tableCourts: typeof columns, print = false) => <table className={styles.table}>
    <caption className={styles.caption}>時間軸：時間 × 場地</caption>
    <thead><tr><th scope="col" className={styles.corner}>時間 / 場地</th>{tableCourts.map((court) => <th key={court ?? 'unplaced'} scope="col">
      <span>{court === null ? '場地待定' : `場地 ${court}`}</span>{courts?.find((entry) => entry.courtNo === court)?.name && <small>{courts.find((entry) => entry.courtNo === court)?.name}</small>}
    </th>)}</tr></thead>
    <tbody>{groups.map((group) => <tr key={group.key}>
      <th scope="row" className={styles.time} data-current={group.current || undefined}><span>{group.label}</span>{group.current && <small>目前時段</small>}</th>
      {tableCourts.map((court) => <td key={court ?? 'unplaced'} data-current={group.current || undefined}>
        <div className={styles.cellStack}>{group.rows.filter((view) => view.court === court).map((view) => {
          const dimmed = focusedDivisionOrder !== null && view.divisionOrder !== focusedDivisionOrder;
          if (print && dimmed) return null;
          const status = matchStatusKey(view);
          return <article key={view.id} className={`schedule-cell ${styles.match}${status === 'live' ? ' bocce-live-cell' : ''}`} data-dimmed={dimmed || undefined} data-conflicted={view.conflicted || undefined} data-conditional={view.conditional || undefined} aria-label={dimmed ? '其他組別，未選取' : view.fullLabel}>
            <strong className={styles.number}>{view.matchNoLabel ?? '未編號場次'}</strong>
            <ScheduleMatchBadges view={view} />
            <span className={styles.meta} title={view.divisionLabel ?? undefined}>{view.divisionLabel}</span>
            <span className={styles.meta}>{view.stageName} · {view.label}</span>
            <ScheduleFixture view={view} />
            {!view.reserved && <strong className={styles.score}>{matchOutcome(view.scoreEntry) === 'draw' ? <DrawScore score={`${view.scoreEntry.scoreA} : ${view.scoreEntry.scoreB}`} draw /> : <>{view.scoreEntry.scoreA ?? '—'} : {view.scoreEntry.scoreB ?? '—'}</>}</strong>}
            <span className={styles.meta}>{view.timeLabel ?? '時間待定'}
              {view.actualClock && <span data-start-timing style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-1)' }}><Icon name="play" size={12} />實際 {view.actualClock}</span>}
              {' · '}{court === null ? '場地待定' : `場地 ${court}`}</span>
            {!view.reserved && view.availability.kind === 'waiting' && <p className={styles.notice}>{view.availability.reason}</p>}
            {view.availability.kind === 'void' && <p className={styles.notice}>{view.availability.reason}</p>}
            {!print && renderAction && <div className={`no-print ${styles.actions}`}>{renderAction(view)}</div>}
          </article>;
        })}</div>
      </td>)}
    </tr>)}</tbody>
  </table>;

  return <div className={styles.timeline}>
    <p className={`no-print ${styles.hint}`}>{courtNumbers.length} 個場地 · 可上下左右捲動，場次內可調整時間與場地。</p>
    <div className={styles.viewport} role="region" aria-label="時間軸：時間 × 場地" tabIndex={0}>{table(columns)}</div>
    <div className={styles.printTimeline}>{Array.from({ length: Math.ceil(columns.length / 4) }, (_, index) => <section key={index} className={styles.printBlock}>{table(columns.slice(index * 4, index * 4 + 4), true)}</section>)}</div>
  </div>;
}
