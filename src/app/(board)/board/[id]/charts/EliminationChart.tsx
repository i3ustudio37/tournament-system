'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { bracketScrollTarget, defaultBracketSelection, fitBracketBox, layoutTree, type EliminationChart as Chart } from '@participant/model/bracket';
import type { RankGroup } from '@participant/model/rankView';
import { SegmentedControl } from '@/ds';
import { mobileTreeChart, treePodium } from '@/app/p/[slug]/phone/bracket/mobile-tree';
import { minimapTarget } from '@/app/p/[slug]/phone/bracket/minimap';
import { nearestPage } from '@/app/p/[slug]/phone/bracket/paging';
import { eliminationPaging } from '@/lib/board/elimination-paging';
import { EliminationMatchMeta } from '@/app/(app)/t/[id]/schedule-step/bracket/EliminationMatchMeta';
import type { ChartInitialUi } from './StageChart';
import { coordinate } from './coordinate';
import { RoundArrows } from './RoundArrows';
import { GroupChips } from './GroupChips';
import { useMousePan } from './useMousePan';
import { useSize } from './useSize';
import { useBoardPortrait, useNarrowBoard } from './useBoardPortrait';
import styles from './charts.module.css';

export const MINIMAP_IDLE_MS = 2500;

const EMPTY_FOLLOWS: ReadonlySet<string> = new Set();
const EMPTY_RANK_GROUPS: RankGroup[] = [];
const BOX = { width: 175, height: 90, colGap: 25, rowGap: 22.5, headerHeight: 0 };
const WIDE_BOX = { ...BOX, width: 220 };
const GROUP_WIDE_BOX = { ...BOX, width: 300 };
const MIN_BOX = { ...BOX, width: 140, colGap: 15 };
const NARROW_BOX = { ...BOX, width: 240 };
const EMPTY_ROUNDS: Chart['sections'][number]['rounds'] = [];

