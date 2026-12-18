import { useEffect, useState, type RefObject } from 'react';
import { Icon } from '@/ds';
import styles from './ScheduleEdit.module.css';

const EDGE = 48;
const MAX_SPEED = 720;

type Axis = { pointer: number; start: number; size: number; scroll: number; scrollSize: number };

export function scheduleEdgeVelocity({ pointer, start, size, scroll, scrollSize }: Axis) {
  if (pointer < start || pointer > start + size) return 0;
  const zone = Math.min(EDGE, size / 2);
  if (zone === 0) return 0;
  const offset = pointer - start;
  if (offset < zone && scroll > 0) return -(1 - offset / zone) * MAX_SPEED;
  const remaining = size - offset;
  if (remaining < zone && scroll < scrollSize - size) return (1 - remaining / zone) * MAX_SPEED;
  return 0;
}

const arrows = { top: 'arrow-up', bottom: 'arrow-down', left: 'arrow-left', right: 'arrow-right' } as const;

export function ScheduleEdgeScroll({ scrollRef, active }: { scrollRef: RefObject<HTMLDivElement | null>; active: boolean }) {
  const [edges, setEdges] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!active || !scroll) return;
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    let previousTime: number | null = null;
    let remainderX = 0;
    let remainderY = 0;
    let directionX = 0;
    let directionY = 0;

    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = null;
      previousTime = null;
      remainderX = remainderY = 0;
      if (directionX || directionY) setEdges(null);
      directionX = directionY = 0;
    }

    function tick(time: number) {
      frame = 0;
      if (!scroll || !pointer) return;
      const rect = scroll.getBoundingClientRect();
      const left = rect.left + scroll.clientLeft;
      const top = rect.top + scroll.clientTop;
      const { clientWidth: width, clientHeight: height } = scroll;
      if (pointer.x < left || pointer.x > left + width || pointer.y < top || pointer.y > top + height) {
        stop();
        return;
      }

      const x = scheduleEdgeVelocity({ pointer: pointer.x, start: left, size: width, scroll: scroll.scrollLeft, scrollSize: scroll.scrollWidth });
      const y = scheduleEdgeVelocity({ pointer: pointer.y, start: top, size: height, scroll: scroll.scrollTop, scrollSize: scroll.scrollHeight });
      const nextX = Math.sign(x);
      const nextY = Math.sign(y);
      if (nextX !== directionX || nextY !== directionY) {
        if (nextX !== directionX) remainderX = 0;
        if (nextY !== directionY) remainderY = 0;
        directionX = nextX;
        directionY = nextY;
        setEdges({ x: nextX, y: nextY });
      }
      if (!x && !y) {
        previousTime = null;
        return;
      }

      const elapsed = Math.min(time - (previousTime ?? time), 32) / 1000;
      previousTime = time;
      const deltaX = x * elapsed + remainderX;
      const deltaY = y * elapsed + remainderY;
      const stepX = Math.trunc(deltaX);
      const stepY = Math.trunc(deltaY);
      remainderX = deltaX - stepX;
      remainderY = deltaY - stepY;
      if (stepX || stepY) scroll.scrollBy(stepX, stepY);
      frame = requestAnimationFrame(tick);
    }

    function track(event: DragEvent) {
      pointer = { x: event.clientX, y: event.clientY };
      if (!frame) frame = requestAnimationFrame(tick);
    }

    function leave(event: DragEvent) {
      if (!event.relatedTarget && (event.target === document.documentElement || event.target === document.body)) stop();
    }

    // Cells stop bubbling on valid drops. Observe the pointer without changing their handlers.
    document.addEventListener('dragover', track, true);
    document.addEventListener('dragleave', leave, true);
    document.addEventListener('dragend', stop, true);
    document.addEventListener('drop', stop, true);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      document.removeEventListener('dragover', track, true);
      document.removeEventListener('dragleave', leave, true);
      document.removeEventListener('dragend', stop, true);
      document.removeEventListener('drop', stop, true);
      window.removeEventListener('blur', stop);
    };
  }, [active, scrollRef]);

  if (!active || !edges) return null;
  const { x, y } = edges;
  const directions = [x < 0 ? 'left' : x > 0 ? 'right' : null, y < 0 ? 'top' : y > 0 ? 'bottom' : null] as const;
  return directions.map(direction => direction && <div key={direction} aria-hidden="true" className={styles.scrollEdge} data-edge={direction}>
    <Icon name={arrows[direction]} size={18} />
  </div>);
}
