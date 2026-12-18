import { matchCourtLabel } from '@participant/model/court-label';
import { matchOutcome } from '@participant/model/outcome';
import { DrawScore } from '@/components/DrawScore';
import { StartTimingBadge } from '@/components/StartTimingBadge';
import { StatusBadge } from '@/components/StatusBadge';

import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import type { StatusKey } from '@/lib/ui/status';
import styles from './board.module.css';

/**
 * The phone layout of a match, shared by 現在 and 賽程: two lines.
 *
 * Court, division, match number and status on the first; the teams either side
 * of the score (or `vs`) on the second, so the score sits in one column down the
 * list. Wider screens show the existing card instead; the caller renders both
 * and the stylesheet picks one.
 *
 * `score` decides between the score and `vs`: 現在 shows it for matches being
 * played, 賽程 for matches being played or over. A finished match marks its
 * winner with ✓勝.
 */
export function CompactFixture({
  view,
  courtName,
  status,
  score,
}: {
  view: MatchView;
  courtName?: string | null;
  status: StatusKey;
  score: boolean;
}) {
  const scoreA = view.scoreEntry.scoreA ?? '—';
  const scoreB = view.scoreEntry.scoreB ?? '—';
  const outcome = matchOutcome({ ...view.scoreEntry, status: status === 'done' ? 'done' : '' });
  const winnerA = outcome === 'a';
  const winnerB = outcome === 'b';
  // A match that is over no longer shows when it was due to start (#196).
  const timing = status === 'done' ? null : view.timing ?? null;
  const info = status === 'done'
    ? [view.divisionName ?? view.stageName, view.matchNo === null ? view.matchNoLabel : `#${view.matchNo}`, view.actualClock ?? view.timeLabel]
    : [view.divisionName ?? view.stageName, view.matchNoLabel ?? view.label];
  const winner = (won: boolean, lost: boolean) =>
    won ? { 'data-winner': true } : lost ? { 'data-loser': true } : {};

  return (
    <div className={styles.compactFixture}>
      <div className={styles.compactMeta}>
        <span className={styles.compactCourt}>{matchCourtLabel(view.court, courtName, '場地待定')}</span>
        <span className={styles.compactInfo}>
          {info.filter(Boolean).join(' · ')}
          {status !== 'done' && view.actualClock != null && ` · 實際 ${view.actualClock}`}
        </span>
        <span className={styles.compactBadges}>
          <StatusBadge status={status} label={status === "done" ? "已完賽" : undefined} />
          <StartTimingBadge timing={timing} overdueWindow={view.overdueWindow ?? null} />
          {view.conditional && <StatusBadge status="cond" label="若需要才打" />}
        </span>
      </div>
      {view.reserved ? (
        <div className={styles.compactTeams}>
          <span className={styles.compactReserved}>時段預留，尚未配對</span>
        </div>
      ) : (
        <div className={styles.compactTeams}>
          <span className={styles.compactTeamA} data-team-id={view.scoreEntry.teamAId ?? undefined} title={view.teamA} {...winner(winnerA, winnerB)}>
            {winnerA && <span className={styles.compactWin}>✓勝 </span>}{view.teamA}
          </span>
          {score
            ? <strong className={styles.compactScore} aria-label={`${status === 'live' ? '目前比分' : '比分'} ${scoreA} 比 ${scoreB}`}>{outcome === 'draw' ? <DrawScore score={`${scoreA} : ${scoreB}`} draw /> : <><span>{scoreA}</span><span aria-hidden="true">:</span><span>{scoreB}</span></>}</strong>
            : <span className={styles.compactVersus}>vs</span>}
          <span className={styles.compactTeamB} data-team-id={view.scoreEntry.teamBId ?? undefined} title={view.teamB} {...winner(winnerB, winnerA)}>
            {view.teamB}{winnerB && <span className={styles.compactWin}> ✓勝</span>}
          </span>
        </div>
      )}
    </div>
  );
}
