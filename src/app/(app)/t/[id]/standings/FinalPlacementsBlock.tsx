import { Badge } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';

import { DataTable, type DataTableColumn } from '@/components/DataTable';
import { StageGroupTabs } from '@/components/StageGroupTabs';
import type {
  EliminationPlacements,
  PlacementRank,
  PlacementScope,
} from '@/lib/engine';
import { describeMatchKey, groupLabel, matchNumberLabel } from '@/lib/stages/labels';
import type { StageRecord } from '@/lib/stages/types';
import styles from './standings.module.css';

interface Row {
  organizerStyle?: boolean;
  rank: PlacementRank;
  teamName: string | null;
  decidedByLabel: string | null;
  teamId: string | null;
  tied: boolean;
  matchNo: number | null;
  advancement: 'advanced' | 'auto' | 'tbd' | 'out' | null;
}

interface GroupRow extends Row {
  groupNo: number;
  rowId: string;
  rankLabel: string;
  advances: boolean;
}

const COLUMNS: readonly DataTableColumn<Row>[] = [
  {
    key: 'rank',
    header: '名次',
    numeric: true,
    width: 'calc(var(--space-16) * 0.9)',
    render: (row) => <span className={styles.rankCell}><span className={styles.rank}>{row.rank}</span>{row.tied && <Badge tone="neutral" variant="outline" size="sm">並列</Badge>}</span>,
  },
  {
    key: 'team',
    header: '隊伍',
    render: (row) =>
      row.teamName === null ? (
        <Badge tone="neutral" variant="outline" size="sm">
          待定
        </Badge>
      ) : (
        <span className={styles.teamCell}>
          <span className={styles.teamName} title={row.teamName}>{row.teamName}</span>
          {row.rank === 1 && (
            <Badge tone="success" variant="soft" size="sm">
              冠軍
            </Badge>
          )}
        </span>
      ),
  },
  {
    key: 'source',
    header: '決定方式',
    render: (row) => row.decidedByLabel === null ? '名次尚未決定' : `${row.decidedByLabel}${row.rank === 1 ? '勝' : row.rank === 2 ? '敗' : ''}`,
  },
  { key: 'match', header: '決定場次', render: (row) => matchNumberLabel(row.matchNo) ?? '—' },
  { key: 'advancement', header: '晉級狀態', render: (row) => row.advancement === null ? '最後階段' : <StatusBadge preserveIconSize semanticColor={row.organizerStyle} status={row.advancement} /> },
];

const GROUP_COLUMNS: readonly DataTableColumn<GroupRow>[] = [
  {
    key: 'rank',
    header: '名次',
    numeric: true,
    width: 'calc(var(--space-16) * 1.5)',
    render: (row) => <span className={styles.rank}>{row.rankLabel}</span>,
  },
  {
    key: 'team',
    header: '隊伍',
    render: (row) => row.teamName === null ? (
      <Badge tone="neutral" variant="outline" size="sm">待定</Badge>
    ) : (
      <span className={styles.teamCell}>
        <span className={styles.teamName} title={row.teamName}>{row.teamName}</span>
        {row.rank === 1 && <Badge tone="success" variant="soft" size="sm">分組冠軍</Badge>}
        {row.rank === 2 && <Badge tone="neutral" variant="soft" size="sm">分組亞軍</Badge>}
      </span>
    ),
  },
  {
    key: 'source',
    header: '決定方式',
    render: (row) => row.rank === 1
      ? '分組冠軍'
      : row.rank === 2
        ? '分組亞軍'
        : row.decidedByLabel ?? '名次尚未決定',
  },
  { key: 'match', header: '決定場次', render: (row) => matchNumberLabel(row.matchNo) ?? '—' },
  { key: 'advancement', header: '晉級狀態', render: (row) => row.advancement === null ? '最後階段' : <StatusBadge preserveIconSize semanticColor={row.organizerStyle} status={row.advancement} /> },
];

export interface FinalPlacementsBlockProps {
  organizerStyle?: boolean;
  scrollLabel?: string;
  stageName: string;
  stageId: string;
  stageFormat?: StageRecord['format'];
  placements: EliminationPlacements | null;
  scope: PlacementScope;
  teamNames: ReadonlyMap<string, string>;
  outstanding: number;
  pendingMatchLabels?: readonly string[];
  /** Public boards reserve their one accent for the live indicator. */
  highlightLeader?: boolean;
  /** Set for grouped double-elimination stages to preserve the rank within each group. */
  groupCount?: number;
  advanceCount?: number | null;
  groupLabelForLocal?: (groupNo: number) => string;
  matchNoByKey?: ReadonlyMap<string, number | null>;
  nextStageName?: string | null;
  advancedTeamIds?: readonly string[];
}

function decidedByLabel(key: string | null, props: FinalPlacementsBlockProps): string | null {
  if (key === null) return null;
  return describeMatchKey(key, props.groupLabelForLocal, props.stageFormat);
}

function advancementStatus(props: FinalPlacementsBlockProps, teamId: string | null, advances: boolean): Row['advancement'] {
  if (props.nextStageName == null && props.advanceCount == null) return null;
  if (teamId !== null && props.advancedTeamIds?.includes(teamId)) return 'advanced';
  if (teamId === null || props.placements?.complete !== true) return 'tbd';
  return advances ? 'auto' : 'out';
}