export function EliminationChart({ chart: source, bronzeId, onMatch, initialUi, rankGroups = EMPTY_RANK_GROUPS, preview = false }: { preview?: boolean; rankGroups?: RankGroup[]; initialUi?: ChartInitialUi; chart: Chart; bronzeId?: string; onMatch: (id: string) => void }) {
  const { chart, bronze } = useMemo(() => mobileTreeChart(source, bronzeId), [source, bronzeId]);
  const [sectionKey, setSectionKey] = useState(chart.sections.find((s) => s.region === initialUi?.region)?.key ?? defaultBracketSelection([chart], EMPTY_FOLLOWS).sectionKey);
  const section = chart.sections.find((s) => s.key === sectionKey) ?? chart.sections[0];
  const groups = [...new Map(chart.sections.map((s) => [s.group ?? null, { value: s.group ?? null, label: s.groupLabel ?? String(s.group ?? '') }])).values()];
  const showGroups = groups.length > 1;
  const { ref: scroller, width, height } = useSize<HTMLDivElement>();
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [viewport, setViewport] = useState({ height: 0, top: 0 });
  const [initialScrollCorrection, setInitialScrollCorrection] = useState(0);
  const initialScrollPosition = useRef(0);
  const positionedSection = useRef<string | undefined>(undefined);
  const pan = useMousePan();
  const userScrolling = useRef(false);
  const [mapVisible, setMapVisible] = useState(false);
  const [mapHovered, setMapHovered] = useState(false);
  const [mapFocused, setMapFocused] = useState(false);
  const mapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(mapTimer.current), []);
  const revealMap = () => {
    setMapVisible(true); clearTimeout(mapTimer.current);
    mapTimer.current = setTimeout(() => setMapVisible(false), MINIMAP_IDLE_MS);
  };
  const rounds = section?.rounds ?? EMPTY_ROUNDS;
  const isPlacement = section?.region === 'placement';
  const showPodium = !isPlacement;
  const sectionBronze = !chart.doubleElim && !isPlacement ? bronze : undefined;
  const narrow = useBoardPortrait();
  const minimum = useNarrowBoard() && !preview ? NARROW_BOX : MIN_BOX;
  const columns = rounds.length + (showPodium ? 1 : 0);
  const inset = preview ? 0 : 24;
  const preferredBox = minimum === NARROW_BOX ? NARROW_BOX : narrow ? BOX : showGroups && !preview ? GROUP_WIDE_BOX : columns > 4 ? WIDE_BOX : BOX;
  const box = useMemo(() => {
    const available = width - 2 * inset;
    const minimumWidth = columns * (minimum.width + minimum.colGap) - minimum.colGap;
    return width > 0 && available < minimumWidth
      ? minimum
      : fitBracketBox(preferredBox, columns, available, minimum.width, minimum.colGap);
  }, [columns, inset, minimum, preferredBox, width]);
  const stride = box.width + box.colGap;
  const { contentWidth, stops } = useMemo(() => eliminationPaging(columns, stride, box.colGap, inset, width), [columns, stride, box.colGap, inset, width]);
  const dots = stops.length > 1;
  const offsets = useMemo(() => stops.map(({ left }) => left), [stops]);
  const layout = useMemo(() => layoutTree(rounds, box), [rounds, box]);
  const cards = useMemo(() => [...rounds.flatMap((r) => r.matches), ...(sectionBronze ? [sectionBronze] : [])], [rounds, sectionBronze]);
  const final = layout.boxes.at(-1);
  const bronzeBox = useMemo(() => sectionBronze && final
    ? { matchId: sectionBronze.row.id, roundKey: 'bronze', x: final.x, y: final.y + 145 } : null, [sectionBronze, final]);
  const boxes = useMemo(() => [...layout.boxes, ...(bronzeBox ? [bronzeBox] : [])], [layout.boxes, bronzeBox]);
  const podium = useMemo(() => section && showPodium ? treePodium(source, section, rankGroups, bronze).filter((p) => p.teamId !== null) : [], [source, section, rankGroups, bronze, showPodium]);
  const podiumX = inset + rounds.length * stride;
  const contentHeight = Math.max(layout.height, bronzeBox ? bronzeBox.y + BOX.height + 22.5 : 0);
  const mapScale = 144 / Math.max(contentWidth, contentHeight);
  const mapSize = width > 0 && height > 0 && (contentWidth > width || contentHeight > height)
    ? { width: contentWidth * mapScale, height: contentHeight * mapScale } : null;
  const map = mapSize && { width: Math.floor(mapSize.width * 1.25) + 17, height: Math.floor(mapSize.height * 1.25) + 17 };
  const target = bracketScrollTarget(cards, EMPTY_FOLLOWS, 0);
  const targetY = boxes.find((box) => box.matchId === target?.row.id)?.y ?? 0;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !width || !section) return;
    if (section.key === positionedSection.current) return;
    const initialColumn = positionedSection.current === undefined ? initialUi?.round ?? 0 : 0;
    positionedSection.current = section.key;
    element.removeAttribute('data-mouse-scroll');
    const stop = stops.find(({ column }) => column >= initialColumn) ?? stops.at(-1)!;
    element.scrollTo({ left: stop.left });
  }, [section, scroller, initialUi?.round, stops, width]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    setViewport({ height: element.getBoundingClientRect().height, top: element.offsetTop });
    element.scrollTo({ top: initialUi?.scrollTop ?? targetY });
    initialScrollPosition.current = element.scrollTop;
    // Native scrolling rounds to whole CSS pixels, but the reference offset can be fractional.
    setInitialScrollCorrection(initialUi?.scrollTop === undefined ? 0 : element.scrollTop - initialUi.scrollTop);
  }, [sectionKey, scroller, initialUi?.scrollTop, targetY, height, dots]);
  const paths = useMemo(() => layout.lines.map((line) => `M ${inset + line.from.x} ${coordinate(line.from.y)} H ${inset + (line.from.x + line.to.x) / 2} V ${coordinate(line.to.y)} H ${inset + line.to.x}`), [layout.lines, inset]);
  const tree = useMemo(() => {
    const cardsById = new Map(cards.map((card) => [card.row.id, card]));
    return <>
        <svg width={contentWidth} height={contentHeight} aria-hidden="true" className={styles.lines}>
          {paths.map((path, i) => <path key={i} d={path} />)}
          {showPodium && final && <path d={`M ${inset + final.x + box.width} ${final.y + 45} H ${podiumX}`} />}
        </svg>
        {boxes.map((b) => {
          const card = cardsById.get(b.matchId)!;
          const { row } = card;
          const scores = row.badge === 'done' ? row.score?.split(' : ') : undefined;
          return <button key={b.matchId} className={styles.match} data-chart-match={b.matchId} data-playing={row.badge === 'playing' || undefined} style={{ left: b.x + inset, top: coordinate(b.y), width: box.width, height: BOX.height }} onClick={() => { if (!preview) onMatch(b.matchId); }} aria-label={`${row.a.name} 對 ${row.b.name}`}>
            {preview ? <span className={styles.meta}>{row.courtNo === null ? '場地待定' : row.courtName.trim() || `場地 ${row.courtNo}`} · {row.time}</span>
              : <EliminationMatchMeta className={styles.meta} row={row} splitTime />}
            {[row.a, row.b].map((side, i) => <span key={i} className={styles.teamLine} data-state={preview && side.teamId ? 'landing' : side.winner ? 'win' : row.badge === 'done' ? 'lose' : !side.teamId ? 'hint' : undefined}><span className={styles.name}>{preview && side.teamId && side.hint && <em>{side.hint}</em>}{side.teamId ? side.name : chart.doubleElim || isPlacement ? side.hint ?? side.name : '待定'}</span>{scores && <span>{scores[i]}</span>}</span>)}
          </button>;
        })}
        {bronzeBox && <span className={styles.bronze} style={{ left: bronzeBox.x + inset, top: bronzeBox.y - 27.5 }}>季軍賽</span>}
        {showPodium && final && <div className={styles.podium} style={{ left: podiumX, top: final.y, width: box.width }}>{podium.map((p) => <div key={p.place} data-champion={p.place === 1 || undefined}><small>{p.label}</small><b>{p.name}</b></div>)}</div>}
    </>;
  }, [cards, contentWidth, contentHeight, paths, final, podiumX, boxes, inset, box.width, preview, onMatch, chart.doubleElim, isPlacement, bronzeBox, podium, showPodium]);
  const mapDrawing = useMemo(() => <>
    {paths.map((path, i) => <path key={i} d={path} />)}
    {boxes.map((b) => <rect key={b.matchId} x={inset + b.x} y={b.y} width={box.width} height={BOX.height} rx={15} />)}
    {final && podium.length > 0 && <rect x={podiumX} y={final.y} width={box.width} height={BOX.height} rx={15} />}
  </>, [paths, boxes, inset, box.width, final, podium.length, podiumX]);
  if (!section) return null;

  const alternateRegion = chart.doubleElim ? 'losers' : 'placement';
  const regions = chart.sections.filter((s) => (s.group ?? null) === (section.group ?? null)
    && (s.region === 'winners' || s.region === alternateRegion));
  const headings = [...rounds.map((r) => ({ key: r.key, title: r.title })), ...(showPodium ? [{ key: 'podium', title: '名次' }] : [])];
  const active = nearestPage(position.left, offsets);
  const previous = stops.findLast(({ left }) => left < position.left - 0.5);
  const next = stops.find(({ left }) => left > position.left + 0.5);
  const scrollTo = (left: number, top?: number) => {
    scroller.current?.scrollTo({ left, top, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  return <div className={styles.elimination} data-board-elimination data-preview={preview || undefined} onWheelCapture={() => { userScrolling.current = true; revealMap(); }} onPointerDownCapture={() => { userScrolling.current = true; }} onKeyDownCapture={() => { userScrolling.current = true; }} onClickCapture={() => { userScrolling.current = true; revealMap(); }} onPointerMove={(event) => { if (event.pointerType === 'mouse') revealMap(); }}>
    {(regions.length > 1 || showGroups) && <div className={styles.groupBar}>
      <GroupChips groups={groups} value={section.group ?? null} onChange={(group) => setSectionKey(chart.sections.find((s) => (s.group ?? null) === group)?.key ?? section.key)} />
      {regions.length > 1 && <SegmentedControl size={preview ? 'md' : 'sm'} tone={preview ? 'accent' : 'ink'} staticIndicator={!preview} className={preview ? styles.segment : styles.inkSegment} aria-label={chart.doubleElim ? '勝部與敗部' : '區域'} options={regions.map((s) => ({
        value: s.key, label: s.region === 'placement' ? '名次路徑' : s.region === 'losers' ? '敗部' : chart.doubleElim ? '勝部' : '冠軍路徑',
      }))} value={section.key} onChange={setSectionKey} />}
    </div>}
    {dots && <div className={styles.roundControls}>
      <div className={styles.dots} role="group" aria-label="輪次">{stops.map(({ column, left }, i) => <button key={headings[column].key} type="button" aria-label={headings[column].title} aria-pressed={i === active} onClick={() => scrollTo(left)} />)}</div>
    </div>}
    <div className={styles.treeHead} data-board-tree-head><div style={{ width: contentWidth, transform: `translateX(${-position.left}px)` }}>{headings.map(({ key, title }, i) => <span key={key} style={{ left: inset + i * stride, width: box.width }}>{title}</span>)}</div></div>
    <div ref={scroller} className={styles.treeScroll} data-board-tree data-mouse-pan data-snap={dots || undefined} {...pan} tabIndex={dots ? 0 : undefined} onKeyDown={(event) => {
      if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const stop = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined;
      if (stop) {
        event.preventDefault();
        scrollTo(stop.left);
      }
    }} onScroll={(event) => {
      const { scrollLeft, scrollTop } = event.currentTarget;
      if (scrollTop !== initialScrollPosition.current) setInitialScrollCorrection(0);
      if (userScrolling.current) revealMap();
      setPosition({ left: scrollLeft, top: scrollTop });
    }}>
      <div className={styles.treeCanvas} data-tree-height={contentHeight} style={{ width: contentWidth, height: contentHeight, transform: `translateY(${initialScrollCorrection}px)` }}>
        {dots && stops.map(({ column, left }) => <span key={column} className={styles.snapPoint} style={{ left }} aria-hidden="true" />)}
        {tree}
      </div>
    </div>
    {dots && <RoundArrows top={viewport.top + height / 2} previous={previous ? () => scrollTo(previous.left) : undefined} next={next ? () => scrollTo(next.left) : undefined} />}
    {map && <div className={styles.minimap} data-board-minimap tabIndex={0} role="img" aria-label="賽程圖小地圖" data-visible={mapVisible || mapHovered || mapFocused || undefined} data-emphasized={mapHovered || mapFocused || undefined} onPointerEnter={(event) => { if (event.pointerType === 'mouse') setMapHovered(true); }} onPointerLeave={() => setMapHovered(false)} onFocus={(event) => setMapFocused(event.currentTarget.matches(':focus-visible'))} onBlur={() => setMapFocused(false)} style={{ ...map, bottom: 35 + viewport.height % 1 }} onClick={(event) => {
      const bounds = event.currentTarget.querySelector('svg')!.getBoundingClientRect();
      const { left, top } = minimapTarget((event.clientX - bounds.left) / bounds.width, (event.clientY - bounds.top) / bounds.height, contentWidth, contentHeight, width, height);
      scrollTo(offsets[nearestPage(left, offsets)], top);
    }}>
      <svg width="100%" height="100%" fill="none" viewBox={`0 0 ${contentWidth} ${contentHeight}`} aria-hidden="true">{mapDrawing}</svg><i className={styles.mapViewport} style={{ left: coordinate(7.5 + position.left * (map.width - 17) / contentWidth), top: coordinate(7.5 + (position.top - initialScrollCorrection) * (map.height - 17) / contentHeight), width: coordinate(width * (map.width - 17) / contentWidth), height: coordinate(Math.min(contentHeight, height) * (map.height - 17) / contentHeight) }} />
    </div>}
  </div>;
}
