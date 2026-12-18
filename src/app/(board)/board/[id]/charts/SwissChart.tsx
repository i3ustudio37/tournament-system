'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { swissRankColumns } from '@participant/model/rankColumns';
import { LEGACY_SWISS_RANK_CRITERIA } from '@participant/model/view';
import type { BracketRound } from '@participant/model/bracket';
import type { StandingsView } from '@/lib/board/ops-model';
import { SegmentedControl, Button } from '@/ds';
import { SwissRankHeading } from '@/components/SwissRankHeading';
import { swissRounds } from '@/app/p/[slug]/phone/bracket/swiss-records';
import { swissColumns, swissStartColumn } from '@/app/p/[slug]/phone/bracket/swiss-columns';
import { defaultRound } from '@/app/p/[slug]/phone/bracket/rounds';
import type { ChartInitialUi } from './StageChart';
import { RoundArrows } from './RoundArrows';
import { useMousePan } from './useMousePan';
import { useSize } from './useSize';
import { useBoardPortrait } from './useBoardPortrait';
import styles from './charts.module.css';

function scrollToRound(element: HTMLDivElement, left: number) {
  element.scrollTo({ left, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

function SwissRankTables({ standings, wide, canSplit }: { standings?: StandingsView; wide: boolean; canSplit: boolean }) {
  const rows = standings?.tables.flatMap((t) => t.rows) ?? [];
  const rank = swissRankColumns(rows, standings?.swissCriteria ?? LEGACY_SWISS_RANK_CRITERIA, wide);
  const tableStyle = {
    '--swiss-rank-columns': rank.columns.map((column) => `${column.width}px`).join(' '),
    '--swiss-rank-width': `${rank.columns.reduce((sum, column) => sum + column.width, 0)}px`,
  } as CSSProperties;
  const split = canSplit && rows.length > 10;
  const tables = split ? [rows.slice(0, Math.ceil(rows.length / 2)), rows.slice(Math.ceil(rows.length / 2))] : [rows];
  return <div className={styles.swissRank}>
    <SwissRankHeading rank={rank} />
    <div className={styles.swissTables} style={tableStyle}>{tables.map((table, i) => <div key={i} className={styles.swissTable} role="table" aria-label="積分表" tabIndex={0}>
      <div role="row" className={styles.standingRow}>
        <span role="columnheader">名次</span><span role="columnheader">隊伍</span>
        {rank.columns.map((column) => <span role="columnheader" key={column.label} aria-label={column.accessibleLabel}>{column.label}</span>)}
      </div>
      {table.map((row) => <div role="row" key={row.teamId} className={styles.standingRow}>
        <span role="cell">{row.rank}</span><span role="cell">{row.name}</span>
        {rank.columns.map((column) => <span role="cell" key={column.label}>{column.value(row)}</span>)}
      </div>)}
    </div>)}</div>
  </div>;
}

export function SwissChart({ rounds, standings, nextRound, onMatch, onDrawNext, initialUi }: { initialUi?: ChartInitialUi; rounds: BracketRound[]; standings?: StandingsView; nextRound: number | null; onMatch: (id: string) => void; onDrawNext: (round: number) => void }) {
  const pan = useMousePan();
  const [mode, setMode] = useState(initialUi?.mode ?? 'diagram');
  const [active, setActive] = useState(() => nextRound ? nextRound - 1 : defaultRound(rounds));
  const { ref: host, width, height } = useSize<HTMLDivElement>();
  const ref = useRef<HTMLDivElement>(null);
  const [arrowTop, setArrowTop] = useState<number>();
  const [position, setPosition] = useState({ left: 0, max: 0 });
  const portrait = width < 900 && height > 850;
  const columns = swissColumns(Math.max(0, width - 48), true);
  const narrow = useBoardPortrait();
  const minimumWidth = narrow ? 272 : 0;
  const columnWidth = Math.max(minimumWidth, portrait ? (width - 104) / 3 : columns.width);
  const count = minimumWidth ? Math.max(1, Math.floor((width - 48 + 16) / (columnWidth + 16))) : portrait ? 3 : columns.count;
  const initial = swissStartColumn(nextRound ? nextRound - 1 : defaultRound(rounds), count, rounds.length);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.scrollTo({ left: Math.max(0, initial * (columnWidth + 16) - 24) });
    setPosition({ left: element.scrollLeft, max: Math.max(0, element.scrollWidth - element.clientWidth) });
    setArrowTop(element.offsetTop + element.clientHeight / 2);
  }, [initial, columnWidth, mode, height]);
  const go = (index: number) => {
    const element = ref.current;
    if (!element) return;
    // Align the requested column to the viewport start, even if already visible.
    element.dataset.mouseScroll = '';
    const max = Math.max(0, element.scrollWidth - element.clientWidth);
    const left = Math.max(0, Math.min(max, index * (columnWidth + 16)));
    setActive(left >= max && max > 0 ? rounds.length - 1 : index);
    scrollToRound(element, left);
  };
  const selectRound = (index: number) => {
    const element = ref.current;
    if (!element) return;
    delete element.dataset.mouseScroll;
    scrollToRound(element, Math.max(0, Math.max(0, index - count + 1) * (columnWidth + 16) - 24));
  };
  const move = (direction: number) => {
    const left = ref.current?.scrollLeft ?? 0;
    go(direction > 0 ? Math.floor((left + 1) / (columnWidth + 16)) + 1 : Math.ceil((left - 1) / (columnWidth + 16)) - 1);
  };
  const trackPosition = (element: HTMLDivElement) => {
    const left = element.scrollLeft, max = Math.max(0, element.scrollWidth - element.clientWidth);
    setPosition((old) => old.left === left && old.max === max ? old : { left, max });
    let index = Math.round(left / (columnWidth + 16));
    if (!element.hasAttribute('data-mouse-scroll')) index += count - 1;
    else if (max > 0 && left >= max - 1) index = rounds.length - 1;
    setActive(Math.max(0, Math.min(rounds.length - 1, index)));
  };
  const grouped = swissRounds(rounds);
  return <div ref={host} className={styles.swiss} data-board-swiss>
    <div className={styles.controls}><div /><div className={styles.dots} role="group" aria-label="瑞士制輪次">{mode === 'diagram' && rounds.map((round, i) => <button key={round.key} aria-label={round.title} aria-pressed={active === i} onClick={() => selectRound(i)} />)}</div><div className={styles.controlRight}><SegmentedControl size="sm" tone="ink" staticIndicator className={styles.inkSegment} aria-label="瑞士制顯示方式" options={[{ value: 'diagram', label: '圖' }, { value: 'table', label: '表' }]} value={mode} onChange={setMode} /></div></div>
    {mode === 'diagram' && <RoundArrows top={arrowTop} previous={position.left > 1 ? () => move(-1) : undefined} next={position.left < position.max - 1 ? () => move(1) : undefined} />}
    {mode === 'table' ? <SwissRankTables standings={standings} wide={!narrow} canSplit={width >= 1000} /> :
      <div ref={ref} className={styles.swissScroll} data-swiss-scroll data-mouse-pan {...pan} data-portrait={portrait || undefined} onScroll={(event) => trackPosition(event.currentTarget)}>
        <div className={styles.swissTrack}>{grouped.map(({ round, groups }, index) => {
          const reserved = round.matches.length === 0 || round.matches.every((c) => c.row.badge === 'reserved');
          const time = round.matches.find((c) => c.scheduledAt)?.row.time;
          return <section key={round.key} className={styles.swissColumn} style={{ width: columnWidth }} aria-label={round.title}>
            <div className={styles.swissHead}><b>{round.title}</b>{!reserved && time && <small>{time}</small>}</div>
            {reserved ? <div className={`${styles.swissGroup} ${styles.undrawn}`}>{nextRound === index + 1 ? <Button size="md" onClick={() => onDrawNext(index + 1)}>抽第 {index + 1} 輪</Button> : '尚未抽籤'}</div> : groups.map((group) => <section key={group.key} className={styles.swissGroup}>
              <div className={styles.record}><span>{group.won} 勝 {group.lost} 敗</span><span>{group.teamCount} 隊</span></div>
              {group.matches.map(({ card: { row }, crossGroup }) => {
                if (row.badge === 'bye') {
                  const team = row.a.teamId === null ? row.b : row.a;
                  return <div key={row.id} className={`${styles.swissMatch} ${styles.swissBye}`} data-swiss-bye>
                    <span className={styles.swissCourt}>輪空</span>
                    <span className={styles.swissTeam}>{team.name}</span>
                    {row.byeScore && <span className={styles.swissScore}>{row.byeScore}</span>}
                  </div>;
                }
                const scores = row.badge === 'done' ? row.score?.split(' : ') : undefined;
                return <button key={row.id} data-chart-match={row.id} className={styles.swissMatch} aria-label={`${row.a.name} 對 ${row.b.name}`} onClick={() => onMatch(row.id)}>
                  <span className={styles.swissCourt}>{row.courtNo === null ? '場地待定' : row.courtName.trim() || `場地 ${row.courtNo}`}{portrait && crossGroup && <small className={styles.cross}>跨組</small>}</span>
                  {[row.a, row.b].map((side, j) => <span key={j} className={styles.swissTeam} data-side={j} data-state={side.winner ? 'win' : row.badge === 'done' ? 'lose' : undefined}>{side.hint ?? side.name}</span>)}
                  <span className={styles.versus}>vs</span>
                  {!portrait && crossGroup && <span className={styles.cross}>跨組</span>}
                  {row.badge === 'playing' && <span className={styles.playingBadge}>進行中</span>}
                  {scores && <span className={styles.swissScore}>{scores.map((score, j) => <span key={j} data-state={[row.a, row.b][j].winner ? 'win' : 'lose'}>{j > 0 && <i> : </i>}{score}</span>)}</span>}
                </button>;
              })}
            </section>)}
          </section>;
        })}</div>
      </div>}
  </div>;
}
