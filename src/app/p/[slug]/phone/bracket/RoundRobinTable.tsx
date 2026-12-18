'use client';

import { RoundRobinCycleScore } from '@/app/(app)/t/[id]/bracket/RoundRobinCycleScore';
import { Button } from '@/ds';
import { DrawScore } from '@/components/DrawScore';

import type { CSSProperties } from 'react';
import type { RoundRobinCell, RoundRobinGroup } from '@participant/model/bracket';
import styles from './bracket.module.css';

export interface RoundRobinFullLayout {
  nameWidth: number; cellWidth: number; headerHeight: number; rowHeight: number;
  tableWidth: number; tableHeight: number; scroll: boolean;
}

/** 同 App 最終版；區域已扣安全範圍、把手、直向標題。網頁橫向視窗不轉。 */
export function roundRobinFullLayout(width: number, height: number, teamCount: number, rotate = true, wide = false): RoundRobinFullLayout {
  const count = Math.max(1, teamCount);
  // 畫板99名字欄120；寬版可用空間較多時再放大，仍留每隊至少32。手機保持96。
  const nameWidth = wide ? Math.min(220, Math.max(120, Math.min(width * 0.2, width - count * 32))) : 96;
  const headerHeight = 28;
  const availableCellWidth = ((rotate ? height : width) - nameWidth) / count;
  const availableRowHeight = ((rotate ? width : height) - headerHeight) / count;
  const cellWidth = Math.max(32, availableCellWidth), rowHeight = Math.max(22, Math.min(56, availableRowHeight));
  return { nameWidth, headerHeight, cellWidth, rowHeight, tableWidth: nameWidth + cellWidth * teamCount,
    tableHeight: headerHeight + rowHeight * teamCount, scroll: availableCellWidth < 32 || availableRowHeight < 22 };
}

/** 格子裡的比分：沒開始空白；進行中紅字「進行中」；完賽 a:b，勝方那一側綠色粗體、輸方那一側粗體。 */
function Score({ cell }: { cell: RoundRobinCell }) {
  const done = cell.row.badge === 'done';
  const nums = cell.text.split(' : ');

  if (cell.row.badge === 'pending') return null;
  if (!done || nums.length !== 2) {
    return <span className={styles.scoreText} data-state={cell.row.badge === 'playing' ? 'playing' : 'muted'}>{cell.row.badge === 'playing' ? '進行中' : cell.text}</span>;
  }

  if (cell.result === 'draw') return <DrawScore score={cell.text} draw />;

  return (
    <span className={`${styles.scoreText} tnum`} data-state="done">
      <span data-side="a" data-result={cell.result === 'win' ? 'win' : undefined}>{nums[0]}</span>:<span data-side="b" data-result={cell.result === 'loss' ? 'loss' : undefined}>{nums[1]}</span>
    </span>
  );
}

/** 種子圓（20）：追蹤的隊用 info 底。 */
export function Seed({ n, marked }: { n: number; marked: boolean }) {
  return <span className={styles.seed} data-marked={marked ? '' : undefined}>{n}</span>;
}

/**
 * 循環賽「表」（同 App `Table`）：名字欄＋每隊一欄、每場比賽一格。`full` 是全螢幕版：名字欄固定在左、
 * 表頭固定在上，兩者都用 `position: sticky`，所以橫向捲動時表頭一定和內容同步。
 */
export function cycleRowHeight(count: number) {
  return Math.max(48, 18 * count + 12);
}

