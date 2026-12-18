import type { ReactNode } from 'react';
import { appRankSummary } from '@participant/model/appRankColumns';
import { PrintPage, PrintTable } from '@/ds';
import { tiebreakTraits, type Standing, type StageConfig } from '@/lib/engine';
import { paginate } from '@/lib/print/paginate';
import { rangeText } from '@/lib/print/page-range';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { truncateTeamName } from '@/lib/print/team-name';
import { printTiebreakLine } from '@/lib/print/tiebreak-line';
import { ST } from '@/lib/ui/status';
import type { StandingsTable } from '@/lib/stages/results';
import { swissValueText } from './StandingsBlock';
import './print.css';

export interface PrintStandingsGroup {
  id: string;
  title: string;
  config: StageConfig;
  table: StandingsTable;
  nextStageName: string | null;
  advancedTeamIds?: ReadonlySet<string>;
  withdrawnTeamIds?: ReadonlySet<string>;
  provisional?: boolean;
}

type PrintStandingsProps = {
  eventName: string;
  divisionName: string;
  detail?: string;
  afterPlacements?: boolean;
  teamNames: ReadonlyMap<string, string>;
  groups: readonly PrintStandingsGroup[];
};

type Column = {
  label: string;
  width?: number;
  value: (row: Standing) => ReactNode;
  align?: 'start';
  bold?: boolean;
};

const pageBudget = { first: 836, continuation: 872 };
const rowHeight = 32;
const groupOverhead = 123;

function tableColumns(group: PrintStandingsGroup, teamNames: PrintStandingsProps['teamNames']): Column[] {
  const { config, table, advancedTeamIds, withdrawnTeamIds, nextStageName, provisional } = group;
  const isSwiss = config.format === 'swiss';
  const draws = config.format === 'round_robin' && config.allowDraws;
  const { ratioColumn: ratio, swissCriteria } = tiebreakTraits(config.tiebreakRule);
  const criteria = isSwiss ? swissCriteria ?? [] : [];
  const short = appRankSummary([], [], true, criteria).order.slice(1);
  const swissColumns = criteria.flatMap<Column>((code, index) => {
    if (code === 'h2h' || code === 'pd' || code === 'pf') return [];
    return [{
      label: short[index], width: short[index].length > 4 ? 60 : 48,
      value: (row) => swissValueText(code, row.tiebreakValues?.find(item => item.code === code)?.value ?? null),
    }];
  });
  return [
    { label: '名次', width: isSwiss ? 40 : 48, bold: true, value: row => withdrawnTeamIds?.has(row.teamId) ? '—' : row.rank },
    { label: '隊伍', align: 'start', value: row => truncateTeamName(teamNames.get(row.teamId) ?? '（已刪除的隊伍）') },
    { label: '出賽', width: isSwiss ? 40 : 48, value: row => row.played },
    ...(draws ? [{ label: '積分', width: 44, value: (row: Standing) => row.points ?? 0 }] : []),
    { label: '勝', width: isSwiss ? 32 : 40, bold: true, value: row => row.won },
    ...(draws ? [{ label: '和', width: 40, value: (row: Standing) => row.drawn ?? 0 }] : []),
    ...swissColumns,
    { label: '敗', width: isSwiss ? 32 : 40, value: row => row.lost },
    { label: '得分', width: isSwiss ? 44 : 52, value: row => row.pointsFor },
    { label: '失分', width: isSwiss ? 44 : 52, value: row => row.pointsAgainst },
    { label: '分差', width: isSwiss ? 48 : 56, value: row => swissValueText('pd', row.pointsDiff) },
    ...(ratio ? [{ label: '商率', width: 60, value: (row: Standing) => swissValueText('pr', row.pointsAgainst ? row.pointsFor / row.pointsAgainst : null) }] : []),
    { label: '晉級狀態', width: 80, align: 'start', value: row => {
      if (withdrawnTeamIds?.has(row.teamId)) return '已退賽';
      if (nextStageName === null) return '最後階段';
      if (advancedTeamIds?.has(row.teamId)) return ST.advanced.label;
      if (provisional || table.outstanding > 0) return ST.tbd.label;
      const state = table.advancement.get(row.teamId);
      return state === 'qualified' ? ST.auto.label : state === 'contending' ? ST.pick.label : ST.out.label;
    } },
  ];
}