function placementRows(props: FinalPlacementsBlockProps): Row[] {
  const rows: Row[] = [];
  for (let value = 1; value <= props.scope; value += 1) {
    const rank = value as PlacementRank;
    const ranked = props.placements?.placements.filter((placement) => placement.rank === rank) ?? [];
    const tied = ranked.length > 1;
    for (const placement of ranked.length === 0 ? [null] : ranked) {
      const teamId = placement?.teamId ?? null;
      const key = placement?.decidedBy ?? null;
      rows.push({ rank, teamId, tied,
        teamName: teamId === null ? null : props.teamNames.get(teamId) ?? '（已刪除的隊伍）',
        decidedByLabel: decidedByLabel(key, props),
        matchNo: key === null ? null : props.matchNoByKey?.get(key) ?? null,
        advancement: advancementStatus(props, teamId, rank <= (props.advanceCount ?? 0)),
      });
    }
    // Authoritative ties skip the following occupied positions.
    value += Math.max(0, ranked.length - 1);
  }
  return rows;
}

function groupPlacementRows(
  props: FinalPlacementsBlockProps,
  groupNo: number,
): GroupRow[] {
  const placements = props.placements?.placements.filter((placement) => placement.group === groupNo)
    ?? Array.from({ length: props.scope }, (_, index) => ({ group: groupNo, rank: (index + 1) as PlacementRank, teamId: null, decidedBy: null }));
  const rankCounts = new Map<number, number>();
  for (const placement of placements) {
    rankCounts.set(placement.rank, (rankCounts.get(placement.rank) ?? 0) + 1);
  }
  const advancePerGroup = props.groupCount === undefined || props.groupCount < 1
    ? 0
    : Math.floor((props.advanceCount ?? 0) / props.groupCount);

  return placements
    .slice()
    .sort((left, right) => left.rank - right.rank || (left.teamId ?? '').localeCompare(right.teamId ?? ''))
    .map((placement, index) => ({
      groupNo,
      rowId: placement.teamId ?? `pending-${index}`,
      rank: placement.rank,
      rankLabel: (rankCounts.get(placement.rank) ?? 0) > 1
        ? `並列第 ${placement.rank} 名`
        : `第 ${placement.rank} 名`,
      teamName: placement.teamId === null
        ? null
        : (props.teamNames.get(placement.teamId) ?? '（已刪除的隊伍）'),
      decidedByLabel: decidedByLabel(placement.decidedBy, props),
      advances: placement.rank <= advancePerGroup,
      teamId: placement.teamId,
      tied: (rankCounts.get(placement.rank) ?? 0) > 1,
      matchNo: placement.decidedBy === null ? null : props.matchNoByKey?.get(placement.decidedBy) ?? null,
      advancement: advancementStatus(props, placement.teamId, placement.rank <= advancePerGroup),
    }));
}

/** The shared private/public/print projection of authoritative bracket places. */
export function FinalPlacementsBlock(props: FinalPlacementsBlockProps) {
  const rows = placementRows(props);
  const highlightLeader = props.highlightLeader ?? true;
  const grouped = (props.groupCount ?? 0) > 1;
  const labelGroup = props.groupLabelForLocal ?? groupLabel;

  return (
    <section className={`standings-block final-placements ${styles.block}`}>
      <h4 className={styles.blockTitle}>最終名次</h4>

      {props.placements === null && (
        <p className={`standings-provisional ${styles.note}`}>
          名次資料尚待賽程圖確認；在資料可驗證前，所有名次都維持待定。
        </p>
      )}

      {props.outstanding > 0 && (
        <p className={`standings-provisional ${styles.provisional}`}>
          尚有 {props.outstanding} 場比賽未完成；已決定的名次會保留，其餘名次維持待定。
        </p>
      )}

      {(props.pendingMatchLabels?.length ?? 0) > 0 && (
        <p className={`standings-provisional ${styles.note}`}>
          仍需完成名次戰：{props.pendingMatchLabels?.join('、')}。
        </p>
      )}

      {grouped ? (
        <StageGroupTabs
          stageId={props.stageId}
          ariaLabel={`${props.stageName}各組內名次`}
          groups={Array.from({ length: props.groupCount ?? 0 }, (_unused, index) => {
            const groupNo = index + 1;
            return { groupNo, label: labelGroup(groupNo) };
          })}
        >
          {Array.from({ length: props.groupCount ?? 0 }, (_unused, index) => {
            const groupNo = index + 1;
            const groupRows = groupPlacementRows(props, groupNo);
            return (
              <section key={groupNo} className={styles.groupPlacement}>
                <h5>{labelGroup(groupNo)} 組</h5>
                <DataTable
          scrollLabel={props.scrollLabel}
                  organizerStyle={props.organizerStyle}
                  columns={GROUP_COLUMNS}
                  rows={groupRows.map((row) => ({ ...row, organizerStyle: props.organizerStyle }))}
                  rowKey={(row) => `${row.groupNo}:${row.rank}:${row.rowId}`}
                  caption={`${props.stageName} ${labelGroup(groupNo)} 組最終名次`}
                  emptyMessage="名次資料尚待賽程圖確認。"
                  minWidth="calc(var(--space-32) * 2.4)"
                  rowFlagged={(row) => highlightLeader && row.rank === 1 && row.teamName !== null}
                />
              </section>
            );
          })}
        </StageGroupTabs>
      ) : (
        <DataTable
          scrollLabel={props.scrollLabel}
          organizerStyle={props.organizerStyle}
          columns={COLUMNS}
          rows={rows.map((row) => ({ ...row, organizerStyle: props.organizerStyle }))}
          rowKey={(row) => `${row.rank}:${row.teamId ?? 'pending'}`}
          caption={`${props.stageName}最終名次`}
          minWidth="calc(var(--space-32) * 2.4)"
          rowFlagged={(row) => highlightLeader && row.rank === 1 && row.teamName !== null}
        />
      )}
    </section>
  );
}
