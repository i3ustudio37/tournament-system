/**
 * One table — a group's, or a whole stage's.
 *
 * A Server Component: nothing here is interactive, so nothing here ships to the
 * browser. It is a separate file rather than a local function only because the
 * column definitions are the substance of the page and burying them inside the
 * route's layout makes both harder to read.
 *
 * Two things it is responsible for getting right.
 *
 * **Numbers line up.** Every count and every score is a `numeric` column, which
 * `DataTable` renders in `var(--font-mono)` with tabular figures and right
 * alignment. A column of point differences is read by scanning down it; with
 * proportional digits −12 and −8 put their signs in different places and the
 * comparison the column exists for stops working.
 *
 * **The line is visible and it is honest.** The qualifying rows carry the
 * page's one crimson accent — a soft band plus a solid rule in the rank cell, so
 * it survives a monochrome print. A team that is level with the line but not
 * through is marked as contending rather than shaded, because shading it would
 * say it had qualified.
 */

import { Badge } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';

import { DataTable, type DataTableColumn } from '@/components/DataTable';
import {
  tiebreakTraits,
  type CrossGroupRule,
  type SwissCriterionCode,
  type SwissTiebreakValue,
  type TiebreakCriterion,
  type TiebreakRule,
} from '@/lib/engine';
import { swissCriterionLabel, standingDecidedByLabel, TIE_PLAYOFF_NOTICE } from '@/lib/stages/ranking-text';
import type { AdvanceState, StandingsTable } from '@/lib/stages/results';
import { groupLabel } from '@/lib/stages/labels';
import styles from './standings.module.css';

interface Row {
  organizerStyle?: boolean;
  withdrawn: boolean;
  teamId: string;
  teamName: string;
  rank: number;
  played: number;
  won: number;
  lost: number;
  drawn: number;
  points: number;
  pointsFor: number;
  pointsAgainst: number;
  pointsDiff: number;
  state: AdvanceState;
  tied: boolean;
  advanced: boolean;
  provisional: boolean;
  hasNext: boolean;
  /** #19: whole-table ratio for display, `null` when nothing was conceded. */
  pointsRatio: number | null;
  /** #19: the step that put this team ahead of the next one, in words. */
  decidedBy: string | null;
  tieResolution: 'playoff' | 'lot' | null;
  /** #67: the picked Swiss criteria's values, in rule order. */
  tiebreakValues: readonly SwissTiebreakValue[];
}

