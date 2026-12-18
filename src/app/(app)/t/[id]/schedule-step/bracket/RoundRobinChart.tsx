/* Source: src/app/(board)/board/[id]/charts/RoundRobinChart.tsx @ d96ea36a */
'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { EmptyState } from '@/components/EmptyState';
import type { RoundRobinGroup } from '@participant/model/bracket';
import { roundRobinDiagramLayout, roundRobinTeamLines } from '@participant/ui/roundRobinLabels';
import { Popover, SegmentedControl } from '@/ds';
import { roundRobinMatchDetail, scheduleMatchLabel } from '@/lib/stages/schedule-view-model';
import type { ChartInitialUi } from './StageChart';
import { cycleLabel } from '../../bracket/RoundRobinCycleScore';
import type { OrganizerRoundRobinCycles } from './organizer-stage-chart';
import { RoundRobinCycleTable } from './RoundRobinCycleTable';
import { GroupChips } from './GroupChips';
import { coordinate } from './coordinate';
import { useSize } from './useSize';
import styles from './charts.module.css';

const subscribeMode = (callback: () => void) => { window.addEventListener('storage', callback); return () => window.removeEventListener('storage', callback); };
const readMode = (key: string) => { try { const mode = localStorage.getItem(key); return mode === 'table' || mode === 'diagram' ? mode : null; } catch { return null; } };

const POPOVER_WIDTH = 280;

function useMatchPopover(group: RoundRobinGroup) {
  const [active, setActive] = useState<{ matchId: string; x: number; y: number } | null>(null);
  const activeMatch = active && group.cells.flat().find(cell => cell?.matchId === active.matchId)?.row;
  if (active && !activeMatch) setActive(null);
  const trigger = useRef<SVGGElement | null>(null);
  const popover = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = () => clearTimeout(closeTimer.current);
  const restoreFocus = useRef(false);
  const close = useCallback(() => {
    clearTimeout(closeTimer.current);
    const element = trigger.current;
    if (restoreFocus.current) requestAnimationFrame(() => element?.focus());
    restoreFocus.current = false;
    setActive(null);
  }, []);
  const leave = (event: ReactPointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    cancelClose();
    closeTimer.current = setTimeout(close, 130);
  };
  const open = (matchId: string, element: SVGGElement, fromKeys: boolean, point?: { x: number; y: number }) => {
    cancelClose();
    const bounds = element.getBoundingClientRect();
    const x = point?.x ?? (bounds.left + bounds.right) / 2;
    const y = point?.y ?? (bounds.top + bounds.bottom) / 2;
    trigger.current = element;
    restoreFocus.current = fromKeys;
    setActive(current => current?.matchId === matchId && !fromKeys ? current : { matchId, x, y });
  };
  useEffect(() => {
    if (!active) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !popover.current?.contains(target)) {
        restoreFocus.current = false;
        close();
      }
    };
    const dismissOnScroll = (event: Event) => {
      if (!popover.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', dismissOutside);
    window.addEventListener('scroll', dismissOnScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('scroll', dismissOnScroll, true);
      window.removeEventListener('resize', close);
      clearTimeout(closeTimer.current);
    };
  }, [active, close]);
  return { active, activeMatch, popover, cancelClose, close, leave, open };
}

