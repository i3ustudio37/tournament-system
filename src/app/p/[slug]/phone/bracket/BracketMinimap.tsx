'use client';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { minimapSize, minimapTarget } from './minimap';
import styles from './bracket.module.css';
export interface MapLine { from: { x: number; y: number }; to: { x: number; y: number } }
export interface MapBox { x: number; y: number; width: number; height: number; followed: boolean }
export function BracketMinimap({ scroller, width, height, boxes, lines, wide }: { scroller: RefObject<HTMLDivElement | null>; width: number; height: number; boxes: readonly MapBox[]; lines?: readonly MapLine[]; wide: boolean }) {
  const root = useRef<HTMLDivElement>(null), viewport = useRef<SVGGElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const mounted = size !== null;
  const scale = (wide ? 144 : 120) / Math.max(width, height);
  const drawing = useMemo(() => <>
    {lines?.map((line, index) => <path key={`line-${index}`} d={`M ${line.from.x} ${line.from.y} H ${(line.from.x + line.to.x) / 2} V ${line.to.y} H ${line.to.x}`} stroke="var(--minimap-line)" strokeWidth={1} vectorEffect="non-scaling-stroke" fill="none" />)}
    {boxes.map((box, index) => <g key={index}><rect x={box.x} y={box.y} width={box.width} height={box.height} rx={1.5 / scale} fill="var(--minimap-card)" />{box.followed && <circle cx={box.x + box.width / 2} cy={box.y + box.height / 2} r={3 / scale} fill="var(--minimap-follow)" />}</g>)}
  </>, [boxes, lines, scale]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let frame: number | null = null;
    const paint = () => {
      viewport.current?.setAttribute('style', `transform: translate(${element.scrollLeft}px, ${element.scrollTop}px)`);
      const rect = viewport.current?.firstElementChild;
      rect?.setAttribute('width', `${Math.min(width, element.clientWidth)}`);
      rect?.setAttribute('height', `${Math.min(height, element.clientHeight)}`);
    };
    const dock = document.querySelector<HTMLElement>('[data-phone-dock]');
    const measure = () => {
      setSize(minimapSize(width, height, element.clientWidth, element.clientHeight, wide));
      root.current?.style.setProperty('bottom', `${Math.max(0, window.innerHeight - (dock?.getBoundingClientRect().top ?? window.innerHeight)) + 12}px`);
      paint();
    };
    const update = () => {
      root.current?.setAttribute('data-visible', '');
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => root.current?.removeAttribute('data-visible'), 1000);
      if (frame === null) frame = requestAnimationFrame(() => { frame = null; paint(); });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element); if (dock) observer?.observe(dock);
    element.addEventListener('scroll', update, { passive: true }); window.addEventListener('resize', measure);
    return () => { window.removeEventListener('resize', measure); observer?.disconnect(); element.removeEventListener('scroll', update); if (timer) clearTimeout(timer); if (frame !== null) cancelAnimationFrame(frame); };
  }, [scroller, width, height, wide, mounted]);
  return size && <div ref={root} className={styles.minimap} data-bracket-minimap style={size} aria-hidden="true"
    onPointerDown={event => event.stopPropagation()} onClick={event => {
      event.stopPropagation(); const element = scroller.current; if (!element) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const target = minimapTarget((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height, width, height, element.clientWidth, element.clientHeight);
      element.setAttribute('data-minimap-navigating', '');
      element.scrollTo({ ...target, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }}><svg viewBox={`0 0 ${width} ${height}`} width="100%" height="100%">{drawing}<g ref={viewport}><rect data-minimap-viewport x={0} y={0} rx={3 / scale} fill="none" stroke="var(--minimap-viewport)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" /></g></svg></div>;
}