/** `+8`, `−3`, `0`. The minus is U+2212, which is the width of a digit. */
function signed(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${Math.abs(value)}`;

  return '0';
}

/** Whole-table ratio, after 分差; reference-only under head-to-head rules. */
const RATIO_COLUMN: DataTableColumn<Row> = {
  key: 'ratio',
  header: '商率（全組，參考）',
  numeric: true,
  render: (row) => (row.pointsRatio === null ? '—' : row.pointsRatio.toFixed(2)),
};

/** #67: one Swiss value as the table shows it. */
export function swissValueText(code: SwissCriterionCode, value: number | null): string {
  if (value === null) return '—';
  if (code === 'pd') return signed(value);
  if (code === 'pr') return value.toFixed(2);
  return String(value);
}

/** #67: one column per picked Swiss criterion the table does not already show, after 勝. */
function swissColumn(rule: TiebreakRule, code: SwissCriterionCode): DataTableColumn<Row> {
  return {
    key: `swiss-${code}`,
    header: swissCriterionLabel(rule, code),
    numeric: true,
    render: (row) => {
      const entry = row.tiebreakValues.find((item) => item.code === code);
      return entry === undefined ? '—' : swissValueText(code, entry.value);
    },
  };
}

const COLUMNS: readonly DataTableColumn<Row>[] = [
  {
    key: 'team',
    header: '隊伍',
    render: (row) => (
      <span className={styles.teamCell}>
        <span className={styles.teamName} title={row.teamName} data-team-id={row.teamId}>
          {row.teamName}
        </span>
        {row.withdrawn && <Badge tone="neutral" variant="outline" size="sm">已退賽</Badge>}
      </span>
    ),
  },
  { key: 'played', header: '出賽', numeric: true, render: (row) => row.played },
  { key: 'won', header: '勝', numeric: true, render: (row) => row.won },
  { key: 'lost', header: '敗', numeric: true, render: (row) => row.lost },
  { key: 'for', header: '得分', numeric: true, render: (row) => row.pointsFor },
  { key: 'against', header: '失分', numeric: true, render: (row) => row.pointsAgainst },
  { key: 'diff', header: '分差', numeric: true, render: (row) => signed(row.pointsDiff) },
  { key: 'decided', header: '比序', render: (row) => row.decidedBy === null ? '' : <span className={styles.decidedBy}>{row.decidedBy}</span> },
  { key: 'advancement', header: '晉級狀態', render: (row) => !row.hasNext ? '最後階段' : (
    <StatusBadge preserveIconSize semanticColor={row.organizerStyle} status={row.advanced ? 'advanced' : row.provisional ? 'tbd' : row.state === 'qualified' ? 'auto' : row.state === 'contending' ? 'pick' : 'out'} />
  ) },
];

export interface StandingsBlockProps {
  organizerStyle?: boolean;
  table: StandingsTable;
  /** Display only. Recorded ranks and advancement use the original table values. */
  withdrawnTeamIds?: ReadonlySet<string>;
  /** Swiss rounds may remain undrawn even when this table has no unfinished matches. */
  stageProvisional?: boolean;
  teamNames: ReadonlyMap<string, string>;
  stageName: string;
  /** Where the qualifiers go, for the caption. `null` when nothing follows. */
  nextStageName: string | null;
  /** Public boards reserve their one accent for the live indicator. */
  highlightLeader?: boolean;
  advancedTeamIds?: readonly string[];
  groupLabelForLocal?: (groupNo: number) => string;
  /**
   * The narrowest the table gets before it scrolls sideways. Published viewers
   * provide a readable floor; the organizer preview can keep a fluid table.
   */
  minWidth?: string;
  scrollLabel?: string;
  ratioColumnLabel?: string;
  /**
   * #19: the rule the table was ranked by. Head-to-head rules add the ratio
   * and 比序 columns; the legacy rule shows the table exactly as before.
   * #67: a Swiss rule adds one column per picked criterion and 比序.
   */
  tiebreakRule?: TiebreakRule;
  allowDraws?: boolean;
  /** #19: `stats-v1` decides contested places by the cross-group comparison. */
  crossGroupRule?: CrossGroupRule;
  /** #330: a tie here outlasted every tiebreaker (`showsTiePlayoffNotice`). */
  tiePlayoffNotice?: boolean;
  /** Which of the three notice lines to show; defaults to the 加賽 line. */
  tiePlayoffNoticeText?: string;
  renderTiedMark?: (decidedBy: string | null) => React.ReactNode;
}

/**
 * What this table decides, in one sentence.
 *
 * Spelled out rather than left to the shading, because "who is through" is the
 * question a director is answering out loud at the venue and the shading alone
 * does not say how many places there are or where the rest of them go.
 */
function advancementNote({ table, nextStageName, crossGroupRule, tiebreakRule, allowDraws }: StandingsBlockProps): string | null {
  if (table.slots === null) return null;

  const destination = nextStageName === null ? '下一個階段' : `「${nextStageName}」`;
  const grouped = table.group !== null;
  const where = grouped ? '本組' : '本階段';

  if (table.slots.guaranteed === 0 && table.slots.contested === 0) return null;

  const head =
    table.slots.guaranteed > 0
      ? `${where}前 ${table.slots.guaranteed} 名晉級${destination}。`
      : `${where}沒有保證的晉級名額。`;

  if (table.slots.contested === 0) return head;

  if (crossGroupRule === 'stats-v1') {
    return (
      `${head}另外還有 ${table.slots.contested} 個名額，各組都打完後依跨組比較決定` +
      `（${allowDraws ? '每場平均積分 → ' : ''}勝率 → ${tiebreakTraits(tiebreakRule).crossGroupRatio ? '商率 → ' : ''}每場平均分差 → 每場平均得分）；` +
      '比完仍並列時由加賽結果或主辦方決定。'
    );
  }

  return (
    `${head}另外還有 ${table.slots.contested} 個名額，` +
    '各組都打完後，請在「晉級面板」選出待選隊伍。不同組的分差無法互相比較。'
  );
}

export function StandingsBlock(props: StandingsBlockProps) {
  const { table, teamNames } = props;
  const highlightLeader = props.highlightLeader ?? true;
  const labelGroup = props.groupLabelForLocal ?? groupLabel;
  const rule = props.tiebreakRule ?? 'diff-v1';

  const rankCounts = new Map<number, number>();
  for (const standing of table.standings) rankCounts.set(standing.rank, (rankCounts.get(standing.rank) ?? 0) + 1);
  const rows: Row[] = table.standings.map((standing) => ({
    organizerStyle: props.organizerStyle,
    withdrawn: props.withdrawnTeamIds?.has(standing.teamId) ?? false,
    teamId: standing.teamId,
    teamName: teamNames.get(standing.teamId) ?? '（已刪除的隊伍）',
    rank: standing.rank,
    played: standing.played,
    won: standing.won,
    lost: standing.lost,
    drawn: standing.drawn ?? 0,
    points: standing.points ?? 0,
    pointsFor: standing.pointsFor,
    pointsAgainst: standing.pointsAgainst,
    pointsDiff: standing.pointsDiff,
    state: table.advancement.get(standing.teamId) ?? 'out',
    tied: (rankCounts.get(standing.rank) ?? 0) > 1,
    advanced: props.advancedTeamIds?.includes(standing.teamId) ?? false,
    provisional: props.stageProvisional === true || table.outstanding > 0,
    hasNext: props.nextStageName !== null,
    pointsRatio: standing.pointsAgainst === 0 ? null : standing.pointsFor / standing.pointsAgainst,
    decidedBy: standingDecidedByLabel(rule, { decidedBy: standing.decidedBy as TiebreakCriterion | null | undefined, tieResolution: standing.tieResolution }),
    tieResolution: standing.tieResolution ?? null,
    tiebreakValues: standing.tiebreakValues ?? [],
  }));
  // Round-robin rules with a ratio column; Swiss uses its selected criteria.
  const { ratioColumn, ratioHeaderPlain, swissCriteria } = tiebreakTraits(rule);
  // 得分 and 分差 already have columns; head-to-head has no value.
  const swissColumns = (swissCriteria ?? [])
    .filter((code) => code !== 'h2h' && code !== 'pd' && code !== 'pf')
    .map((code) => swissColumn(rule, code));
  const columns = COLUMNS.flatMap((column) => {
    if (column.key === 'decided') {
      return ratioColumn || swissCriteria !== null || rows.some((row) => row.decidedBy !== null) ? [column] : [];
    }
    if (column.key === 'played' && props.allowDraws) return [column, { key: 'points', header: '積分', numeric: true, render: (row: Row) => row.points }];
    if (column.key === 'won') return [column, ...(props.allowDraws ? [{ key: 'drawn', header: '和', numeric: true, render: (row: Row) => row.drawn }] : []), ...swissColumns];
    if (column.key === 'diff' && ratioColumn) {
      const header = ratioHeaderPlain ? '商率' : props.ratioColumnLabel ?? RATIO_COLUMN.header;
      return [column, { ...RATIO_COLUMN, header }];
    }
    return [column];
  });
  columns.unshift({
    key: 'rank',
    header: '名次',
    numeric: true,
    width: 'calc(var(--space-16) * 0.9)',
    render: (row) => (
      <span className={styles.rankCell}>
        <span className={styles.rank}>{row.withdrawn ? '—' : row.rank}</span>
        {row.tied && (props.renderTiedMark ? props.renderTiedMark(row.decidedBy) : <Badge tone="neutral" variant="outline" size="sm">並列</Badge>)}
        {row.tieResolution !== null && (
          <span className={styles.tieMark}>
            <Badge tone="neutral" variant="outline" size="sm">{row.tieResolution === 'playoff' ? '加賽' : '抽籤'}</Badge>
          </span>
        )}
      </span>
    ),
  });

  const heading = table.group === null ? props.stageName : `${labelGroup(table.group)} 組`;
  const note = advancementNote(props);

  return (
    <section className={`standings-block ${styles.block}`}>
      {/* A single ungrouped table repeats the stage title shown just above; keep it for screen readers only. */}
      <h4 className={table.group === null ? 'sr-only' : styles.blockTitle}>{heading}</h4>

      {table.drawnOutstanding > 0 && (
        <p className={`standings-provisional ${styles.provisional}`}>
          暫定名次：還有 {table.drawnOutstanding} 場沒有打完，名次會再變動。
        </p>
      )}

      <DataTable
        organizerStyle={props.organizerStyle}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.teamId}
        myTeamRows
        caption={`${props.stageName}${table.group === null ? '' : ` ${labelGroup(table.group)} 組`}階段排名`}
        emptyMessage="這個階段尚無隊伍。"
        /* The page's one crimson element: the current first-place row. */
        rowFlagged={(row) => highlightLeader && row.rank === 1}
        scrollLabel={props.scrollLabel}
        minWidth={props.minWidth ?? 'calc(var(--space-32) * 6)'}
      />

      {props.tiePlayoffNotice === true && <p className={`standings-tie-playoff ${styles.note}`}>{props.tiePlayoffNoticeText ?? TIE_PLAYOFF_NOTICE}</p>}
      {note !== null && <p className={styles.note}>{note}</p>}
    </section>
  );
}