/** Only line lengths change; labels and score/node circles retain the nominal App ×1.25 sizes. */
export function RoundRobinDiagram({ group, width, maxHeight, previewMatchId, onMatch, keepBoardLayout = false }: {
  group: RoundRobinGroup; width: number; maxHeight: number; previewMatchId?: string; onMatch?: (id: string) => void; keepBoardLayout?: boolean;
}) {
  const { active, activeMatch, popover, cancelClose, close: dismiss, leave, open } = useMatchPopover(group);
  const [previewDismissed, setPreviewDismissed] = useState(false);
  const previewMatch = !previewDismissed && previewMatchId
    ? group.cells.flat().find(cell => cell?.matchId === previewMatchId)?.row : undefined;
  const detail = activeMatch ? roundRobinMatchDetail(activeMatch) : previewMatch && roundRobinMatchDetail(previewMatch);
  const close = () => { dismiss(); setPreviewDismissed(true); };
  const base = roundRobinDiagramLayout(group.teams.length);
  const xs = base.vertices.map((v) => v.x), ys = base.vertices.map((v) => v.y);
  const labelAdvance = keepBoardLayout ? 17.5 : 18;
  const labelWidth = Math.max(...group.teams.map((t) => Math.min(4, Array.from(t.name).length) * labelAdvance));
  const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
  const scale = Math.max(.1, Math.min((width - labelWidth) / spanX, (maxHeight - 121) / spanY));
  const vertices = base.vertices.map((v) => ({ x: v.x * scale, y: v.y * scale }));
  const labels = base.labels.map((label, i) => ({ x: vertices[i].x, y: vertices[i].y + (label.position === 'above' ? -50 - (group.teams.length === 5 && (i === 1 || i === 4) ? 40 : 0) : 40) }));
  const playingEdges = base.edges.filter(({ a, b }) => group.cells[a][b]?.row.badge === 'playing').map(({ a, b }) => ({ x: (vertices[a].x + vertices[b].x) / 2, y: (vertices[a].y + vertices[b].y) / 2 }));
  const minX = Math.min(Math.min(...vertices.map((v) => v.x)) - labelWidth / 2, ...playingEdges.map((p) => p.x - 32.5));
  const maxX = Math.max(Math.max(...vertices.map((v) => v.x)) + labelWidth / 2, ...playingEdges.map((p) => p.x + 32.5));
  const minY = Math.min(...labels.map((v) => v.y)) - 21;
  const plotWidth = maxX - minX, plotHeight = Math.max(...labels.map((v) => v.y)) + 10 - minY;
  const letter = group.title.replace(/\s*組$/, '').trim();
  return <div className={styles.diagramWrap} data-board-diagram={keepBoardLayout || undefined}><svg className={styles.diagram} width={Math.round(plotWidth)} height={Math.round(plotHeight - 1e-6)} viewBox={`${coordinate(minX)} ${coordinate(minY)} ${coordinate(plotWidth)} ${coordinate(plotHeight)}`} aria-label={`${group.title}對戰圖`} onPointerLeave={onMatch ? undefined : leave}>
    {Array.from(letter).length <= 2 && <text data-group-letter x={(Math.max(...xs) + Math.min(...xs)) * scale / 2} y={(Math.max(...ys) + Math.min(...ys)) * scale / 2} textAnchor="middle" dominantBaseline="central" fontSize={Math.round(plotHeight / 1.44)} fontWeight={800} fill="var(--text)" fillOpacity={.12}>{letter}</text>}
    {base.edges.map(({ a, b, scores }) => {
      const cell = group.cells[a][b];
      if (!cell) return null;
      const done = cell.row.badge === 'done', playing = cell.row.badge === 'playing';
      const va = vertices[a], vb = vertices[b], nums = cell.text.split(' : ');
      const middle = { x: (va.x + vb.x) / 2, y: (va.y + vb.y) / 2 };
      // Shorten the hit stroke near shared vertices so an adjacent edge cannot take over there.
      const fraction = Math.min(.2, 18 / Math.hypot(vb.x - va.x, vb.y - va.y));
      const vx = (vb.x - va.x) * fraction, vy = (vb.y - va.y) * fraction;
      return <g key={`${a}:${b}`}
        data-chart-match={cell.matchId} role="button" tabIndex={0} aria-haspopup="dialog"
        aria-expanded={onMatch ? undefined : active?.matchId === cell.matchId || previewMatch?.id === cell.matchId}
        aria-label={`${group.teams[a].name} 對 ${group.teams[b].name}`}
        onPointerEnter={event => {
          if (onMatch || event.pointerType !== 'mouse') return;
          open(cell.matchId, event.currentTarget, false, { x: event.clientX, y: event.clientY });
        }}
        onPointerLeave={onMatch ? undefined : leave}
        onClick={event => {
          if (onMatch) onMatch(cell.matchId);
          else open(cell.matchId, event.currentTarget, false, { x: event.clientX, y: event.clientY });
        }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          if (onMatch) onMatch(cell.matchId);
          else open(cell.matchId, event.currentTarget, true);
        }}>
        <line x1={coordinate(va.x + vx)} y1={coordinate(va.y + vy)} x2={coordinate(vb.x - vx)} y2={coordinate(vb.y - vy)}
          className={styles.edgeHit} stroke="transparent" strokeWidth={12} />
        <line data-edge-line x1={coordinate(va.x)} y1={coordinate(va.y)} x2={coordinate(vb.x)} y2={coordinate(vb.y)} stroke={playing ? 'var(--accent)' : done ? 'var(--text-muted)' : 'var(--border-strong)'} strokeWidth={playing ? 3.75 : 2} strokeDasharray={playing ? '8.75 6.25' : done ? undefined : '3.75 5'} />
        {done && nums.length === 2 && scores.map((p, i) => {
          const win = i === 0 ? cell.result === 'win' : cell.result === 'loss';
          const from = i === 0 ? va : vb, point = { x: p.x * scale, y: p.y * scale };
          return <g key={i}>{win && <line x1={coordinate(from.x)} y1={coordinate(from.y)} x2={coordinate(point.x)} y2={coordinate(point.y)} stroke="var(--green-600)" strokeWidth={4.375} strokeLinecap="round" />}<circle data-score-circle cx={coordinate(point.x)} cy={coordinate(point.y)} r={12.5} fill={win ? 'var(--green-600)' : cell.result === 'draw' ? 'var(--n-300)' : 'var(--surface)'} /><text x={coordinate(point.x)} y={coordinate(point.y + 5)} textAnchor="middle" fontSize={14} fontWeight={800} fill={win ? 'var(--on-accent)' : 'var(--text)'}>{nums[i]}</text></g>;
        })}
        {playing && <g><rect x={coordinate(middle.x - 32.5)} y={coordinate(middle.y - 12.5)} width={65} height={25} rx={12.5} fill="var(--surface)" stroke="var(--accent)" strokeWidth={1.25} /><text x={coordinate(middle.x)} y={coordinate(middle.y + 5)} textAnchor="middle" fontSize={14} fontWeight={600} fill="var(--accent)">進行中</text></g>}
      </g>;
    })}
    {vertices.map((v, i) => <g key={group.teams[i].teamId}>
      <circle data-team-circle cx={coordinate(v.x)} cy={coordinate(v.y)} r={16.25} fill="var(--chart-node)" />
      <text x={coordinate(v.x)} y={coordinate(v.y + 5)} textAnchor="middle" fontSize={14} fontWeight={700} fill="var(--on-accent)">{i + 1}</text>
      <text x={coordinate(labels[i].x)} y={coordinate(labels[i].y)} textAnchor="middle" fontSize={18} fontWeight={600} fill="var(--surface)" stroke="var(--surface)" strokeWidth={5} paintOrder="stroke" strokeLinejoin="round">{roundRobinTeamLines(group.teams[i].name).map((line, j) => <tspan key={j} x={coordinate(labels[i].x)} dy={j ? 20 : 0}>{line}</tspan>)}</text>
      <text data-team-label x={coordinate(labels[i].x)} y={coordinate(labels[i].y)} textAnchor="middle" fontSize={18} fontWeight={600} fill="var(--text)">{roundRobinTeamLines(group.teams[i].name).map((line, j) => <tspan key={j} x={coordinate(labels[i].x)} dy={j ? 20 : 0}>{line}</tspan>)}</text>
    </g>)}
  </svg>
    {detail && (active ? createPortal(<div
      ref={popover} onPointerEnter={cancelClose} onPointerLeave={leave}
      className={styles.edgePopover} style={{
        left: Math.max(8, Math.min(active.x + 12, window.innerWidth - POPOVER_WIDTH - 8)),
        top: Math.max(8, Math.min(active.y + 12, window.innerHeight - 200)),
      }}>
      <MatchPopover detail={detail} close={close} />
    </div>, document.body) : <div className={styles.previewPopover}><MatchPopover detail={detail} close={close} /></div>)}
  </div>;
}