function GroupStandingsTable({ group, teamNames, rowIndexes }: {
  group: PrintStandingsGroup;
  teamNames: PrintStandingsProps['teamNames'];
  rowIndexes: readonly number[];
}) {
  const { table, config, nextStageName } = group;
  const { line } = printTiebreakLine(config);
  const columns = tableColumns(group, teamNames);
  const isAboveLine = (row: Standing) => {
    if (nextStageName === null) return false;
    if (group.advancedTeamIds?.size) return group.advancedTeamIds.has(row.teamId);
    const guaranteed = table.slots?.guaranteed ?? 0;
    return row.rank <= guaranteed && !group.withdrawnTeamIds?.has(row.teamId);
  };
  const places = table.slots?.guaranteed ?? 0;

  return <section className="standings-print-group" data-round-robin={config.format === 'round_robin' || undefined}>
    <div className="standings-print-heading"><h3>{group.title}</h3><span>{line}</span></div>
    <PrintTable className="standings-print-table">
      <colgroup>{columns.map(({ label, width }) => <col key={label} style={{ width }} />)}</colgroup>
      <thead><tr>{columns.map(({ label, align }) => <th key={label} scope="col" data-print-align={align}>{label}</th>)}</tr></thead>
      <tbody>{rowIndexes.map(index => {
        const row = table.standings[index];
        const boundary = index > 0 && isAboveLine(table.standings[index - 1]) && !isAboveLine(row);
        return <tr key={row.teamId} data-print-separator={boundary || undefined}>
          {columns.map(({ label, align, bold, value }) => <td key={label} data-print-align={align} data-print-bold={bold}>{value(row)}</td>)}
        </tr>;
      })}</tbody>
    </PrintTable>
    {places > 0 && nextStageName !== null && (
      <p className="standings-print-note">{table.group === null ? '本階段' : '本組'}前 {places} 名晉級「{nextStageName}」。</p>
    )}
  </section>;
}

export function PrintStandingsSheet({ eventName, divisionName, detail, afterPlacements, teamNames, groups }: PrintStandingsProps) {
  const blocks = groups.flatMap(group => {
    const headerHeight = group.config.format === 'round_robin' ? groupOverhead - 16 : groupOverhead;
    const keepTogether = group.table.standings.length * rowHeight + headerHeight <= pageBudget.first ? group.id : undefined;
    return group.table.standings.map((_, rowIndex) => ({
      height: rowHeight, keepTogether, table: { id: group.id, headerHeight }, group, rowIndex,
    }));
  });
  if (!blocks.length) return null;
  const pages = paginate(blocks, pageBudget);

  return <div data-print-standings-sheet="" data-print-after-placements={afterPlacements || undefined}>
    <PrintDocument>
      {pages.map((page, index) => {
        const sections = new Map<PrintStandingsGroup, number[]>();
        for (const { block: { group, rowIndex } } of page) {
          const rows = sections.get(group);
          if (rows) rows.push(rowIndex);
          else sections.set(group, [rowIndex]);
        }
        const legends = new Set([...sections.keys()].flatMap(({ config }) =>
          printTiebreakLine(config).legend.split('　').filter(Boolean)));
        const first = page[0].block;
        const last = page[page.length - 1].block;
        const range = first.group === last.group
          ? `${groups.length > 1 ? `${first.group.title} · ` : ''}第 ${rangeText(
            first.group.table.standings[first.rowIndex].rank,
            last.group.table.standings[last.rowIndex].rank,
          )} 名`
          : rangeText(first.group.title, last.group.title);
        return <PrintPage key={index} eventName={eventName} documentName={`組別排名 · ${divisionName}`} detail={detail}
          range={range} style={{ rowGap: 'var(--space-3)' }}>
          <div className="standings-print-groups" style={{ rowGap: 'var(--space-3)' }}>
            {[...sections].map(([group, rowIndexes]) => <GroupStandingsTable key={group.id}
              group={group} rowIndexes={rowIndexes} teamNames={teamNames} />)}
            {legends.size > 0 && <p className="standings-print-legend">{[...legends].join('　')}</p>}
          </div>
        </PrintPage>;
      })}
    </PrintDocument>
  </div>;
}
