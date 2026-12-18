'use client';

import { useState, type CSSProperties } from 'react';
import type { RoundRobinCell, RoundRobinGroup } from '@participant/model/bracket';
import { ProductDialog } from '@/components/ProductDialog';
import { roundRobinMatchDetail } from '@/lib/stages/schedule-view-model';
import { cycleLabel, RoundRobinCycleScore } from '../../bracket/RoundRobinCycleScore';
import cycleStyles from '../../bracket/round-robin-cycles.module.css';
import styles from './charts.module.css';

function CycleMatch({ cell, cycle, teams }: {
  cell: RoundRobinCell;
  cycle: number;
  teams: readonly [RoundRobinGroup['teams'][number], RoundRobinGroup['teams'][number]];
}) {
  const { row, result } = cell;
  const detail = roundRobinMatchDetail(row);
  const playing = row.badge === 'playing';
  const started = playing || row.badge === 'done';
  const homeFirst = row.a.teamId === teams[0].teamId;
  const scores = detail.score?.split(' : ');

  return <li>
    <h4>{[cycleLabel(cycle), row.matchNo, detail.court].filter(Boolean).join(' · ')}</h4>
    {started ? <div className={`${styles.match} ${styles.rrCycleMatch}`} data-playing={playing || undefined}>
      {playing && <small className={styles.rrPlaying}>進行中</small>}
      {teams.map((team, index) => {
        const winner = (index === 0 && result === 'win') || (index === 1 && result === 'loss');
        const score = scores?.[homeFirst ? index : 1 - index] ?? '—';
        return <div key={team.teamId} className={styles.teamLine} data-state={winner ? 'win' : undefined}>
          <span className={styles.name} title={team.name}>{team.name}</span>
          <span>{score}</span>
        </div>;
      })}
    </div> : <span>{detail.time}</span>}
  </li>;
}

export function RoundRobinCycleTable({ group, cycles }: {
  group: RoundRobinGroup;
  cycles: readonly RoundRobinGroup[];
}) {
  const [activePair, setActivePair] = useState<{ row: number; column: number } | null>(null);
  const titleFor = (row: number, column: number) => `${group.teams[row].name} 對 ${group.teams[column].name}`;

  return <>
    <div className={`${styles.rrTable} ${styles.rrMultiTable} ${cycleStyles.cycleGrid}`} role="table" aria-label={`${group.title}對戰表`}
      style={{
        gridTemplateColumns: `95px repeat(${group.teams.length}, minmax(48px, 1fr))`,
        '--cycle-count': cycles.length,
      } as CSSProperties}>
      <div role="row" className={styles.rrRow}>
        <div role="columnheader" className={styles.rrHeader} />
        {group.teams.map((team, i) => <div role="columnheader" key={team.teamId} className={styles.rrHeader}><i className={styles.seed}>{i + 1}</i></div>)}
      </div>
      {group.teams.map((team, i) => <div role="row" className={styles.rrRow} key={team.teamId}>
        <div role="rowheader" className={styles.rrName}><i className={styles.seed}>{i + 1}</i><span title={team.name}>{team.name}</span></div>
        {group.teams.map((opponent, j) => {
          if (i === j) return <div key={opponent.teamId} role="cell" className={styles.rrCell} data-state="self" />;
          const cells = cycles.map(cycle => cycle.cells[i]?.[j]);
          const scores = cells.map((cell, index) => <RoundRobinCycleScore key={index}
            live={cell?.row.badge === 'playing'} score={cell?.row.badge === 'done' ? cell.text : null} outcome={cell?.result} />);
          return <div key={opponent.teamId} role="cell" className={styles.rrCell}>
            {cells.some(Boolean)
              ? <button type="button" aria-haspopup="dialog"
                  aria-expanded={activePair?.row === i && activePair.column === j}
                  onClick={() => setActivePair({ row: i, column: j })}>
                  <span className="sr-only">{titleFor(i, j)} </span>
                  {scores}
                </button>
              : scores}
          </div>;
        })}
      </div>)}
    </div>
    <ProductDialog open={activePair !== null} onClose={() => setActivePair(null)} width={360}
      title={activePair && titleFor(activePair.row, activePair.column)}>
      {activePair && <ol className={styles.rrCycleDetails}>
        {cycles.map((cycle, index) => {
          const cell = cycle.cells[activePair.row]?.[activePair.column];
          return cell && <CycleMatch key={cell.matchId} cell={cell} cycle={index + 1}
            teams={[group.teams[activePair.row], group.teams[activePair.column]]} />;
        })}
      </ol>}
    </ProductDialog>
  </>;
}
