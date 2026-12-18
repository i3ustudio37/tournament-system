'use client';

import { DrawScore } from '@/components/DrawScore';

import { useId } from 'react';
import { StartTimingBadge } from '@/components/StartTimingBadge';
import { Icon } from '@/ds';
import { rrCellStatus } from '@/components/rr-diagram-model';
import { matchNumberLabel } from '@/lib/stages/labels';
import { ST } from '@/lib/ui/status';
import type { CrossTable, Entrant } from './model';
import styles from './bracket.module.css';

function Cell({ table, row, column, keepPartsWhole }: { table: CrossTable; row: Entrant; column: Entrant; keepPartsWhole: boolean }) {
  const id = useId();
  if (row.id === column.id) return <td className={styles.self} aria-label="同一隊"><span aria-hidden="true">—</span></td>;
  const cell = table.cells.get(row.id)?.get(column.id);
  if (cell === undefined) return <td aria-label="沒有對戰" />;
  const status = rrCellStatus(cell);
  const draw = status === 'done' && cell.outcome === 'draw';
  const label = status === 'live' ? '進行中' : status === 'sched' ? '待賽' : status === 'nop' ? '不用打'
    : cell.outcome === 'win' ? '勝' : cell.outcome === 'loss' ? '敗' : cell.outcome === 'draw' ? '和' : '完成';
  const icon = status === 'live' ? 'radio' : status === 'sched' ? 'clock' : status === 'nop' ? 'ban'
    : cell.outcome === 'loss' ? 'x' : 'check';
  const score = status === 'done' || status === 'live' ? cell.text : '';
  const timeMeta = [matchNumberLabel(cell.matchNo), cell.time].filter(Boolean).join(' · ');
  const meta = [timeMeta, cell.court].filter(Boolean).join(' · ');
  return (
    <td className={`${styles.crossCell} ${status === 'live' ? 'bocce-live-cell' : ''} ${cell.outcome === 'loss' && status === 'done' ? styles.scoreLoss : ''}`}
      aria-labelledby={`${id}-teams ${id}-status ${id}-meta`}
      aria-label={`${row.name} 對 ${column.name}，${label}${cell.timing ? ` ${ST[cell.timing].label}` : ''} ${score} ${meta}${cell.actualClock != null ? ` 實際 ${cell.actualClock}` : ''}`}>
      <span id={`${id}-teams`} className="sr-only">{row.name} 對 {column.name}，</span>
      <span id={`${id}-status`} className={styles.cellMain} style={{ flexWrap: 'wrap', whiteSpace: 'normal' }}>{!draw && <Icon name={icon} size={12} color={status === 'live' ? 'var(--accent)' : label === '勝' ? 'var(--success)' : 'var(--text-muted)'} />}
        {!draw && label}<StartTimingBadge timing={cell.timing ?? null} overdueWindow={cell.overdueWindow ?? null} /><strong><DrawScore score={score} draw={draw} /></strong></span>
      {keepPartsWhole ? <small id={`${id}-meta`} className={`${styles.matchNumber} ${styles.metaParts}`}>
        {[matchNumberLabel(cell.matchNo), cell.time, cell.actualClock != null ? `實際 ${cell.actualClock}` : null, cell.court]
          .filter((part): part is string => Boolean(part))
          .map((part, index) => <span key={part}>{index > 0 && <span aria-hidden="true"> · </span>}<span className={styles.metaPart}>{part}</span></span>)}
      </small> : <small id={`${id}-meta`} className={styles.matchNumber}>{timeMeta}{cell.actualClock != null && <span data-start-timing style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-1)' }}>{timeMeta && ' · '}<Icon name="play" size={12} />實際 {cell.actualClock}</span>}{cell.court && `${timeMeta ? ' · ' : ''}${cell.court}`}</small>}
    </td>
  );
}

/** `keepPartsWhole` (organizer bracket): 場次、時間、場地 each wrap as a unit instead of breaking mid-way. */
export function CrossTableView({ table, keepPartsWhole = false, scrollLabel }: { table: CrossTable; keepPartsWhole?: boolean; scrollLabel?: string }) {
  return (
    <div data-region-scroll={scrollLabel ? true : undefined} role={scrollLabel ? 'region' : undefined} aria-label={scrollLabel} tabIndex={scrollLabel ? 0 : undefined} className={`${styles.crossTable} cross-table data-table`}>
      <table style={{ minWidth: `calc(var(--space-32) * ${(1.6 + table.entrants.length * 0.75).toFixed(2)})` }}>
        <caption>{table.label} 組交叉表</caption>
        <thead><tr><th scope="col">隊伍</th>{table.entrants.map((entrant, index) =>
          <th key={entrant.id} scope="col" title={entrant.name} aria-label={`${index + 1} ${entrant.name}`}><span data-team-id={entrant.id}>{index + 1}</span></th>)}</tr></thead>
        <tbody>{table.entrants.map((row, index) => <tr key={row.id} data-my-team-row>
          <th scope="row"><span className={styles.rowName}><span className={styles.rowNumber}>{index + 1}</span><span title={row.name} data-team-id={row.id}>{row.name}</span></span></th>
          {table.entrants.map((column) => <Cell key={column.id} table={table} row={row} column={column} keepPartsWhole={keepPartsWhole} />)}
        </tr>)}</tbody>
      </table>
    </div>
  );
}
