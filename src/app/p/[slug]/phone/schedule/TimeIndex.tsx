'use client';

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { buildTimeIndex, timeIndexEntryAt, timeIndexBucketForEntry, TIME_INDEX_SPACING } from '@participant/model/time-index';
import styles from './schedule.module.css';

export interface TimeIndexEntry {
  title: string;
  sectionIndex: number;
  playing: boolean;
}

export function timeIndexLabel(title: string): string {
  const clock = title.match(/\d{2}:\d{2}/)?.[0];
  return clock ? `約 ${clock}` : title;
}

/** 右側時間刻度：pointer capture 保留拖動，移到新刻度時立即跳轉；鍵盤亦可調整。 */
export function TimeIndex({ entries, current, onJump, onScrubbingChange }: {
  entries: readonly TimeIndexEntry[];
  current: number;
  onJump: (sectionIndex: number) => void;
  onScrubbingChange?: (active: boolean) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);
  const scrubbingChange = useRef(onScrubbingChange);
  useLayoutEffect(() => { scrubbingChange.current = onScrubbingChange; }, [onScrubbingChange]);
  useLayoutEffect(() => () => {
    if (scrubbing.current) {
      scrubbing.current = false;
      scrubbingChange.current?.(false);
    }
  }, []);
  const [height, setHeight] = useState(0);
  const maxTicks = Math.floor(Math.min(height * 0.7, 480) / TIME_INDEX_SPACING) + 1;
  const { buckets } = buildTimeIndex(entries.map(entry => {
    const clock = entry.title.match(/(\d{2}):(\d{2})/);
    return clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
  }), maxTicks);
  const trackHeight = Math.max(0, buckets.length - 1) * TIME_INDEX_SPACING;
  const start = Math.max(0, (height - trackHeight) / 2);
  const touchTop = Math.max(0, start - 22);
  const touchBottom = Math.min(height, start + trackHeight + 22);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setHeight(element.getBoundingClientRect().height);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [entries.length]);
  useEffect(() => {
    const element = rail.current;
    if (!element) return;
    // Native non-passive listeners also stop Safari from starting a page scroll.
    // Touch moves stay targeted at the element where the touch started.
    const preventScroll = (event: TouchEvent) => event.preventDefault();
    element.addEventListener('touchstart', preventScroll, { passive: false });
    element.addEventListener('touchmove', preventScroll, { passive: false });
    return () => {
      element.removeEventListener('touchstart', preventScroll);
      element.removeEventListener('touchmove', preventScroll);
    };
  }, [entries.length]);
  const selected = useRef<number | null>(null);
  const bounds = useRef<{ top: number; height: number } | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [preview, setPreview] = useState<{ index: number; y: number } | null>(null);
  useEffect(() => { const reset = () => setCursor(null); reset(); }, [current]);
  if (entries.length < 4) return null;
  const active = Math.max(0, Math.min(entries.length - 1, preview?.index ?? cursor ?? current));

  const activeBucket = timeIndexBucketForEntry(active, buckets);

  function move(event: PointerEvent<HTMLDivElement>) {
    const rect = bounds.current;
    if (!rect || rect.height <= 0) return;
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    const index = timeIndexEntryAt(y - start, buckets);
    if (selected.current !== index) {
      selected.current = index;
      setCursor(index);
      onJump(entries[index].sectionIndex);
    }
    setPreview({ index, y: Math.max(18, Math.min(rect.height - 18, y)) });
  }
  function clear() {
    if (scrubbing.current) {
      scrubbing.current = false;
      scrubbingChange.current?.(false);
    }
    selected.current = null;
    bounds.current = null;
    setPreview(null);
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1
      : ['ArrowDown', 'ArrowRight'].includes(event.key) ? active + 1
        : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? active - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(entries.length - 1, next));
    setCursor(index);
    onJump(entries[index].sectionIndex);
  }

  return <div ref={container} className={styles.timeIndex} data-schedule-time-index>
    <div ref={rail} className={styles.timeIndexTouch} style={{ top: touchTop, height: Math.max(0, touchBottom - touchTop) }} role="slider" tabIndex={0}
    aria-label="時間刻度" aria-orientation="vertical" aria-valuemin={1} aria-valuemax={entries.length}
    aria-valuenow={active + 1} aria-valuetext={timeIndexLabel(entries[active].title)} aria-busy={preview !== null}
    onKeyDown={onKeyDown}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      scrubbing.current = true;
      scrubbingChange.current?.(true);
      bounds.current = container.current!.getBoundingClientRect();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      move(event);
    }}
    onPointerMove={(event) => { if (bounds.current) { event.preventDefault(); move(event); } }}
    onPointerUp={(event) => {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      clear();
    }}
    onPointerCancel={clear} onLostPointerCapture={clear} />
    <div className={styles.timeTicks} aria-hidden="true">
      {buckets.map((bucket, index) => <span key={entries[bucket.entryIndices[0]].sectionIndex} data-time-tick={entries[bucket.entryIndices[0]].sectionIndex}
        style={{ transform: `translateY(${start + index * TIME_INDEX_SPACING}px)` }} data-current={activeBucket === index || undefined}
        data-playing={bucket.entryIndices.some(entryIndex => entries[entryIndex].playing) || undefined} />)}
    </div>
    {preview && <div className={styles.timeBubble} data-time-bubble style={{ top: preview.y }} aria-hidden="true">{timeIndexLabel(entries[preview.index].title)}</div>}
  </div>;
}