export function RoundRobinTable({ group, followed, full, onMatch, onTeam, layout, compact = false, cycles, onPair }: {
  group: RoundRobinGroup;
  followed: ReadonlySet<string>;
  full: boolean;
  onMatch: (matchId: string) => void;
  onTeam: (teamId: string) => void;
  cycles?: RoundRobinGroup[];
  onPair?: (row: number, column: number, trigger: HTMLElement) => void;
  layout?: RoundRobinFullLayout;
  /** 僅手機卡片使用；寬版與全螢幕保留原有結構。 */
  compact?: boolean;
}) {
  const columns = { '--rr-columns': group.teams.length, ...(layout ? {
    '--rr-name-width': `${layout.nameWidth}px`, '--rr-cell-width': `${layout.cellWidth}px`,
    '--rr-row-height': `${layout.rowHeight}px`, '--rr-header-height': `${layout.headerHeight}px`,
    width: layout.tableWidth, ...(cycles ? {} : { height: layout.tableHeight }),
  } : {}), ...(cycles && { '--rr-row-height': `${cycleRowHeight(cycles.length)}px` }) } as CSSProperties;

  const nameCell = (i: number) => {
    const team = group.teams[i], marked = followed.has(team.teamId);
    return (
      <div className={styles.nameCell} role="rowheader" data-followed={marked ? '' : undefined}>
        <button type="button" className={styles.nameButton} aria-label={`隊伍 ${team.name}`} onClick={() => onTeam(team.teamId)}>
          <Seed n={i + 1} marked={marked} />
          <span className={styles.teamName} data-followed={marked ? '' : undefined}>{team.name}</span>
        </button>
      </div>
    );
  };
  const scoreCells = (i: number) => {
    const team = group.teams[i];
    return group.cells[i].map((cell, j) => {
      if (cycles && i !== j) {
        const cells = cycles.map(cycle => cycle.cells[i]?.[j] ?? null);
        const scores = cells.map((value, index) => <RoundRobinCycleScore key={index}
          live={value?.row.badge === 'playing'} score={value?.row.badge === 'done' ? value.text : null} outcome={value?.result} />);
        return <div key={j} className={styles.cell} role="cell" data-cycle-cell>
          {cells.some(Boolean) ? <Button variant="ghost" className={styles.cycleCellButton}
            style={{ display: 'grid', alignContent: 'center', gap: 0, padding: 0, height: '100%' }}
            aria-label={`${team.name} 對 ${group.teams[j].name}`} aria-haspopup="dialog"
            onClick={event => onPair?.(i, j, event.currentTarget)}>{scores}</Button> : scores}
        </div>;
      }
      const state = i === j ? 'self' : cell?.result === 'draw' ? 'draw' : cell?.result === 'win' ? 'win' : cell?.row.badge === 'playing' ? 'playing' : 'plain';

      return (
        <div key={j} className={styles.cell} role="cell" data-state={state}>
          {cell
            ? (
              <button type="button" className={styles.cellButton} aria-label={`${team.name} 對 ${group.teams[j].name}：${cell.text}`} onClick={() => onMatch(cell.matchId)}>
                <Score cell={cell} />
              </button>
            )
            : <span className={styles.cellEmpty}>{i === j ? '' : '—'}</span>}
        </div>
      );
    });
  };

  if (compact && !full && !layout) return (
    <div className={`${styles.table} ${styles.compactTable}`} style={columns} role="table" aria-label={`${group.title} 對戰表`} data-cycle-table={cycles ? '' : undefined} data-rr-compact>
      <div className={styles.compactNames} role="rowgroup">
        <div className={styles.tableHead} role="row"><div className={styles.corner} role="columnheader" /></div>
        {group.teams.map((team, i) => <div key={team.teamId} className={styles.tableRow} role="row">{nameCell(i)}</div>)}
      </div>
      <div className={styles.compactScores} tabIndex={0} role="region" aria-label={`${group.title} 比分，可左右捲動`}>
        <div role="rowgroup" className={styles.compactGrid}>
          <div className={styles.tableHead} role="row">
            {group.teams.map((team, i) => <div key={team.teamId} className={styles.headCell} role="columnheader" aria-label={team.name}><Seed n={i + 1} marked={followed.has(team.teamId)} /></div>)}
          </div>
          {group.teams.map((team, i) => <div key={team.teamId} className={styles.tableRow} role="row">{scoreCells(i)}</div>)}
        </div>
      </div>
    </div>
  );

  return (
    <div className={styles.table} data-full={full ? '' : undefined} data-fit={layout && !cycles ? '' : undefined} data-cycle-table={cycles ? '' : undefined} data-narrow={layout && layout.cellWidth < 36 || undefined}
      style={columns} role="table" aria-label={`${group.title} 對戰表`}>
      <div className={styles.tableHead} role="row">
        <div className={styles.corner} role="columnheader" />
        {group.teams.map((team, index) => (
          <div key={team.teamId} className={styles.headCell} role="columnheader" aria-label={team.name}>
            <Seed n={index + 1} marked={followed.has(team.teamId)} />
          </div>
        ))}
      </div>
      {group.teams.map((team, i) => {
        const marked = followed.has(team.teamId);

        return (
          <div key={team.teamId} className={styles.tableRow} role="row" data-followed={layout && marked || undefined}>
            {nameCell(i)}
            {scoreCells(i)}
          </div>
        );
      })}
    </div>
  );
}
