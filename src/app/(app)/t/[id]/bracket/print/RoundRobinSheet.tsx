import { rrCellStatus } from '@/components/rr-diagram-model';
import { CrossCell, PrintPage, PrintTable } from '@/ds';
import type { ComponentProps } from 'react';
import { paginate } from '@/lib/print/paginate';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { truncateTeamName } from '@/lib/print/team-name';
import { rangeText } from '@/lib/print/page-range';
import { printTiebreakLine } from '@/lib/print/tiebreak-line';
import { buildStageStandings, type StandingsTable } from '@/lib/stages/results';
import type { CrossCell as ModelCell, CrossTable } from '../model';
import styles from './RoundRobinSheet.module.css';
import type { PrintSheetProps, PrintSheetOutput } from './types';

// Leave room for the shared header, footer and wrapped tiebreak legend.
type PrintCrossMatch = NonNullable<ComponentProps<typeof CrossCell>['matches']>[number];

const pageBudget = { first: 814, continuation: 850 };
const groupHeaderHeight = 116;
const cycleRowHeight = 55;
// A4 at 96 dpi, less PrintPage's 48px padding and PrintTable's 4px frame on each side.
const portraitTableWidth = Math.floor(210 * 96 / 25.4) - 2 * 48 - 2 * 4;
// Eleven full-width characters plus the seed, gap and cell padding.
const teamColumnWidth = 11 * 16 + 16 + 8 + 2 * 8;
const compactTeamColumnWidth = 11 * 14 + 16 + 4 + 2 * 4 + 2;

function matchLine(cell: ModelCell | undefined): PrintCrossMatch {
  const matchNo = cell?.matchNo ?? null;
  if (!cell || rrCellStatus(cell) !== 'done') return { matchNo };
  const [scoreA, scoreB] = cell.text.split(' : ').map(Number);
  if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB)) return { matchNo };
  return {
    matchNo, scoreA, scoreB,
    winner: cell.outcome === 'win' ? 'A' : cell.outcome === 'loss' ? 'B' : null,
  };
}

