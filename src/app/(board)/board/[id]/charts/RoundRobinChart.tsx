'use client';

import { useId, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { EmptyState } from '@/components/EmptyState';
import type { RoundRobinCycles } from '@participant/model/roundRobinCycles';
import type { RoundRobinGroup } from '@participant/model/bracket';
import { RoundRobinDiagram } from '@/app/(app)/t/[id]/schedule-step/bracket/RoundRobinChart';
import { cycleLabel, RoundRobinCycleScore } from '@/app/(app)/t/[id]/bracket/RoundRobinCycleScore';
import organizerStyles from '@/app/(app)/t/[id]/schedule-step/bracket/charts.module.css';
import { ProductDialog } from '@/components/ProductDialog';
import { Button, SegmentedControl } from '@/ds';
import type { ChartInitialUi } from './StageChart';
import { GroupChips } from './GroupChips';
import { useSize } from './useSize';
import styles from './charts.module.css';

const subscribeMode = (callback: () => void) => { window.addEventListener('storage', callback); return () => window.removeEventListener('storage', callback); };
const readMode = (key: string) => { try { const mode = localStorage.getItem(key); return mode === 'table' || mode === 'diagram' ? mode : null; } catch { return null; } };

export function RoundRobinTable({ group, onMatch }: { group: RoundRobinGroup; onMatch: (id: string) => void }) {
  return <div className={styles.rrTable} role="table" aria-label={`${group.title}對戰表`} style={{ gridTemplateColumns: `95px repeat(${group.teams.length},minmax(0,1fr))` }}>
    <div className={styles.rrHeader} />{group.teams.map((team, i) => <div role="columnheader" key={team.teamId} className={styles.rrHeader}><i className={styles.seed}>{i + 1}</i></div>)}
    {group.teams.map((team, i) => <div role="row" className={styles.rrRow} key={team.teamId}>
      <div role="rowheader" className={styles.rrName}><i className={styles.seed}>{i + 1}</i><span>{team.name}</span></div>
      {group.cells[i].map((cell, j) => {
        const nums = cell?.text.split(' : ');
        return <button key={j} role="cell" className={styles.rrCell} data-chart-match={cell?.matchId} data-state={i === j ? 'self' : cell?.result === 'win' ? 'win' : cell?.row.badge === 'playing' ? 'playing' : undefined} disabled={!cell} onClick={() => cell && onMatch(cell.matchId)} aria-label={cell ? `${team.name} 對 ${group.teams[j].name}` : undefined}>{cell?.row.badge === 'done' && nums?.length === 2 ? <>{cell.result === 'win' ? <b data-win>{nums[0]}</b> : <span>{nums[0]}</span>}:{cell.result === 'loss' ? <b>{nums[1]}</b> : <span>{nums[1]}</span>}</> : cell?.row.badge === 'playing' ? <span className={styles.rrPlaying}>進行中</span> : ''}</button>;
      })}
    </div>)}
  </div>;
}

function CycleTable({ group, cycles, onMatch }: {
  group: RoundRobinGroup;
  cycles: RoundRobinGroup[];
  onMatch: (id: string) => void;
}) {
  const [pair, setPair] = useState<{ row: number; column: number } | null>(null);
  const headingPrefix = useId();
  const pairTitle = pair ? `${group.teams[pair.row].name} 對 ${group.teams[pair.column].name}` : '';
  return <>
    <div className={styles.rrTable} data-cycle-table role="table" aria-label={`${group.title}對戰表`}
      style={{ gridTemplateColumns: `95px repeat(${group.teams.length},minmax(0,1fr))`, '--cycle-count': cycles.length } as CSSProperties}>
      <div className={styles.rrHeader} />
      {group.teams.map((team, i) => <div role="columnheader" key={team.teamId} className={styles.rrHeader}><i className={styles.seed}>{i + 1}</i></div>)}
      {group.teams.map((team, i) => <div role="row" className={styles.rrRow} key={team.teamId}>
        <div role="rowheader" className={styles.rrName}><i className={styles.seed}>{i + 1}</i><span>{team.name}</span></div>
        {group.teams.map((opponent, j) => {
          if (i === j) return <div key={opponent.teamId} role="cell" className={styles.rrCell} data-state="self" />;
          const cells = cycles.map(cycle => cycle.cells[i]?.[j]);
          const scores = cells.map((cell, index) => <RoundRobinCycleScore key={index} live={cell?.row.badge === 'playing'}
            score={cell?.row.badge === 'done' ? cell.text : null} outcome={cell?.result} />);
          return <div key={opponent.teamId} role="cell" className={styles.rrCell} data-cycle-cell>
            {cells.some(Boolean) ? <Button variant="ghost" className={styles.cycleCellButton}
              style={{ display: 'grid', alignContent: 'center', gap: 0, padding: 0, height: '100%' }}
              aria-label={`${team.name} 對 ${opponent.name}`} aria-haspopup="dialog"
              onClick={() => setPair({ row: i, column: j })}>{scores}</Button> : scores}
          </div>;
        })}
      </div>)}
    </div>
    {pair && <ProductDialog open onClose={() => setPair(null)} title={pairTitle}>
        <ol className={organizerStyles.rrCycleDetails}>
          {cycles.map((cycle, index) => {
            const cell = cycle.cells[pair.row]?.[pair.column];
            if (!cell) return null;
            const { row } = cell;
            const playing = row.badge === 'playing';
            const pending = row.badge === 'pending';
            const scores = row.score?.split(' : ');
            const rowFirst = row.a.teamId === group.teams[pair.row].teamId;
            const heading = [cycleLabel(index + 1), row.matchNo, row.courtName].filter(Boolean).join(' · ');
            const headingId = pending ? `${headingPrefix}-${index}` : undefined;
            return <li key={cell.matchId}>
              <h4 id={headingId}>{heading}{pending && <span className="sr-only"> {pairTitle}</span>}</h4>
              <Button variant="ghost" block aria-describedby={headingId}
                style={{ display: 'block', height: 'auto', padding: 0, border: 0 }}
                onClick={() => { setPair(null); onMatch(cell.matchId); }}>
                <span className={`${organizerStyles.match} ${organizerStyles.rrCycleMatch}`} data-playing={playing || undefined}>
                  {playing && <small className={organizerStyles.rrPlaying}>進行中</small>}
                  {pending ? <span>{row.time}</span> : [pair.row, pair.column].map((team, side) =>
                    <span key={team} className={organizerStyles.teamLine}
                      data-state={cell.result === (side === 0 ? 'win' : 'loss') ? 'win' : undefined}>
                      <span className={organizerStyles.name} title={group.teams[team].name}>{group.teams[team].name}</span>
                      <span>{scores?.[rowFirst ? side : 1 - side] ?? '—'}</span>
                    </span>)}
                </span>
              </Button>
            </li>;
          })}
        </ol>
    </ProductDialog>}
  </>;
}

export function RoundRobinChart({ stageId, groups, onMatch, initialUi, cycles }: { initialUi?: ChartInitialUi; stageId: string; groups: RoundRobinGroup[]; cycles?: RoundRobinCycles; onMatch: (id: string) => void }) {
  const [picked, setMode] = useState<string | null>(initialUi?.mode ?? null);

  const [pickedCycle, setCycle] = useState<number | null>(null);
  const [groupKey, setGroupKey] = useState(groups[initialUi?.page ?? 0]?.key);
  const { ref, width, height } = useSize<HTMLDivElement>();
  const key = `board:rr-mode:${stageId}`;
  const stored = useSyncExternalStore(subscribeMode, () => readMode(key), () => null);
  const mode = picked ?? stored ?? 'diagram';
  const group = groups.find(({ key }) => key === groupKey) ?? groups[0];
  if (!group) return null;
  const empty = group.teams.length === 0;
  const table = mode === 'table' || group.teams.length >= 6;
  const activeCycle = pickedCycle ?? cycles?.defaultCycle ?? 1;
  const groupCycles = cycles?.groupsByCycle.map(groups => groups.find(entry => entry.groupNo === group.groupNo) ?? group);
  const choices = groups.map((entry) => ({ value: entry.key, label: entry.groupLabel ?? entry.title }));
  const shortTitle = Array.from(group.title.replace(/\s*組$/, '').trim()).length <= 2;
  return <div className={styles.roundRobin} data-board-rr data-mode={mode}>
    {(groups.length > 1 || groups.some((entry) => entry.teams.length < 6)) && <div className={styles.groupBar}>
      <GroupChips groups={choices} value={group.key} onChange={(value) => { setGroupKey(value); ref.current?.scrollTo({ top: 0 }); }} />
      {groups.some((entry) => entry.teams.length < 6) && <SegmentedControl size="sm" tone="ink" staticIndicator className={styles.inkSegment} aria-label="賽程圖顯示方式" options={[{ value: 'diagram', label: '圖' }, { value: 'table', label: '表' }]} value={mode} onChange={(value) => { setMode(value); try { localStorage.setItem(key, value); } catch { /* Storage may be blocked. */ } }} />}
    </div>}
    {!table && !empty && cycles && <div className={styles.groupBar}>
      <SegmentedControl size="sm" tone="ink" staticIndicator className={styles.inkSegment} role="group" aria-label="循環"
        options={cycles.groupsByCycle.map((_, index) => ({ label: cycleLabel(index + 1), value: String(index + 1) }))}
        value={String(activeCycle)} onChange={(value) => setCycle(Number(value))} />
    </div>}
    {!table && !empty && <div className={styles.legend} aria-label="比賽狀態圖例">{['已完賽', '勝方', '進行中', '未開始'].map((label, i) => <span key={label}><i data-kind={i} />{label}</span>)}</div>}
    <div ref={ref} className={styles.rrScroll} data-rr-scroll>
      <section className={`${styles.rrCard} ${table ? '' : styles.diagramCard}`} key={group.key} aria-label={group.title} data-rr-group={group.key}>
        {!empty && (table || !shortTitle) && <h3>{group.title}</h3>}
        {empty ? <EmptyState icon="calendar-days" title="晉級後產生對戰" /> : table ? (groupCycles ? <CycleTable group={group} cycles={groupCycles} onMatch={onMatch} /> : <RoundRobinTable group={group} onMatch={onMatch} />) : width > 0 && <RoundRobinDiagram group={groupCycles?.[activeCycle - 1] ?? group} width={Math.min(width, 380) - 24} maxHeight={Math.min(height, 560) - 32.5} onMatch={onMatch} keepBoardLayout />}
      </section>
    </div>
  </div>;
}
