'use client';

import { DrawScore } from '@/components/DrawScore';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { cycleLabel, RoundRobinCycleScore } from '@/app/(app)/t/[id]/bracket/RoundRobinCycleScore';
import type { CrossCell, CrossTable, Entrant } from '@/app/(app)/t/[id]/bracket/model';
import { ProductDialog } from '@/components/ProductDialog';
import { rrCellStatus } from '@/components/rr-diagram-model';
import { NeutralSegmented } from '@/components/StageGroupNav';
import { StartTimingBadge } from '@/components/StartTimingBadge';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/ds';
import {
  compactCrossCellText,
  resolveRoundRobinView,
  resolveRoundRobinWideView,
  roundRobinViewOptions,
  roundRobinWideViewOptions,
} from '@/lib/public/bracket-view';
import { matchNumberLabel } from '@/lib/stages/labels';

import { useLivePause } from './phone/live-context';
import { useStoredRoundRobinView, writeStoredRoundRobinView } from './rr-view-store';
import styles from './panels.module.css';

/**
 * One round-robin group's 圖／表／列表.
 *
 * All three are drawn on the server and handed in; this only decides which one
 * shows. The choice is the board's (`rr-view-store`), checked against what this
 * group offers, so a 7-team group never opens on a drawing it cannot have.
 *
 * From 64rem the switch also offers 圖＋表, the diagram beside the table, and a
 * group with a 圖 opens on it. Both switches are rendered; the stylesheet shows
 * the one for the width and the views `data-wide-view` names
 * (panels.module.css). `hidden` follows the narrow switch. A remembered 圖＋表
 * falls back to the group's default below 64rem.
 */
export function PublicRoundRobinViews({ basePath, teamCount, ariaLabel, diagram, table, list, cycleDiagrams, defaultCycle = 1 }: {
  basePath: string;
  teamCount: number;
  ariaLabel: string;
  diagram: ReactNode;
  cycleDiagrams?: ReactNode[];
  defaultCycle?: number;
  table: ReactNode;
  list: ReactNode;
}) {
  const [pickedCycle, setCycle] = useState<number | null>(null);
  const cycle = pickedCycle ?? defaultCycle;
  // The legacy desktop chart can draw six teams; multi-cycle groups use the table at that size.
  const viewTeamCount = cycleDiagrams && teamCount >= 6 ? 7 : teamCount;
  const stored = useStoredRoundRobinView(basePath);
  const view = resolveRoundRobinView(stored, viewTeamCount);
  const wideView = resolveRoundRobinWideView(stored, viewTeamCount);
  const options = roundRobinViewOptions(viewTeamCount);
  const hasDiagram = options.some((option) => option.value === 'diagram');

  return (
    <div className={styles.rrViews} data-view={view} data-wide-view={wideView}>
      <div className={`no-print ${styles.rrSwitch}`}>
        <NeutralSegmented ariaLabel={ariaLabel} options={options} value={view}
          onChange={(next) => writeStoredRoundRobinView(basePath, next)} />
      </div>
      <div className={`no-print ${styles.rrSwitchWide}`}>
        <NeutralSegmented ariaLabel={ariaLabel} options={roundRobinWideViewOptions(viewTeamCount)} value={wideView}
          onChange={(next) => writeStoredRoundRobinView(basePath, next)} />
      </div>
      {hasDiagram && (
        <div className={styles.rrDiagramView} hidden={view !== 'diagram'}>
          {cycleDiagrams ? <>
            {(view === 'diagram' || wideView === 'diagram' || wideView === 'pair') && <div className={`no-print ${styles.rrCycleSwitch}`}>
              <NeutralSegmented ariaLabel="循環" options={cycleDiagrams.map((_, index) => ({
                value: String(index + 1), label: cycleLabel(index + 1),
              }))} value={String(cycle)} onChange={(value) => setCycle(Number(value))} />
            </div>}
            {cycleDiagrams[cycle - 1] ?? cycleDiagrams[defaultCycle - 1]}
          </> : diagram}
        </div>
      )}
      <div className={styles.rrTableView} hidden={view !== 'table'}>{table}</div>
      <div className={styles.rrListView} hidden={view !== 'list'}>{list}</div>
    </div>
  );
}

