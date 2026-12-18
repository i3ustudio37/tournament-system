'use client';

import { matchOutcome } from '@participant/model/outcome';

import { useLayoutEffect, useRef, useState } from 'react';
import type { CrossTable } from '@/app/(app)/t/[id]/bracket/model';
import { RR_DIAGRAM_SIZES, rrCellStatus, rrLayout, rrLineStyle } from './rr-diagram-model';
import styles from './RRDiagram.module.css';

export { RR_DIAGRAM_SIZES, rrCellStatus, rrLayout, rrLineStyle, type RRLineStatus, type RRLayout } from './rr-diagram-model';

/** No roster vertex circles. */
export function RRDiagram({ table, stageName }: { table: CrossTable; stageName: string }) {
  // Hover or focus previews a match; a click or Enter keeps it highlighted.
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Where each name sits, measured once drawn, for the my-team backdrop behind it.
  const names = useRef(new Map<string, SVGTextElement>());
  const [nameBoxes, setNameBoxes] = useState<ReadonlyMap<string, { x: number; y: number; width: number; height: number }>>(new Map());
  const nameKey = table.entrants.map((entrant) => `${entrant.id}:${entrant.name}`).join('|');
  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      if (!live) return;
      const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
      for (const [id, text] of names.current) {
        const box = text.getBBox();
        boxes.set(id, { x: box.x, y: box.y, width: box.width, height: box.height });
      }
      setNameBoxes(boxes);
    };
    measure();
    // The web font can land after the first measurement and change the widths.
    void document.fonts?.ready.then(measure);
    return () => { live = false; };
  }, [nameKey]);
  const active = hovered ?? selected;
  const count = table.entrants.length;
  if (count < RR_DIAGRAM_SIZES.min || count > RR_DIAGRAM_SIZES.max) return null;
  const layout = rrLayout(count);
  const CORNERS = layout.vertices;
  const size = layout.size;
  const middle = size / 2;
  const pairsIn = (cells: CrossTable['cells']) => table.entrants.flatMap((entrant, a) => table.entrants.flatMap((other, b) => {
    if (b <= a) return [];
    const cell = cells.get(entrant.id)?.get(other.id);
    if (cell === undefined) return [];
    return [{ a, b, cell, status: rrCellStatus(cell) }];
  }));
  const pairs = pairsIn(table.cells);
  const groupPairs = table.cycleCells?.flatMap(pairsIn) ?? pairs;
  const groupCells = table.cycleCells ?? [table.cells];
  const title = `${stageName} · ${table.label} 組`;
  const aria = `${title} 循環賽連線圖，${count} 隊 ${pairs.length} 場`;
  const lines = pairs.map((pair) => {
    const [x1, y1] = CORNERS[pair.a];
    const [x2, y2] = CORNERS[pair.b];
    const length = Math.hypot(x2 - x1, y2 - y1);
    const [mx, my] = layout.labels.get(`${pair.a}:${pair.b}`) ?? [(x1 + x2) / 2, (y1 + y2) / 2];
    return { ...pair, x1, y1, x2, y2, ux: (x2 - x1) / length, uy: (y2 - y1) / length, mx, my };
  });
  const geometry = lines;
  const activeLine = geometry.find((line) => `${line.a}:${line.b}` === active);
  const toggle = (key: string) => setSelected((current) => (current === key ? null : key));
  const matchText = (line: (typeof geometry)[number]) =>
    `${table.entrants[line.a].name} 對 ${table.entrants[line.b].name}，場次 ${line.cell.matchNo ?? '—'}，${{ done: '已完賽', live: '進行中', sched: '待賽', nop: '不用打' }[line.status]} ${line.cell.text}`;
  const emphasis = (key: string) => (active === null ? undefined : active === key ? 'on' : 'off');
  return (
    <figure className={styles.figure} aria-label={aria}>
      <div className={styles.drawing}>
        <svg viewBox={`0 0 ${size} ${size}`} role="group" aria-label={aria} className={styles.svg}
          style={{ width: `calc((var(--space-32) * 2 + var(--space-10) + var(--space-1)) * ${(size / 300).toFixed(3)})` }}>
          <title>{aria}</title>
          {geometry.map((line) => (
            <g key={`${line.a}:${line.b}`} data-emphasis={emphasis(`${line.a}:${line.b}`)} className={styles.lineGroup}>
              <title>{matchText(line)}</title>
              {line.status === 'live' && <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2}
                className={`bocce-live-breathe ${styles.glow}`} />}
              <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} data-status={line.status}
                style={active === `${line.a}:${line.b}`
                  ? { ...rrLineStyle(line.status), stroke: 'var(--accent)', strokeWidth: Math.max(rrLineStyle(line.status).strokeWidth, 3.5) }
                  : rrLineStyle(line.status)} strokeLinecap="round" />
              <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} className={styles.hitLine} aria-hidden="true"
                onPointerEnter={() => setHovered(`${line.a}:${line.b}`)} onPointerLeave={() => setHovered(null)}
                onClick={() => toggle(`${line.a}:${line.b}`)} />
            </g>
          ))}
          {geometry.map((line) => {
            const scores = line.cell.text.split(/\s*:\s*/).map(Number);
            return (
              <g key={`labels:${line.a}:${line.b}`} data-emphasis={emphasis(`${line.a}:${line.b}`)} className={styles.labelGroup}>
                <g transform={`translate(${line.mx - 22} ${line.my - (line.status === 'live' ? 21 : 14)})`}
                  className={`${styles.matchLabel} ${line.status === 'live' ? styles.liveLabel : ''} ${line.status === 'done' && line.cell.outcome === 'draw' ? styles.drawLabel : ''}`}
                  role="button" tabIndex={0} aria-label={matchText(line)} aria-pressed={selected === `${line.a}:${line.b}`}
                  onPointerEnter={() => setHovered(`${line.a}:${line.b}`)} onPointerLeave={() => setHovered(null)}
                  onFocus={() => setHovered(`${line.a}:${line.b}`)} onBlur={() => setHovered(null)}
                  onClick={() => toggle(`${line.a}:${line.b}`)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    toggle(`${line.a}:${line.b}`);
                  }}>
                  {line.status === 'live' && <rect width={44} height={42} className={styles.labelPulse} />}
                  <rect width={44} height={line.status === 'live' ? 42 : 28} />
                  <text data-draw={line.status === 'done' && line.cell.outcome === 'draw' || undefined} x={22} y={11} textAnchor="middle">{line.status === 'done' && line.cell.outcome === 'draw' ? '和' : '場次'}</text>
                  <text x={22} y={24} textAnchor="middle" className={styles.matchNo}>{line.cell.matchNo ?? '—'}</text>
                  {line.status === 'live' && <text x={22} y={37} textAnchor="middle">進行中</text>}
                </g>
                {(line.status === 'done' || line.status === 'live') && scores.length === 2 && scores.every(Number.isFinite)
                  && scores.map((score, side) => {
                    const x = side === 0 ? line.x1 + line.ux * 38 : line.x2 - line.ux * 38;
                    const y = side === 0 ? line.y1 + line.uy * 38 : line.y2 - line.uy * 38;
                    const outcome = matchOutcome({ status: line.status === 'done' ? 'done' : '', scoreA: scores[0], scoreB: scores[1] });
                    const winner = outcome === (side === 0 ? 'a' : 'b');
                    return <g key={side} className={outcome === 'draw' ? styles.draw : winner ? styles.winner : styles.score}>
                      <circle cx={x} cy={y} r={11} /><text x={x} y={y} textAnchor="middle" dominantBaseline="central">{score}</text>
                    </g>;
                  })}
              </g>
            );
          })}
          {table.entrants.map((entrant) => {
            const box = nameBoxes.get(entrant.id);
            // Transparent until the public board's my-team rule fills it.
            return box === undefined ? null : <rect key={`team:${entrant.id}`} data-team-id={entrant.id} aria-hidden="true" fill="none"
              x={box.x - 4} y={box.y - 2} width={box.width + 8} height={box.height + 4} rx={4} />;
          })}
          {table.entrants.map((entrant, index) => {
            const [x, y] = CORNERS[index];
            const chars = [...entrant.name];
            const anchor = x < middle - 10 ? 'end' : x > middle + 10 ? 'start' : 'middle';
            const tx = anchor === 'end' ? x - 8 : anchor === 'start' ? x + 8 : x;
            const involved = activeLine !== undefined && (activeLine.a === index || activeLine.b === index);
            return <text key={entrant.id} ref={(node) => { if (node === null) names.current.delete(entrant.id); else names.current.set(entrant.id, node); }} x={tx} y={y < middle ? y - 22 : y + 22}
              textAnchor={anchor} className={styles.teamName} data-emphasis={activeLine === undefined ? undefined : involved ? 'on' : 'off'}>
              <title>{entrant.name}</title>
              <tspan>{chars.slice(0, 8).join('')}</tspan>
              {chars.length > 8 && <tspan x={tx} dy={16}>{chars.slice(8, 15).join('')}{chars.length > 15 ? '…' : ''}</tspan>}
            </text>;
          })}
        </svg>
      </div>
      <figcaption className={styles.caption}>
        <div className={styles.heading}><strong>{title}</strong><span>完成 {groupPairs.filter((pair) => pair.status === 'done').length}／{groupPairs.length} 場</span></div>
        <ol className={styles.teams}>{table.entrants.map((entrant, index) => {
          const completed = groupCells.flatMap(cells => [...(cells.get(entrant.id)?.values() ?? [])]).filter((cell) => rrCellStatus(cell) === 'done');
          const involved = activeLine !== undefined && (activeLine.a === index || activeLine.b === index);
          return <li key={entrant.id} data-emphasis={involved ? 'on' : undefined}><span>{index + 1}</span><span title={entrant.name}><span data-team-id={entrant.id}>{entrant.name}</span></span>
            <span>{completed.filter((cell) => cell.outcome === 'win').length} 勝 {completed.some((cell) => cell.outcome === 'draw') && <>{completed.filter((cell) => cell.outcome === 'draw').length} 和 </>}{completed.filter((cell) => cell.outcome === 'loss').length} 敗</span></li>;
        })}</ol>
        <div className={styles.legend}><span>實線＝已完賽</span><span>紅色粗虛線＝進行中</span><span>細虛線＝待賽</span><span>點虛線＝不用打</span><span>綠色粗框＝勝方得分</span><span>指向或點一下連線、場次可強調該場</span></div>
      </figcaption>
    </figure>
  );
}
