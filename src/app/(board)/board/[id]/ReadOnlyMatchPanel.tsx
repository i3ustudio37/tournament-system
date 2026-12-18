'use client';

import { ProductDialog } from '@/components/ProductDialog';
import { elapsedMinutes, type BoardMatch } from '@/lib/board/model';
import { boardStartTime } from '@/lib/board/start-time';
import styles from './read-only-match-panel.module.css';

/** Chart inspection has no mutation callbacks or action imports. */
export function ReadOnlyMatchPanel({ match, now, onClose }: { match: BoardMatch; now: number; onClose: () => void }) {
  const done = match.boardStatus === 'dn';
  const start = boardStartTime(match.actualStartedAt);
  return <div className={`${styles.host} ${done ? styles.done : ''}`} data-read-only-match-panel><ProductDialog boardKeyboard compactControls open width={600} onClose={onClose} title={<span className={styles.header}>
    <span className={styles.number}>{match.court ?? '—'}</span>
    <span className={styles.meta}>
      <span className={styles.caption}>{match.divisionName} {match.roundLabel} · {match.matchNoLabel}</span>
      <span className={done ? styles.result : styles.teams}>{done ? ([['a', match.teamA, match.scoreA], ['b', match.teamB, match.scoreB]] as const).map(([side, name, score]) => {
        const win = side === 'a' ? (match.scoreA ?? 0) > (match.scoreB ?? 0) : (match.scoreB ?? 0) > (match.scoreA ?? 0);
        return <span className={styles.resultRow} key={side}><span className={win ? styles.winner : styles.loser}>{name}</span><b className={win ? styles.winner : styles.loser}>{score}</b></span>;
      }) : <><span>{match.teamA}</span><span>{match.teamB}</span></>}</span>
      {!done && <span className={styles.minutes}><em>{start && <span className={styles.start}>{start} 開始・</span>}已進行</em><b>{elapsedMinutes(match.actualStartedAt, now)}</b><small>分</small></span>}
    </span>
  </span>} /></div>;
}
