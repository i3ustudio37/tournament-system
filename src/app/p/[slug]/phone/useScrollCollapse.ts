import { useEffect, useState } from 'react';
import { collapseOffset, nextCollapse, resetCollapse, settleOffset } from './collapse';

/** Elements whose styles read `--chrome-offset`／`--chrome-progress`. The values go on these
 * elements only: set on the shell, an inherited custom property restyles the whole page every
 * scroll frame (Pixel 3a: ~15 long tasks of 50–80ms per long-list scroll). */
const CHROME_FOLLOWERS = '[data-phone-header], [data-phone-dock], [data-phone-division-row], [data-chrome-follow]';

/** CSS timelines cannot diff-clamp reversals at arbitrary offsets. Keep that
 * small accumulator outside React; scroll and its 150ms settle only paint transforms. */
export function useScrollCollapse(view: string, blocked: boolean): boolean {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.('(width < 40rem)');
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const header = document.querySelector<HTMLElement>('[data-phone-header]');
    const host = header?.closest<HTMLElement>('[data-phone-shell]') ?? header?.parentElement;
    let height = header?.getBoundingClientRect().height || 61;
    let previous = window.scrollY;
    let offset = 0;
    let legacy = resetCollapse(previous);
    let frame: number | null = null;
    let snapFrame: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let hidden = false;
    // Looked up once, not per frame: matching the selector across a long schedule costs ~3ms a frame on a Pixel 3a.
    const findFollowers = () => [...host?.querySelectorAll<HTMLElement>(CHROME_FOLLOWERS) ?? []];
    let followers = findFollowers();
    const paint = (value: number) => {
      offset = value;
      const progress = Math.min(1, value / height);
      if (followers.some((element) => !element.isConnected)) followers = findFollowers();
      for (const element of followers) {
        element.style.setProperty('--chrome-offset', `${value}px`);
        element.style.setProperty('--chrome-progress', `${progress}`);
      }
      const nextHidden = progress >= .999;
      if (hidden !== nextHidden) { hidden = nextHidden; setCollapsed(hidden); }
    };
    const cancel = () => {
      if (snapFrame !== null) window.cancelAnimationFrame(snapFrame);
      if (timer !== null) clearTimeout(timer);
      snapFrame = null; timer = null;
    };
    const settle = () => {
      followers = findFollowers();
      if (reduced?.matches || blocked || view === 'bracket') return;
      const from = offset;
      const to = settleOffset(from, window.scrollY, height);
      if (from === to) return;
      const start = performance.now();
      const tick = (now: number) => {
        const progress = Math.min(1, Math.max(0, (now - start) / 150));
        paint(from + (to - from) * (1 - (1 - progress) ** 3));
        if (progress < 1) snapFrame = window.requestAnimationFrame(tick);
        else snapFrame = null;
      };
      snapFrame = window.requestAnimationFrame(tick);
    };
    const update = () => {
      frame = null;
      const y = window.scrollY;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (!media?.matches || blocked || view === 'bracket') paint(0);
      else if (reduced?.matches) {
        legacy = nextCollapse(legacy, y, max);
        paint(legacy.collapsed ? height : 0);
      } else paint(collapseOffset(offset, previous, y, max, height));
      previous = y;
      timer = setTimeout(settle, 120);
    };
    const onScroll = () => { cancel(); if (frame === null) frame = window.requestAnimationFrame(update); };
    const reset = () => { cancel(); followers = findFollowers(); height = header?.getBoundingClientRect().height || 61; previous = window.scrollY; legacy = resetCollapse(previous); paint(0); };
    paint(0);
    let alive = true;
    queueMicrotask(() => { if (alive) setCollapsed(false); });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', reset);
    window.addEventListener('scrollend', settle);
    media?.addEventListener('change', reset);
    reduced?.addEventListener('change', reset);
    return () => {
      alive = false;
      cancel(); if (frame !== null) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll); window.removeEventListener('scrollend', settle);
      window.removeEventListener('resize', reset); media?.removeEventListener('change', reset); reduced?.removeEventListener('change', reset);
      for (const element of findFollowers()) {
        element.style.removeProperty('--chrome-offset'); element.style.removeProperty('--chrome-progress');
      }
    };
  }, [view, blocked]);
  return collapsed && !blocked && view !== 'bracket';
}
