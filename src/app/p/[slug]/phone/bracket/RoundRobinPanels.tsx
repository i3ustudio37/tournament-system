'use client';

import { matchCourtLabel } from '@participant/model/court-label';
import { TeamName, useTeamEntry } from '../info/TeamPanel';
import { confirmationText } from '../standings/confirmation-text';
import { RankScroll } from '../standings/RankParts';
import rankStyles from '../standings/standings.module.css';
import { rankColumns } from '@participant/model/rankColumns';

import { cycleLabel } from '@/app/(app)/t/[id]/bracket/RoundRobinCycleScore';
import type { RoundRobinCell, RoundRobinGroup } from '@participant/model/bracket';
import type { MatchRow, StandingsTable } from '@participant/model/view';
import { PublicBoardLink } from '../../PublicBoardLink';
import { BottomSheet } from '../BottomSheet';
import { Badge, FollowMark } from '../now/parts';
import styles from './bracket.module.css';

/** 組內座位號（和圖上、表上的種子圓同一個數字）；不在組內是 0。 */
const seat = (group: RoundRobinGroup, teamId: string | null) => group.teams.findIndex((team) => team.teamId === teamId) + 1;

type MatchPanelProps = {
  group: RoundRobinGroup;
  followed: ReadonlySet<string>;
  onClose: () => void;
} & ({
  match: MatchRow;
  /** 組字母；只有一組時沒有。 */
  chip: string | null;
} | {
  pair: { row: number; column: number; cells: (RoundRobinCell | null)[] };
});

function matchTeams(match: MatchRow, group: RoundRobinGroup, followed: ReadonlySet<string>, firstTeamId?: string) {
  const sides = [match.a, match.b];
  const order = firstTeamId === match.b.teamId ? [1, 0] : [0, 1];
  const scores = match.badge === 'done' || (firstTeamId !== undefined && match.badge === 'playing')
    ? match.score?.split(' : ')
    : undefined;
  return (
    <div className={styles.detailCard} data-match-detail data-draw={match.outcome === 'draw' || undefined}>
      {order.map(index => {
        const side = sides[index];
        const mine = side.teamId !== null && followed.has(side.teamId);
        const loser = match.badge === 'done' && match.outcome !== 'draw' && !side.winner;

        return (
          <div key={index} className={styles.detailTeam} data-followed={mine ? '' : undefined} data-loser={loser ? '' : undefined}>
            <span className={styles.detailName}><TeamName teamId={side.teamId}>{seat(group, side.teamId)}. {side.name}</TeamName></span>
            {mine && <FollowMark />}
            <span className={styles.detailScore} data-draw={match.outcome === 'draw' || undefined}>{scores?.[index] ?? '–'}</span>
          </div>
        );
      })}
      {match.outcome === 'draw' && <span className={styles.drawMark}>和</span>}
    </div>
  );
}

/** 圖上的連線顯示該場，表格中的配對依循環列出各場。 */
export function MatchPanel(props: MatchPanelProps) {
  const { group, followed, onClose } = props;
  if ('pair' in props) {
    const { row, column, cells } = props.pair;
    const a = group.teams[row], b = group.teams[column];
    return (
      <BottomSheet title={`${a.name} 對 ${b.name}`} onClose={onClose}>
        <ol className={`${styles.panelStack} ${styles.cycleMatches}`}>
          {cells.map((cell, index) => {
            if (!cell) return null;
            const match = cell.row;
            return <li key={cell.matchId}>
              <div className={styles.cycleMatchHeading}>
                <h3>{[cycleLabel(index + 1), match.matchNo?.replace(/^場次 (.+)$/, '第 $1 場'),
                  matchCourtLabel(match.courtNo, match.courtName, null)].filter(Boolean).join(' · ')}</h3>
                {match.badge === 'playing' && <Badge kind="playing" label="進行中" />}
              </div>
              {matchTeams(match, group, followed, a.teamId)}
            </li>;
          })}
        </ol>
      </BottomSheet>
    );
  }

  const { match, chip } = props;
  const playing = match.badge === 'playing';
  const title = [match.matchNo?.replace(/^場次 /, '#'), matchCourtLabel(match.courtNo, match.courtName, null), playing ? null : match.time].filter(Boolean).join(' · ');
  const context = [match.context.split(' · ').pop(), chip ? `${chip} 組` : null, playing ? `${match.time} 開始` : match.badge !== 'done' ? '未開始' : null].filter(Boolean).join(' · ');

  return (
    <BottomSheet title={title} accessory={playing ? <Badge kind="playing" label="進行中" /> : null} onClose={onClose}>
      <div className={styles.panelStack}>
        <p className={styles.panelMeta}>{context}</p>
        {matchTeams(match, group, followed)}
      </div>
    </BottomSheet>
  );
}

/** 排名面板（同 App）：這一組的正式積分榜（勝／敗／分差／得分／商率），追蹤的隊底色；「前往排名分頁」連到排名分頁。 */
export function RankPanel({ group, chip, table, followed, standingsHref, onClose }: {
  group: RoundRobinGroup;
  chip: string | null;
  table: StandingsTable | undefined;
  followed: ReadonlySet<string>;
  /** 此組別、階段與分組的排名連結。 */
  standingsHref: string;
  onClose: () => void;
}) {
  const columns = rankColumns(table?.rows ?? []);
  const rankRows = (table?.rows ?? []).map(row => ({ key: row.teamId, teamId: row.teamId, team: row.team, rank: row.rank, label: '', adjustment: row.adjustment, standing: row }));
  return (
    <BottomSheet title={chip ? `${chip} 組排名` : '排名'} onClose={onClose}>
      <div className={styles.panelStack}>
        {table?.confirmation && <p className={styles.panelMeta} data-rank-confirmation>{confirmationText(table.confirmation)}</p>}
        <RankScroll rows={rankRows}>
          <div className={rankStyles.head} data-head>
            <span className={rankStyles.cRank} /><span className={rankStyles.cTeam}>隊伍</span>
            {columns.map(col => <span key={col.label} className={rankStyles.cNum} style={{ width: `var(--rank-${col.label})` }}>{col.label}</span>)}
          </div>
          {table?.rows.map((row) => {
            const note = [row.tied ? '並列' : null, row.resolution, row.adjustment, row.decidedBy !== row.resolution ? row.decidedBy : null].filter(Boolean).join('，');

            return (
              <RankEntry key={row.teamId} teamId={row.teamId} className={rankStyles.row} style={{ height: 36 }} data-numeric data-rank-row={row.teamId} data-followed={followed.has(row.teamId) ? '' : undefined}>
                <span className={rankStyles.cRank}>{row.rank}</span>
                <span className={rankStyles.team}><span className={rankStyles.teamName}>{seat(group, row.teamId)}. {row.team}{note !== '' && <span className={styles.srOnly}>（{note}）</span>}</span></span>
                {columns.map(col => <span key={col.label} className={rankStyles.cNum} style={{ width: `var(--rank-${col.label})` }}>{col.value(row)}</span>)}
              </RankEntry>
            );
          })}
        </RankScroll>
        <PublicBoardLink href={standingsHref} className={styles.panelButton} onClick={onClose}>前往排名分頁</PublicBoardLink>
      </div>
    </BottomSheet>
  );
}

function RankEntry({ teamId, ...props }: { teamId: string } & React.HTMLAttributes<HTMLDivElement>) {
  const entry = useTeamEntry(teamId);
  return <div {...props} {...entry} />;
}
