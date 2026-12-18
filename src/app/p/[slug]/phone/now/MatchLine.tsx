import { matchDisplay } from '../match-display';
import { MatchFeedback } from '../MatchFeedback';
import feedbackStyles from '../feedback.module.css';
import { DrawScore } from '@/components/DrawScore';
import { matchSideDisplayName, type MatchRow, type MatchSide } from '@participant/model/view';
import { isFollowedMatch } from '@participant/model/schedule-filter';
import { Badge, FollowMark } from './parts';
import styles from './now.module.css';

const EMPTY: ReadonlySet<string> = new Set();

/** 共用精簡兩行列（同 App `MatchLine`）；時間由外層區段標題顯示。 */
export function MatchLine({
  row,
  generation,
  context,
  followed = EMPTY,
  first = false,
  showScore = false,
  showResult = false,
  scoreAtEnd = false,
  showDone = false,
  onTeam,
}: {
  onTeam?: (id: string) => void;
  row: MatchRow;
  generation?: number;
  context: string;
  followed?: ReadonlySet<string>;
  first?: boolean;
  showScore?: boolean;
  showResult?: boolean;
  scoreAtEnd?: boolean;
  showDone?: boolean;
}) {
  const marked = isFollowedMatch(row, followed);
  const display = matchDisplay(row, context, { showScore, showResult, scoreAtEnd, showDone });
  const teamState = (side: MatchSide) => (side === row.a ? display.a.state : display.b.state);
  // The schedule uses the score-at-end layout. Now keeps its compact labels.
  const teamName = (side: MatchSide) => side.teamId && row.badge !== 'bye' && onTeam
    ? <button type="button" className={`${styles.text} ${styles.team} ${styles.teamButton}`} data-state={teamState(side)} aria-label={`查看 ${side.name} 隊伍資料`} onClick={(event) => { event.stopPropagation(); onTeam(side.teamId!); }}><span className={styles.teamName}>{side.name}</span></button>
    : <span className={`${styles.text} ${styles.team}`} data-state={teamState(side)} style={scoreAtEnd && side.teamId === null ? { color: 'var(--text-muted)' } : undefined}>{scoreAtEnd ? matchSideDisplayName(side) : side.name}</span>;
  const scoreShown = !scoreAtEnd && display.score;

  return (
    <div className={`${styles.row} ${feedbackStyles.row}`} data-match-id={row.id} data-first={first || undefined} data-followed={marked || undefined}>
      <div className={styles.line}>
        <span className={`${styles.text} ${styles.meta}`}>
          {[display.matchNo, display.context].filter(Boolean).join(' · ')}
        </span>
        <span className={styles.marks}>
          {marked && <FollowMark />}
          {display.badge === 'done' && <Badge kind="done" label="已完賽" />}
          {display.badge === 'playing' && <Badge kind="playing" label="進行中" />}
        </span>
      </div>
      <div className={styles.line}>
        <span className={`${styles.text} ${styles.muted}`}>{display.court}</span>
        {teamName(row.a)}
        <span className={`${styles.text} ${scoreShown ? styles.score : styles.muted}`}>{scoreShown ? <DrawScore score={display.score!} draw={display.draw} /> : 'vs'}</span>
        {teamName(row.b)}
        {scoreAtEnd && display.score && (
          <span className={`${styles.text} ${styles.score} ${styles.end}`}><DrawScore score={display.score!} draw={display.draw} /></span>
        )}
      </div>
      <MatchFeedback generation={generation} />
    </div>
  );
}
