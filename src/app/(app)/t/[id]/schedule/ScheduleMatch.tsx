import { matchOutcome } from '@participant/model/outcome';
import { DrawScore } from '@/components/DrawScore';
import { StartTimingBadge } from '@/components/StartTimingBadge';
import type { ReactNode } from 'react';
import { Icon } from '@/ds';
import { MatchCard } from '@/components/MatchCard';
import { StatusBadge } from '@/components/StatusBadge';
import { matchBadges, matchStatusKey, type MatchView } from './model';
import styles from './schedule.module.css';

export function ScheduleMatchBadges({ view }: { view: MatchView }) {
  return <div className={styles.statusBadges}>
    <StatusBadge status={matchStatusKey(view)} />
    <StartTimingBadge timing={view.timing ?? null} overdueWindow={view.overdueWindow ?? null} />
    {view.conditional && <StatusBadge status="cond" />}
    {matchBadges(view).filter((status) => status !== 'cond').map((status) => <StatusBadge key={status} status={status} />)}
  </div>;
}

export function ScheduleFixture({ view }: { view: MatchView }) {
  if (view.reserved) return <span className={styles.waitingReason}>時段預留，尚未配對</span>;
  if (view.walkover) return <span>{view.byeLine}</span>;
  const outcome = matchOutcome({ ...view.scoreEntry, status: matchStatusKey(view) === 'done' ? 'done' : '' });
  return <div className={styles.fixture}>
    {[view.teamA, view.teamB].map((name, index) => {
      const pending = (index === 0 ? view.scoreEntry.teamAId : view.scoreEntry.teamBId) === null;
      const winner = outcome === (index === 0 ? 'a' : 'b');
      return <span key={index} className={styles.team} data-pending={pending || undefined} data-winner={winner || undefined} title={name}>
        <span>{name}</span>{winner && <span className={styles.winner}><Icon name="check" size={12} />勝</span>}
      </span>;
    })}
  </div>;
}

export function ScheduleMatchCard({ view, views, action, dateLabel }: {
  view: MatchView;
  views: readonly MatchView[];
  action?: ReactNode;
  dateLabel?: string;
}) {
  const availability = view.availability;
  const waiting = availability.kind === 'waiting' && !view.reserved;
  const waitsFor = waiting ? availability.dependencies.flatMap((dependency) => {
    // A whole Swiss stage: the reason already says so; no single match number.
    if (dependency.remaining !== undefined) return [];
    const match = views.find((entry) => entry.ref === dependency.matchRef);
    return match?.matchNo == null ? [] : [{ no: match.matchNo }];
  }) : [];
  const note = <>
    {view.reserved && <p>時段預留，尚未配對</p>}
    {waiting && <p>{availability.reason}</p>}
    {view.availability.kind === 'void' && <p>{view.availability.reason}</p>}
    {action && <div className={`no-print ${styles.cardActions}`}>{action}</div>}
  </>;
  if (view.matchNo === null) return <article className={styles.unnumberedCard}>
    <strong>{view.fullLabel}</strong><ScheduleMatchBadges view={view} />
    <span>{view.divisionLabel}</span><ScheduleFixture view={view} />
    {!view.reserved && <strong><DrawScore score={`${view.scoreEntry.scoreA ?? '—'} : ${view.scoreEntry.scoreB ?? '—'}`} draw={matchOutcome({ ...view.scoreEntry, status: matchStatusKey(view) === 'done' ? 'done' : '' }) === 'draw'} /></strong>}
    <span className={styles.waitingReason}>{view.timeLabel ?? '時間待定'}
      {view.actualClock && <span data-start-timing style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)', flexWrap: 'wrap' }}><Icon name="play" size={12} />實際 {view.actualClock}</span>}
      {' · '}{view.court === null ? '場地待定' : `場地 ${view.court}`}</span>{note}
  </article>;
  const outcome = matchOutcome({ ...view.scoreEntry, status: matchStatusKey(view) === 'done' ? 'done' : '' });
  const scoreA = view.reserved ? null : view.scoreEntry.scoreA;
  const scoreB = view.reserved ? null : view.scoreEntry.scoreB;
  return <MatchCard
    no={view.matchNo} status={matchStatusKey(view)} badges={matchBadges(view)}
    timing={view.timing} overdueWindow={view.overdueWindow} actualClock={view.actualClock}
    division={view.divisionLabel ?? undefined} stage={`${view.stageName} · ${view.label}`}
    time={[dateLabel, view.timeLabel].filter(Boolean).join(' · ')}
    court={view.court === null ? undefined : `場地 ${view.court}`}
    teams={view.reserved ? [{ name: '時段預留', pending: true }, { name: '尚未配對', pending: true }] : [
      { name: view.teamA, pending: view.scoreEntry.teamAId === null, score: scoreA, winner: outcome === 'a' },
      { name: view.teamB, pending: view.scoreEntry.teamBId === null, score: scoreB, winner: outcome === 'b' },
    ]}
    waitsFor={waitsFor} note={note}
  />;
}
