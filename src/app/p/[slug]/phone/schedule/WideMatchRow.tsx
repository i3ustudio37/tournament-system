import { matchDisplay, SCHEDULE_DISPLAY } from '../match-display';
import { MatchFeedback } from '../MatchFeedback';
import feedbackStyles from '../feedback.module.css';
import { DrawScore } from '@/components/DrawScore';
import { isFollowedMatch, type ScheduleLine } from '@participant/model/schedule-filter';
import { matchSideDisplayName, type MatchSide } from '@participant/model/view';
import { Badge, FollowMark } from '../now/parts';
import styles from './schedule.module.css';

export function WideMatchRow({ row, followed, first, onTeam, generation }: {
  row: ScheduleLine;
  generation?: number;
  followed: ReadonlySet<string>;
  first: boolean;
  onTeam: (id: string) => void;
}) {
  const marked = isFollowedMatch(row, followed);
  const display = matchDisplay(row, row.lineContext, SCHEDULE_DISPLAY);
  const done = display.badge === 'done';
  const name = (side: MatchSide) => {
    const state = side === row.a ? display.a.state : display.b.state;
    return side.teamId && row.badge !== 'bye'
      ? <button type="button" className={styles.wideTeam} data-state={state} aria-label={`查看 ${side.name} 隊伍資料`} onClick={() => onTeam(side.teamId!)}>{side.name}</button>
      : <span className={styles.wideTeam} data-state={state} style={side.teamId === null ? { color: 'var(--text-muted)' } : undefined}>{matchSideDisplayName(side)}</span>;
  };
  return (
    <div className={`${styles.wideRow} ${feedbackStyles.row}`} data-wide-match={row.id} data-first={first || undefined} data-followed={marked || undefined}>
      <span>{display.matchNo}</span>
      <span>{display.court}</span>
      <span title={display.context}>{display.context}</span>
      {name(row.a)}
      <strong className={styles.wideScore} data-done={display.score ? '' : undefined}>{display.score ? <DrawScore score={display.score} draw={display.draw} /> : 'vs'}</strong>
      {name(row.b)}
      <span className={styles.wideStatus}>
        {marked && <FollowMark />}
        {done && <Badge kind="done" label="已完賽" />}
        {display.badge === 'playing' && <Badge kind="playing" label="進行中" />}
      </span>
      <MatchFeedback generation={generation} />
    </div>
  );
}
