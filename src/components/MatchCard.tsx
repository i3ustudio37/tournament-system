import { matchOutcome } from '@participant/model/outcome';
import type { ReactNode } from 'react';
import { StartTimingBadge, type StartTimingBadgeProps } from './StartTimingBadge';
import { Icon } from '@/ds';
import type { StatusKey } from '@/lib/ui/status';
import { StatusBadge } from './StatusBadge';
import styles from './MatchCard.module.css';

export interface MatchCardTeam {
  name: string;
  organization?: string;
  pending?: boolean;
  score?: number | null;
  winner?: boolean;
}

export interface MatchCardProps {
  no: number;
  status: StatusKey;
  badges?: readonly StatusKey[];
  timing?: Extract<StatusKey, 'early' | 'late' | 'overdue'> | null;
  overdueWindow?: StartTimingBadgeProps['overdueWindow'];
  actualClock?: string | null;
  division?: string;
  stage?: string;
  time?: string;
  dateTime?: string;
  court?: string;
  teams: readonly [MatchCardTeam, MatchCardTeam];
  waitsFor?: readonly { no: number; href?: string }[];
  note?: ReactNode;
  dashed?: boolean;
  id?: string;
}

/** Display-only: callers resolve participants, scores and winner beforehand. */
export function MatchCard({
  no, status, badges = [], timing, overdueWindow, actualClock, division, stage, time, dateTime, court, teams,
  waitsFor = [], note, dashed = status === 'cond' || badges.includes('cond'), id,
}: MatchCardProps) {
  const draw = matchOutcome({ status: status === 'done' ? 'done' : '', scoreA: teams[0].score ?? null, scoreB: teams[1].score ?? null }) === 'draw';
  const meta = [division, stage].filter(Boolean).join(' · ');
  return (
    <article id={id} aria-label={`場次 ${no}`} className={`${styles.root}${dashed ? ` ${styles.dashed}` : ''}`}>
      <div className={styles.header}>
        <span className={styles.number}>場次 {no}</span>
        <div className={styles.badges}>
          <StatusBadge status={status} />
          <StartTimingBadge timing={timing ?? null} overdueWindow={overdueWindow ?? null} />
          {badges.includes('cond') && <StatusBadge status="cond" />}
          {badges.filter((badge) => badge !== 'cond').map((badge, index) => <StatusBadge key={`${badge}-${index}`} status={badge} />)}
        </div>
      </div>
      {meta && <span title={meta} className={styles.meta}>{meta}</span>}
      <div className={styles.teams} data-draw={draw || undefined}>
        {teams.map((team, index) => (
          // The other side has won: this side is the loser and reads grey (#193).
          <div key={index} className={`${styles.team}${team.pending ? ` ${styles.pending}` : ''}${!team.winner && teams.some((other) => other.winner) ? ` ${styles.loser}` : ''}`}>
            <div className={styles.teamCopy}>
              {team.winner
                ? <strong title={team.name} className={styles.teamName}>{team.name}</strong>
                : <span title={team.name} className={styles.teamName}>{team.name}</span>}
              {team.organization && <span title={team.organization} className={styles.organization}>{team.organization}</span>}
            </div>
            {team.winner && <span className={styles.winner}><Icon name="check" className={styles.smallIcon} />勝</span>}
            <span className={styles.score} data-draw={draw || undefined} aria-label={`${team.name} 比分 ${team.score ?? '未記錄'}`}>{team.score ?? '—'}</span>
          </div>
        ))}
        {draw && <span className={styles.drawMark}>和</span>}
      </div>
      <div className={styles.details}>
        <span><Icon name="clock" className={styles.smallIcon} /><time dateTime={dateTime}>{time || '時間待定'}</time></span>
        {actualClock && <span data-start-timing><Icon name="play" size={12} className={styles.smallIcon} />實際 {actualClock}</span>}
        <span><Icon name="map-pin" className={styles.smallIcon} />{court || '場地待定'}</span>
      </div>
      {waitsFor.length > 0 && (
        <div className={styles.waits}>
          <Icon name="hourglass" className={styles.smallIcon} color="var(--warning)" />等待
          {waitsFor.map((match) => match.href
            ? <a key={match.no} href={match.href}>場次 {match.no}</a>
            : <span key={match.no}>場次 {match.no}</span>)}
          結束
        </div>
      )}
      {note && <div className={styles.note}>{note}</div>}
    </article>
  );
}
