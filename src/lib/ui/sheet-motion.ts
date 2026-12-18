'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export const dismissSheet = (distance: number, velocity: number, height: number) =>
  distance > height / 3 || (distance > 12 && velocity > .8);

/** Shared by public sheets and the home scanner. Native scrolling wins until its
 * scrollable ancestor is at the top. Only compositor properties change in a drag. */
export function useSheetMotion(panel: RefObject<HTMLElement | null>, onClose: (() => void) | undefined, enabled = true, reducedCloseMs = 1) {
  const latest = useRef(onClose);
  useEffect(() => { latest.current = onClose; }, [onClose]);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finish = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; latest.current?.(); }
  }, []);
  const close = useCallback(() => {
    if (!latest.current || timer.current) return;
    if (!enabled) { latest.current(); return; }
    setLeaving(true);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    timer.current = setTimeout(finish, reduced ? reducedCloseMs : 220);
  }, [enabled, finish, reducedCloseMs]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    const element = panel.current;
    if (!element || !enabled) return;
    let start: { x: number; y: number; lastY: number; time: number; velocity: number; distance: number; target: Element; active: boolean } | null = null;
    const atTop = (target: Element) => {
      for (let node: Element | null = target; node && element.contains(node); node = node.parentElement) {
        if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return false;
      }
      return true;
    };
    const paint = (distance: number, dragging: boolean) => {
      element.style.setProperty('--sheet-drag', `${distance}px`);
      const host = element.closest('[data-sheet-host]') ?? element;
      (host as HTMLElement).style.setProperty('--sheet-scrim', `${Math.max(0, 1 - distance / Math.max(1, element.getBoundingClientRect().height))}`);
      element.toggleAttribute('data-dragging', dragging);
    };
    const begin = (x: number, y: number, target: EventTarget | null) => {
      if (!latest.current || !(target instanceof Element) || leaving || window.matchMedia?.('(width >= 40rem)').matches) return;
      start = { x, y, lastY: y, time: performance.now(), velocity: 0, distance: 0, target, active: false };
    };
    const move = (x: number, y: number, event: Event) => {
      if (!start) return;
      if (!atTop(start.target)) { start.y = y; start.lastY = y; start.time = performance.now(); return; }
      const distance = Math.max(0, y - start.y);
      if (!start.active && (distance <= 8 || distance <= Math.abs(x - start.x) * 1.2)) return;
      start.active = true;
      const now = performance.now();
      start.velocity = (y - start.lastY) / Math.max(1, now - start.time);
      start.time = now; start.lastY = y; start.distance = distance;
      if (event.cancelable) event.preventDefault();
      paint(distance, true);
    };
    const end = (cancelled = false) => {
      if (!start) return;
      const gesture = start; start = null;
      if (gesture.active) {
        element.removeAttribute('data-dragging');
        if (!cancelled && dismissSheet(gesture.distance, performance.now() - gesture.time < 100 ? gesture.velocity : 0, element.getBoundingClientRect().height)) close();
        else paint(0, false);
      }
    };
    const touchStart = (e: TouchEvent) => { const t = e.touches[0]; if (t) begin(t.clientX, t.clientY, e.target); };
    const touchMove = (e: TouchEvent) => { const t = e.touches[0]; if (t) move(t.clientX, t.clientY, e); };
    const touchEnd = () => end();
    const cancel = () => end(true);
    const pointerStart = (e: PointerEvent) => { if (e.pointerType !== 'touch' && e.button === 0) begin(e.clientX, e.clientY, e.target); };
    const pointerMove = (e: PointerEvent) => { if (e.pointerType !== 'touch') move(e.clientX, e.clientY, e); };
    const pointerEnd = (e: PointerEvent) => { if (e.pointerType !== 'touch') end(); };
    element.addEventListener('touchstart', touchStart, { passive: true });
    element.addEventListener('touchmove', touchMove, { passive: false });
    element.addEventListener('touchend', touchEnd);
    element.addEventListener('touchcancel', cancel);
    element.addEventListener('pointerdown', pointerStart);
    window.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', pointerEnd);
    return () => {
      element.removeEventListener('touchstart', touchStart); element.removeEventListener('touchmove', touchMove);
      element.removeEventListener('touchend', touchEnd); element.removeEventListener('touchcancel', cancel);
      element.removeEventListener('pointerdown', pointerStart); window.removeEventListener('pointermove', pointerMove); window.removeEventListener('pointerup', pointerEnd);
    };
  }, [panel, enabled, leaving, close]);
  return { close, leaving, finish };
}