function PrintableCrossTable({ table, rowIndexes, allowDraws, standings, line }: {
  table: CrossTable;
  rowIndexes: readonly number[];
  allowDraws: boolean;
  standings: StandingsTable | undefined;
  line: string;
}) {
  const { entrants } = table;
  const grids = table.cycleCells ?? [table.cells];
  const recordColumns = allowDraws ? ['勝', '和', '敗'] : ['勝', '敗'];
  const stats = [
    ...recordColumns.map(label => ({ label, width: allowDraws ? 36 : 40 })),
    { label: '積分', width: 48 },
    { label: '名次', width: 48 },
  ];
  const widthBeforeMatches = portraitTableWidth - stats.reduce((sum, column) => sum + column.width, 0);
  // Use the draw canvas for draw-enabled groups and the three-team canvas for small multi-cycle groups.
  const preferredMatchWidth = allowDraws ? 60 : grids.length > 1 && entrants.length <= 4 ? 96 : 64;
  // A fixed table needs absolute column widths for the team column to take the remainder.
  const matchWidth = Math.min(preferredMatchWidth, (widthBeforeMatches - compactTeamColumnWidth) / entrants.length);
  const compactTeam = widthBeforeMatches - matchWidth * entrants.length < teamColumnWidth;
  const standingsByTeam = new Map(standings?.standings.map(row => [row.teamId, row]));

  return (
    <section className={styles.group}>
      <div className={styles.heading}>
        <h3>{table.label} 組</h3>
        <span>{line}</span>
      </div>
      <PrintTable className={styles.table} data-print-cross-table="">
        <colgroup>
          <col />
          {entrants.map(({ id }) => <col key={id} style={{ width: matchWidth }} />)}
          {stats.map(({ label, width }) => <col key={label} style={{ width }} />)}
        </colgroup>
        <thead>
          <tr>
            <th scope="col">隊伍</th>
            {entrants.map(({ id }, index) => <th key={id} scope="col">{index + 1}</th>)}
            {stats.map(({ label }) => <th key={label} scope="col">{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rowIndexes.map(rowIndex => {
            const row = entrants[rowIndex];
            const standing = standings?.outstanding === 0 ? standingsByTeam.get(row.id) : undefined;
            const values = standing && [
              standing.won, ...(allowDraws ? [standing.drawn ?? 0] : []), standing.lost,
              allowDraws ? standing.points : standing.won, standing.rank,
            ];
            return (
              <tr key={row.id} style={{ height: grids.length * cycleRowHeight }}>
                <th scope="row" className={compactTeam ? styles.compactTeam : undefined}>
                  <span className={styles.team}><b>{rowIndex + 1}</b><span>{truncateTeamName(row.name)}</span></span>
                </th>
                {entrants.map(column => <CrossCell
                  key={column.id}
                  diagonal={row.id === column.id}
                  matches={row.id === column.id ? undefined : grids.map(grid => matchLine(grid.get(row.id)?.get(column.id)))}
                />)}
                {stats.map(({ label }, index) => <td className={styles.stat} key={label}>{values?.[index]}</td>)}
              </tr>
            );
          })}
        </tbody>
      </PrintTable>
    </section>
  );
}

export function renderRoundRobinSheet({
  section, stageMatches, teamNames, tournamentName, divisionName,
}: PrintSheetProps<'round_robin'>): PrintSheetOutput {
  const { stage, tables } = section;
  const allowDraws = stage.config.allowDraws === true;
  const { line, legend } = printTiebreakLine(stage.config, '積分');
  const standings = buildStageStandings({
    stage, matches: stageMatches, entries: [], manualRankings: [],
    teams: [...teamNames].map(([id, name]) => ({ id, name })),
  });
  const blocks = tables.flatMap(table => {
    const cycleCount = table.cycleCells?.length ?? 1;
    const height = cycleCount * cycleRowHeight + 1;
    const id = String(table.groupNo);
    const fits = table.entrants.length * height + groupHeaderHeight <= pageBudget.first;
    return table.entrants.map((_, rowIndex) => ({
      height, table: { id, headerHeight: groupHeaderHeight }, keepTogether: fits ? id : undefined, crossTable: table, rowIndex,
    }));
  });
  const pages = paginate(blocks, pageBudget);
  const sizes = new Map<number, string[]>();
  for (const { entrants, label } of tables) {
    sizes.set(entrants.length, [...(sizes.get(entrants.length) ?? []), label]);
  }
  const counts = tables.length === 1 ? `${tables[0].entrants.length} 隊`
    : [...sizes].map(([size, groups]) => `${groups.join('、')} 組${groups.length > 1 ? '各 ' : ' '}${size} 隊`).join(' · ');
  const detail = [counts, tables.some(table => table.cycleCells?.length === 2) ? '雙循環' : null, allowDraws ? '有和局' : '無和局']
    .filter(Boolean).join(' · ');

  return {
    legacy: false,
    content: <PrintDocument key={stage.id}>
      {pages.map((page, pageIndex) => {
        const groups = new Map<CrossTable, number[]>();
        for (const { block: { crossTable, rowIndex } } of page) {
          const rows = groups.get(crossTable);
          if (rows) rows.push(rowIndex);
          else groups.set(crossTable, [rowIndex]);
        }
        const first = page[0].block;
        const last = page[page.length - 1].block;
        const range = first.crossTable === last.crossTable
          ? `${first.crossTable.label} 組第 ${rangeText(first.rowIndex + 1, last.rowIndex + 1)} 隊`
          : `${rangeText(first.crossTable.label, last.crossTable.label)} 組`;
        return <PrintPage key={pageIndex} eventName={tournamentName} documentName={`循環賽交叉表 · ${divisionName}`}
          detail={detail} range={range}>
          <div className={styles.groups}>
            {[...groups].map(([table, rowIndexes]) => <PrintableCrossTable
              key={table.groupNo} table={table} rowIndexes={rowIndexes} line={line} allowDraws={allowDraws}
              standings={standings.tables.find(row => (row.group ?? 1) === table.groupNo)}
            />)}
            {legend && <p className={styles.legend} data-print-cross-legend="">{legend}</p>}
          </div>
        </PrintPage>;
      })}
    </PrintDocument>,
  };
}
