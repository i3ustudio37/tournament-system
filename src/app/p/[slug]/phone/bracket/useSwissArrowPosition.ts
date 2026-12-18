import { useLayoutEffect, type RefObject } from 'react';

/** 視窗座標：長欄截在視窗／底部分頁列內，短欄保留自己的中心。 */
export function swissArrowCenter(top: number, bottom: number, viewportHeight: number, dockTop = viewportHeight) {
  const visibleTop = Math.max(0, top);
  const visibleBottom = Math.min(bottom, viewportHeight, dockTop);
  return visibleBottom > visibleTop ? (visibleTop + visibleBottom) / 2 : null;
}

/** 只更新瑞士箭頭的定位，不在每個 scroll event 重新 render 長欄。 */
export function useSwissArrowPosition(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const pager = ref.current;
    if (!enabled || !pager) return;
    const dock = document.querySelector<HTMLElement>('[data-phone-dock]');
    let frame: number | null = null;
    const measure = () => {
      const rect = pager.getBoundingClientRect();
      const center = swissArrowCenter(rect.top, rect.bottom, window.innerHeight, dock?.getBoundingClientRect().top);
      pager.toggleAttribute('data-arrows-offscreen', center === null);
      if (center !== null) pager.style.setProperty('--swiss-arrow-center', `${center - rect.top}px`);
    };
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => { frame = null; measure(); });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    for (const item of [pager, pager.parentElement, dock]) if (item) observer?.observe(item);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
      pager.style.removeProperty('--swiss-arrow-center');
      pager.removeAttribute('data-arrows-offscreen');
    };
  }, [ref, enabled]);
}