function MatchPopover({ detail, close }: { detail: ReturnType<typeof roundRobinMatchDetail>; close: () => void }) {
  return <Popover open onClose={close} title={detail.title} width={POPOVER_WIDTH}>
    <div className={styles.matchDetail}>
      <span>{detail.court} · {detail.time}</span>
      <strong>{detail.teamA} · {detail.teamB}</strong>
      {detail.score && <b>{detail.score}</b>}
    </div>
  </Popover>;
}

export function RoundRobinTable({ group }: { group: RoundRobinGroup }) {
  return <div className={styles.rrTable} role="table" aria-label={`${group.title}對戰表`} style={{ gridTemplateColumns: `95px repeat(${group.teams.length},minmax(0,1fr))` }}>
    <div className={styles.rrHeader} />{group.teams.map((team, i) => <div role="columnheader" key={team.teamId} className={styles.rrHeader}><i className={styles.seed}>{i + 1}</i></div>)}
    {group.teams.map((team, i) => <div role="row" className={styles.rrRow} key={team.teamId}>
      <div role="rowheader" className={styles.rrName}><i className={styles.seed}>{i + 1}</i><span>{team.name}</span></div>
      {group.cells[i].map((cell, j) => {
        const nums = cell?.text.split(' : ');
        return <div key={j} role="cell" className={styles.rrCell} data-chart-match={cell?.matchId} data-state={i === j ? 'self' : cell?.result === 'win' ? 'win' : cell?.row.badge === 'playing' ? 'playing' : undefined} aria-label={cell ? `${team.name} 對 ${group.teams[j].name}` : undefined}>{cell?.row.matchNo && <small>{scheduleMatchLabel(cell.row.matchNo)}</small>}<span>{cell?.row.badge === 'done' && nums?.length === 2 ? <>{cell.result === 'win' ? <b data-win>{nums[0]}</b> : <span>{nums[0]}</span>}:{cell.result === 'loss' ? <b>{nums[1]}</b> : <span>{nums[1]}</span>}</> : cell?.row.badge === 'playing' ? <span className={styles.rrPlaying}>進行中</span> : ''}</span></div>;
      })}
    </div>)}
  </div>;
}

