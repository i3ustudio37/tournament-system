import { TeamName } from '../info/TeamPanel';
import { cardDisplay } from '@participant/model/matchDisplay';
import { isFollowedMatch } from '@participant/model/schedule-filter';
import type { MatchRow } from '@participant/model/view';
import { Badge, FollowMark } from '../now/parts';
import styles from './bracket.module.css';

const EMPTY: ReadonlySet<string> = new Set();

function Side({ teamId, name, hint, winner, align = 'start' }: { teamId: string | null; name: string; hint: string | null; winner: boolean; align?: 'start' | 'end' }) {
  return (
    <div className={styles.side} data-align={align}>
      <span className={styles.sideName} data-winner={winner ? '' : undefined}><TeamName teamId={teamId}>{name}</TeamName></span>
      {hint && <span className={styles.sideHint}>{hint}</span>}
    </div>
  );
}

/** 一場比賽的卡片（同 App `MatchCard`）：時間與場地、說明行、兩隊與比分、標籤（追蹤、狀態、若需要才打）。 */
export function MatchCard({ row, followed = EMPTY }: { row: MatchRow; followed?: ReadonlySet<string> }) {
  const { court, meta } = cardDisplay(row);
  const marked = isFollowedMatch(row, followed);

  return (
    <article className={styles.matchCard} data-followed={marked ? '' : undefined} data-match-card={row.id}>
      <div className={styles.topline}>
        <span className={`${styles.time} tnum`}>{row.time}</span>
        <span className={styles.court}>{court}</span>
      </div>
      <p className={styles.cardMeta}>{meta}</p>
      {row.badge !== 'reserved'
        ? (
          <div className={styles.fixture}>
            <Side teamId={row.a.teamId} name={row.a.name} hint={row.a.hint} winner={row.a.winner} />
            <span className={`${styles.fixtureScore} tnum`}>{row.score ?? 'vs'}</span>
            <Side teamId={row.b.teamId} name={row.b.name} hint={row.b.hint} winner={row.b.winner} align="end" />
          </div>
        )
        : <p className={styles.cardMeta}>時段預留，尚未配對</p>}
      <div className={styles.badges}>
        {marked && <FollowMark />}
        <Badge kind={row.badge} label={row.badgeLabel} />
        {row.conditional && <Badge kind="other" label="若需要才打" />}
      </div>
    </article>
  );
}
