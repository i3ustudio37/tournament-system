import { TeamName, useTeamEntry } from '../info/TeamPanel';
import type { ReactNode, CSSProperties } from 'react';
import { SWISS_RANK_LABELS } from '@participant/model/view';
import { rankColumns, type RankColumn } from '@participant/model/rankColumns';
import { TIE_PLAYOFF_OR_LOT_NOTICE } from '@/lib/stages/ranking-text';
import { Icon } from '@/ds';
import { podium, type RankDivision, type RankRow } from '@participant/model/rankView';
import { FollowMark } from '../now/parts';
import { rankLabel, standingDetail } from './rank-text';
import styles from './standings.module.css';

/** 表頭與所有資料列共用一個捲動區；左側名次與隊伍固定。 */
export function RankScroll({ rows, wide = false, numeric = true, columns, children }: {
  rows: RankRow[]; wide?: boolean; numeric?: boolean; columns?: RankColumn[]; children: ReactNode;
}) {
  if (!numeric) return <>{children}</>;
  const layout = columns ?? rankColumns(rows.flatMap(row => row.standing ? [row.standing] : []), wide);
  const style = Object.fromEntries([
    ['--rank-default-place', wide ? 'var(--space-10)' : 'calc(var(--space-6) + var(--space-1))'],
    ['--rank-numbers', `${layout.reduce((sum, c) => sum + c.width, 0)}px`],
    ...layout.map(c => [`--rank-${c.label}`, `${c.width}px`]),
  ]) as CSSProperties;
  return <div className={styles.rankViewport} data-swiss-rank={columns !== undefined || undefined} style={style}><div className={styles.rankScroll} data-rank-scroll tabIndex={0}>{children}</div></div>;
}

export function RankTableHead({ expanded, wide = false, draws = false, columns, table = false, namesOnly = false }: {
  expanded: boolean; wide?: boolean; draws?: boolean; columns?: RankColumn[]; table?: boolean; namesOnly?: boolean;
}) {
  const headings = columns ?? [...(draws ? ['賽', '積分'] : []), '勝', ...(draws ? ['和'] : []), '敗', ...(wide ? ['得分', '失分'] : []), '分差', ...(!wide ? ['得分'] : []), '商率']
    .map((label) => ({ label, accessibleLabel: undefined }));
  const role = table ? 'columnheader' : undefined;
  return <div className={styles.head} data-expanded={expanded || undefined} role={table ? 'row' : undefined}>
    <span className={styles.cRank} role={role}>名次</span><span className={styles.cTeam} role={role}>隊伍</span>
    {!namesOnly && headings.map(({ label, accessibleLabel }) => <span key={label} className={styles.cNum} role={role}
      aria-label={table ? accessibleLabel : undefined} style={{ width: `var(--rank-${label})` }}>
      {!table && accessibleLabel ? <><span className="sr-only">{accessibleLabel}</span><span aria-hidden="true">{label}</span></> : label}
    </span>)}
  </div>;
}

/** 一列名次（同 App `RankTableRow`）。 */
export function RankTableRow({
  row,
  followed,
  numeric,
  expanded,
  rowHeight,
  wide = false,
  pending = false,
  columns,
  table = false,
  namesOnly = false,
  swiss = columns !== undefined,
}: {
  row: RankRow;
  followed: ReadonlySet<string>;
  numeric: boolean;
  expanded: boolean;
  rowHeight: number;
  wide?: boolean;
  pending?: boolean;
  columns?: RankColumn[];
  table?: boolean;
  namesOnly?: boolean;
  swiss?: boolean;
}) {
  const entry = useTeamEntry(row.teamId, pending || table);
  const marked = row.teamId !== null && followed.has(row.teamId);
  const standing = row.standing;
  const detail = standing && swiss && standing.decidedBy === '小分差'
    ? { ...standing, decidedBy: SWISS_RANK_LABELS.pd }
    : standing;
  const narrowDetail = detail && !wide ? standingDetail(detail) : null;
  const wideDecision = detail && wide && swiss && detail.decidedBy === '對戰關係' ? '以對戰關係分開' : null;
  const description = detail ? [rankLabel(detail), narrowDetail, wideDecision].filter(Boolean).join('，') : row.label;
  const role = table ? 'cell' : undefined;
  const tieMark = standing?.resolution ?? (standing?.tiedPending ? '並列' : null);

  return (
    <div
      role={table ? 'row' : 'group'}
      {...entry}
      aria-label={table ? undefined : `${description}，${row.team}${row.adjustment ? `，${row.adjustment}` : ''}${marked ? '（追蹤）' : ''}`}
      className={styles.row}
      style={table ? { minHeight: rowHeight } : { height: rowHeight }}
      data-swiss-standing={table ? row.teamId : undefined}
      data-followed={marked || undefined}
      data-expanded={expanded || undefined}
      data-numeric={numeric || undefined}
      data-pending={pending || undefined}
    >
      <span className={styles.cRank} role={role}>{pending ? '' : row.rank ?? '—'}{!table && tieMark !== null && <span className={styles.tieMark} data-rank-tie-mark>{tieMark}</span>}</span>
      <span className={styles.team} role={role}>
        <span className={styles.teamName}>{table ? <TeamName teamId={row.teamId}>{row.team}</TeamName> : row.team}</span>
        {marked && <FollowMark />}
      </span>
      {!namesOnly && numeric && standing && (
        <>
          {(columns ?? rankColumns([standing], wide)).map(col => <span key={col.label} className={styles.cNum} role={role} style={{ width: `var(--rank-${col.label})` }}>{col.value(standing)}</span>)}
        </>
      )}
    </div>
  );
}

/** 總排名頒獎台（同 App `Podium`）：並列疊在同一階，空階只留外框。 */
export function RankPodium({ division, followed }: { division: RankDivision; followed: ReadonlySet<string> }) {
  const places = podium(division);
  if (!places.length) return null;

  return (
    <>
      <div className={styles.podium} data-rank-podium>
        {places.sort((a, b) => [2, 1, 3].indexOf(a.rank) - [2, 1, 3].indexOf(b.rank)).map(({ rank, teams }) => {
          const marked = teams.some((row) => row.teamId !== null && followed.has(row.teamId));

          return (
            <div key={rank} className={styles.place} data-rank={rank} aria-hidden={teams.length === 0 || undefined}>
              {rank === 1 && teams.some(team => team.teamId) && <Icon name="5071-crown" size={24} color="var(--champion-gold)" className={styles.crown} />}
              {teams.map((team) => (
                <PodiumTeam
                  teamId={team.teamId}
                  key={team.key}
                  role="group"
                  aria-label={`${team.label}，${team.team}${team.adjustment ? `，${team.adjustment}` : ''}`}
                  className={styles.champion}
                >
                  <span className={styles.championName}>{team.team}</span>
                  {team.teamId !== null && followed.has(team.teamId) && <FollowMark />}
                </PodiumTeam>
              ))}
              <div className={styles.step} data-empty={teams.length === 0 || undefined} data-followed={marked || undefined}>{teams.length > 0 && <span className={styles.medal}>{rank}</span>}</div>
            </div>
          );
        })}
      </div>
      {division.hasPendingTieResolution && <p className={styles.tieNotice}>{TIE_PLAYOFF_OR_LOT_NOTICE}</p>}
    </>
  );
}

function PodiumTeam({ teamId, ...props }: { teamId: string | null } & React.HTMLAttributes<HTMLDivElement>) {
  const entry = useTeamEntry(teamId);
  return <div {...props} {...entry} />;
}