export function RoundRobinChart({ stageId, groups, initialUi, multiCycle }: {
  initialUi?: ChartInitialUi; stageId: string; groups: RoundRobinGroup[]; multiCycle?: OrganizerRoundRobinCycles;
}) {
  const [selectedCycle, setSelectedCycle] = useState<number | null>(null);
  const [picked, setMode] = useState<string | null>(initialUi?.mode ?? null);

  const [groupKey, setGroupKey] = useState(groups[initialUi?.page ?? 0]?.key);
  const { ref, width, height } = useSize<HTMLDivElement>();
  const key = `organizer:rr-mode:${stageId}`;
  const stored = useSyncExternalStore(subscribeMode, () => readMode(key), () => null);
  const mode = picked ?? stored ?? 'diagram';
  const group = groups.find(({ key }) => key === groupKey) ?? groups[0];
  if (!group) return null;
  const empty = group.teams.length === 0;
  const table = mode === 'table' || group.teams.length >= 6;
  const groupIndex = groups.indexOf(group);
  const cycles = multiCycle?.groupsByCycle.map(groups => groups[groupIndex]);
  const cycle = selectedCycle ?? multiCycle?.defaultCycle ?? 1;
  const diagramGroup = cycles?.[cycle - 1] ?? group;
  const choices = groups.map((entry) => ({ value: entry.key, label: entry.groupLabel ?? entry.title }));
  const shortTitle = Array.from(group.title.replace(/\s*組$/, '').trim()).length <= 2;
  const headingHeight = cycles && !shortTitle ? 32 : 0;
  return <div className={styles.roundRobin} data-board-rr data-mode={mode}>
    {(groups.length > 1 || groups.some((entry) => entry.teams.length < 6)) && <div className={styles.groupBar}>
      <GroupChips groups={choices} value={group.key} onChange={(value) => { setGroupKey(value); ref.current?.scrollTo({ top: 0 }); }} />
      {groups.some((entry) => entry.teams.length < 6) && <SegmentedControl size="sm" tone="ink" className={styles.segment} aria-label="賽程圖顯示方式" options={[{ value: 'diagram', label: '圖' }, { value: 'table', label: '表' }]} value={mode} onChange={(value) => { setMode(value); try { localStorage.setItem(key, value); } catch { /* Storage may be blocked. */ } }} />}
    </div>}
    {cycles && !table && !empty && <SegmentedControl size="sm" tone="ink" className={styles.cycleSegment}
      role="group" aria-label="循環" value={String(cycle)}
      options={cycles.map((_, index) => ({ value: String(index + 1), label: cycleLabel(index + 1) }))}
      onChange={value => setSelectedCycle(Number(value))} />}
    {!table && !empty && <div className={cycles ? `${styles.legend} ${styles.cycleLegend}` : styles.legend} aria-label="比賽狀態圖例">{['已完賽', '勝方', '進行中', '未開始'].map((label, i) => (i === 3 || diagramGroup.cells.some(row =>
      row.some(cell => cell?.row.badge === (i === 2 ? 'playing' : 'done')))) && <span key={label}><i data-kind={i} />{label}</span>)}</div>}
    <div ref={ref} className={styles.rrScroll} data-rr-scroll>
      <section className={`${styles.rrCard} ${table ? '' : styles.diagramCard}`} key={group.key} aria-label={group.title} data-rr-group={group.key}>
        {!empty && (table || !shortTitle) && <h3>{group.title}</h3>}
        {empty ? <EmptyState icon="calendar-days" title="晉級後產生對戰" /> : table
          ? cycles ? <RoundRobinCycleTable group={group} cycles={cycles} /> : <RoundRobinTable group={group} />
          : width > 0 && <RoundRobinDiagram group={diagramGroup} width={Math.min(width, 380) - 24} maxHeight={Math.min(height, 560) - 32.5 - headingHeight} previewMatchId={initialUi?.previewMatchId} />}
      </section>
    </div>
  </div>;
}
