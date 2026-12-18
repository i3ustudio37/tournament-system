'use client';

import { useRef } from 'react';
import { Icon } from '@/ds';
import { useLivePause } from './live-context';
import styles from './phone.module.css';

type Point = Pick<Touch, 'clientX' | 'clientY'>;

export function PausedVeil() {
  const { paused, resume } = useLivePause();
  const start = useRef<Point | null>(null);
  const dragged = useRef(false);
  if (!paused) return null;

  function begin(point: Point | undefined) {
    start.current = point ? { clientX: point.clientX, clientY: point.clientY } : null;
    dragged.current = false;
  }

  function end(point: Point | undefined, touch = false) {
    const from = start.current;
    start.current = null;
    if (!from || !point) return false;
    const dx = point.clientX - from.clientX;
    const dy = point.clientY - from.clientY;
    dragged.current = Math.hypot(dx, dy) >= 10;
    return touch && dy >= 48 && dy > Math.abs(dx);
  }

  return (
    <button
      type="button"
      className={styles.pausedVeil}
      onTouchStart={(event) => begin(event.touches[0])}
      onTouchEnd={(event) => {
        if (end(event.changedTouches[0], true)) {
          event.preventDefault();
          resume();
        }
      }}
      onTouchCancel={() => begin(undefined)}
      onPointerDown={(event) => { if (event.pointerType !== 'touch') begin(event); }}
      onPointerUp={(event) => { if (event.pointerType !== 'touch') end(event); }}
      onClick={(event) => {
        event.stopPropagation();
        if (!dragged.current || event.detail === 0) resume();
      }}
      onWheel={resume}
    >
      <span className={styles.pausedPill}><Icon name="arrow-down" size={18} />下滑更新</span>
    </button>
  );
}
