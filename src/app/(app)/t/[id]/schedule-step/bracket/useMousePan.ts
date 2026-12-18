/* Source: src/app/(board)/board/[id]/charts/useMousePan.ts @ d96ea36a */
'use client';

import { useEffect, useRef, type HTMLAttributes } from 'react';

/** Mouse only: leave native touch scrolling and card clicks below 5px alone. */
export function useMousePan(): HTMLAttributes<HTMLDivElement> {
  const gesture = useRef<{ id: number; x: number; y: number; left: number; top: number; dragging: boolean } | null>(null);
  const suppress = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onPointerDown(event) {
      if (event.pointerType === 'touch') delete event.currentTarget.dataset.mouseScroll;
      if (event.pointerType !== 'mouse' || event.button !== 0 || (event.target as Element).closest('input,select,textarea,button:not([data-chart-match])')) return;
      clearTimeout(timer.current); suppress.current = false;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop, dragging: false };
    },
    onPointerMove(event) {
      const g = gesture.current;
      if (!g || event.pointerId !== g.id) return;
      const dx = event.clientX - g.x, dy = event.clientY - g.y;
      if (!g.dragging && Math.hypot(dx, dy) < 5) return;
      if (!g.dragging) { g.dragging = true; event.currentTarget.dataset.mouseScroll = ''; event.currentTarget.setPointerCapture?.(event.pointerId); event.currentTarget.dataset.dragging = ''; }
      event.preventDefault();
      event.currentTarget.scrollLeft = g.left - dx; event.currentTarget.scrollTop = g.top - dy;
    },
    onPointerUp(event) {
      const g = gesture.current;
      if (!g || event.pointerId !== g.id) return;
      if (g.dragging) { suppress.current = true; event.currentTarget.releasePointerCapture?.(event.pointerId); timer.current = setTimeout(() => { suppress.current = false; }, 0); }
      delete event.currentTarget.dataset.dragging; gesture.current = null;
    },
    onPointerCancel(event) { delete event.currentTarget.dataset.dragging; gesture.current = null; },
    onPointerLeave() { if (!gesture.current?.dragging) gesture.current = null; },
    onClickCapture(event) { if (suppress.current) { event.preventDefault(); event.stopPropagation(); suppress.current = false; } },
  };
}