const STATUS_LABEL = { done: '已完賽', live: '進行中', sched: '待賽', nop: '不用打' } as const;
const STATUS_BADGE = { done: 'done', live: 'live', sched: 'sched', nop: 'nop' } as const;

interface OpenCell {
  row: Entrant;
  column: Entrant;
}

/**
 * The phone 表: column headings are team numbers, the team column stays put,
 * and a cell holds only the score. The team column is narrow and clamps a name
 * to two lines (the whole name is in the details and in 列表); up to six teams
 * it fits a phone, more scroll sideways under the pinned team column. Tapping a cell raises the match's details from the
 * bottom (time, court, score, target).
 */
export function PublicCrossTable({ table, stageName, pointsToWin, desktop = false }: {
  table: CrossTable;
  stageName: string;
  pointsToWin: number;
  desktop?: boolean;
}) {
  const [open, setOpen] = useState<OpenCell | null>(null);
  const { paused } = useLivePause();
  if (paused && open !== null) setOpen(null);
  /*
   * The cell button that raised the sheet. `ProductDialog` returns focus to
   * whatever was focused when it opened, but Safari does not focus a button on
   * click, so that can be the page itself; closing (Esc included) goes back to
   * the cell instead. This effect runs after the dialog's own cleanup.
   */
  const returnTo = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (open !== null || returnTo.current === null) return;
    returnTo.current.focus();
    returnTo.current = null;
  }, [open]);
  const cell = open === null ? undefined : table.cells.get(open.row.id)?.get(open.column.id);
  const cycles = table.cycleCells;
  const openCells = open && cycles?.map(grid => grid.get(open.row.id)?.get(open.column.id));
  const status = cell === undefined ? null : rrCellStatus(cell);
  const groupName = `${stageName} · ${table.label} 組`;

  function matchDetails(open: OpenCell, cell: CrossCell, status: keyof typeof STATUS_LABEL, showFacts = true) {
    return (
      <div className={styles.matchSheet}>
        <div className={styles.matchSheetStatus}>
          <StatusBadge status={STATUS_BADGE[status]} label={status === "done" ? STATUS_LABEL.done : undefined} />
          <StartTimingBadge timing={cell.timing ?? null} overdueWindow={cell.overdueWindow ?? null} />
        </div>
        <div className={styles.matchSheetScore}>
          <span data-team-id={open.row.id}>{open.row.name}</span>
          <strong>{status === 'done' && cell.outcome === 'draw' ? <DrawScore score={cell.text} draw /> : status === 'done' || status === 'live' ? cell.text : status === 'nop' ? cell.text : 'vs'}</strong>
          <span data-team-id={open.column.id}>{open.column.name}</span>
        </div>
        {showFacts && <dl className={styles.matchSheetFacts}>
          <dt>時間</dt>
          <dd>{[cell.time ?? '時間待定', cell.actualClock == null ? null : `實際 ${cell.actualClock} 開始`].filter(Boolean).join(' · ')}</dd>
          <dt>場地</dt>
          <dd>{cell.court ?? '待定'}</dd>
          <dt>比分</dt>
          <dd>{status === 'done' && cell.outcome === 'draw' ? <DrawScore score={cell.text} draw /> : status === 'done' || status === 'live' ? cell.text : status === 'nop' ? cell.text : '尚未比賽'}</dd>
          <dt>目標</dt>
          <dd>{pointsToWin} 分</dd>
        </dl>}
      </div>
    );
  }

  return (
    <div className={desktop ? undefined : styles.phoneCrossTable}>
      <div data-region-scroll className={styles.phoneCrossScroll}>
        <table data-team-count={table.entrants.length} data-cycle-table={cycles ? '' : undefined}
          style={{ '--team-count': table.entrants.length, ...(cycles && { '--cycle-count': cycles.length }) } as CSSProperties}>
          <caption className={styles.srOnly}>{table.label} 組交叉表</caption>
          <thead>
            <tr>
              <th scope="col">隊伍</th>
              {table.entrants.map((entrant, index) => (
                <th key={entrant.id} scope="col" aria-label={`${index + 1} ${entrant.name}`}>{index + 1}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.entrants.map((row, index) => (
              <tr key={row.id} data-my-team-row>
                <th scope="row" title={row.name}>
                  <span className={styles.phoneCrossTeam}>
                    <span className={styles.phoneCrossNumber}>{index + 1}</span>
                    <span className={styles.phoneCrossName} data-team-id={row.id}>{row.name}</span>
                  </span>
                </th>
                {table.entrants.map((column) => {
                  if (column.id === row.id) return <td key={column.id} className={styles.phoneCrossSelf} aria-label="同一隊" />;
                  if (cycles) {
                    const cells = cycles.map(grid => grid.get(row.id)?.get(column.id));
                    const scores = cells.map((value, index) => <RoundRobinCycleScore key={index}
                      live={value?.status === 'live'} score={value?.status === 'done' ? value.text : null} outcome={value?.outcome} />);
                    return <td key={column.id} data-cycle-cell>
                      {cells.some(Boolean) ? <Button variant="ghost" className={`${styles.phoneCrossCell} ${styles.rrCycleCellButton}`}
                        style={{ display: 'grid', alignContent: 'center', gap: 0, padding: 0, height: 'auto' }}
                        aria-label={`${row.name} 對 ${column.name}，查看比賽細節`} aria-haspopup="dialog"
                        onClick={(event) => { returnTo.current = event.currentTarget; setOpen({ row, column }); }}>{scores}</Button> : scores}
                    </td>;
                  }
                  const value = table.cells.get(row.id)?.get(column.id);
                  if (value === undefined) return <td key={column.id} aria-label="沒有對戰" />;
                  const cellStatus = rrCellStatus(value);
                  const text = compactCrossCellText(value);

                  return (
                    <td key={column.id} data-status={cellStatus} data-outcome={value.outcome}
                      className={cellStatus === 'live' ? 'bocce-live-cell' : undefined}>
                      <button type="button" className={styles.phoneCrossCell}
                        aria-label={`${row.name} 對 ${column.name}，${STATUS_LABEL[cellStatus]} ${text}，查看比賽細節`}
                        onClick={(event) => { returnTo.current = event.currentTarget; setOpen({ row, column }); }}>{cellStatus === 'done' && value.outcome === 'draw' ? <DrawScore score={value.text} draw /> : text}</button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!desktop && <p className={styles.meta}>點任一格看比賽細節。上方數字對應左側隊伍編號。</p>}
      <ProductDialog
        open={open !== null && (cell !== undefined || openCells?.some(Boolean) === true)}
        placement="sheet"
        onClose={() => setOpen(null)}
        eyebrow={[groupName, cycles ? null : matchNumberLabel(cell?.matchNo ?? null)].filter(Boolean).join(' · ')}
        title={open === null ? '' : `${open.row.name} 對 ${open.column.name}`}
        footer={<Button variant="secondary" onClick={() => setOpen(null)}>關閉</Button>}
      >
        {open && openCells ? <ol className={styles.rrCycleDetails}>
          {openCells.map((value, index) => value && <li key={index}>
            <h4>{[cycleLabel(index + 1), matchNumberLabel(value.matchNo), value.court].filter(Boolean).join(' · ')}</h4>
            {matchDetails(open, value, rrCellStatus(value), false)}
          </li>)}
        </ol> : open !== null && cell !== undefined && status !== null && (
          matchDetails(open, cell, status)
        )}
      </ProductDialog>
    </div>
  );
}
