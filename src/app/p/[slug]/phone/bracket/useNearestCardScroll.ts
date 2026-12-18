import { useLayoutEffect, type RefObject } from 'react';

const PAUSE = 150;

/** 手機淘汰樹橫向停下後補齊空白視窗；只捲動，不更動籤表座標。 */
export function useNearestCardScroll(ref: RefObject<HTMLElement | null>, enabled: boolean, reset: string) {
  useLayoutEffect(() => {
    const tree = ref.current;
    if (!enabled || !tree) return;
    let left = tree.scrollLeft, top = tree.scrollTop;
    let pending = false, touching = false, pointing = false, verticalGesture = false;
    let startX = 0, startY = 0, verticalAt = -Infinity;
    let gestureAxis: 'x' | 'y' | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let automatic: { card: HTMLElement; phase: 'tree' | 'window' } | null = null;

    const clearTimer = () => { clearTimeout(timer); timer = undefined; };
    const windowBounds = () => {
      const board = tree.closest('[data-phone-bracket]');
      const header = document.querySelector<HTMLElement>('[data-phone-header]');
      const division = board?.querySelector<HTMLElement>('[data-phone-division-row]');
      const control = board?.querySelector<HTMLElement>('[data-bracket-controls] > div > div');
      const dock = document.querySelector<HTMLElement>('[data-phone-dock]');
      return {
        top: Math.max(0, header?.getBoundingClientRect().bottom ?? 0, division?.getBoundingClientRect().bottom ?? 0,
          control?.getBoundingClientRect().bottom ?? 0),
        bottom: Math.min(window.innerHeight, dock?.getBoundingClientRect().top ?? window.innerHeight),
      };
    };
    const behavior = (): ScrollBehavior => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    const finish = () => {
      clearTimer();
      if (!automatic) return;
      const { card, phase } = automatic;
      if (phase === 'window' || !card.isConnected) { automatic = null; return; }
      const rect = card.getBoundingClientRect(), bounds = windowBounds();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) { automatic = null; return; }
      automatic.phase = 'window';
      window.scrollTo({ top: Math.max(0, window.scrollY + (rect.top + rect.bottom - bounds.top - bounds.bottom) / 2), behavior: behavior() });
      timer = setTimeout(finish, PAUSE);
    };
    const settle = () => {
      clearTimer();
      if (automatic) { finish(); return; }
      if (tree.hasAttribute('data-minimap-navigating')) { pending = false; return; }
      if (!pending || touching || pointing) return;
      pending = false;
      if (verticalGesture || Date.now() - verticalAt < PAUSE) return;
      const rect = tree.getBoundingClientRect(), bounds = windowBounds();
      const leftEdge = Math.max(0, rect.left), rightEdge = Math.min(window.innerWidth, rect.right);
      const heading = tree.querySelector<HTMLElement>('[data-tree-heading-row]');
      const visibleTop = Math.max(rect.top, bounds.top, heading?.getBoundingClientRect().bottom ?? 0), visibleBottom = Math.min(rect.bottom, bounds.bottom);
      const candidates = [...tree.querySelectorAll<HTMLElement>('[data-bracket-match]')]
        .map((card) => ({ card, rect: card.getBoundingClientRect() }))
        .filter(({ rect: item }) => item.right > leftEdge && item.left < rightEdge);
      if (visibleBottom > visibleTop && candidates.some(({ rect: item }) => item.bottom > visibleTop && item.top < visibleBottom)) return;
      const center = visibleBottom > visibleTop ? (visibleTop + visibleBottom) / 2 : (rect.top + rect.bottom) / 2;
      const nearest = candidates.reduce<typeof candidates[number] | null>((best, item) =>
        !best || Math.abs((item.rect.top + item.rect.bottom) / 2 - center) < Math.abs((best.rect.top + best.rect.bottom) / 2 - center) ? item : best, null);
      if (!nearest) return;
      const destination = Math.max(0, Math.min(tree.scrollHeight - tree.clientHeight,
        tree.scrollTop + (nearest.rect.top + nearest.rect.bottom) / 2 - center));
      automatic = { card: nearest.card, phase: 'tree' };
      if (destination === tree.scrollTop) { finish(); return; }
      if (typeof tree.scrollTo === 'function') tree.scrollTo({ top: destination, behavior: behavior() });
      else tree.scrollTop = destination;
      timer = setTimeout(finish, PAUSE);
    };
    const schedule = () => { clearTimer(); timer = setTimeout(settle, PAUSE); };
    const cancel = () => { clearTimer(); pending = false; automatic = null; };
    const vertical = () => { verticalAt = Date.now(); pending = false; clearTimer(); };
    const onScroll = () => {
      const movedX = tree.scrollLeft !== left, movedY = tree.scrollTop !== top;
      left = tree.scrollLeft; top = tree.scrollTop;
      if (automatic) { clearTimer(); timer = setTimeout(finish, PAUSE); return; }
      if (movedY) vertical();
      if (movedX && !movedY && !verticalGesture) { pending = true; schedule(); }
    };
    const onWindowScroll = () => {
      if (automatic) { clearTimer(); timer = setTimeout(finish, PAUSE); }
      else vertical();
    };
    const onWindowEnd = () => { if (automatic?.phase === 'window') finish(); };
    const start = (x: number, y: number) => { tree.removeAttribute('data-minimap-navigating'); cancel(); startX = x; startY = y; verticalGesture = false; gestureAxis = null; };
    const move = (x: number, y: number) => {
      const dx = Math.abs(x - startX), dy = Math.abs(y - startY);
      if (gestureAxis || Math.max(dx, dy) < 6) return;
      gestureAxis = dx > dy ? 'x' : 'y';
      if (gestureAxis === 'y') { verticalGesture = true; vertical(); }
    };
    const end = () => { if (pending && !verticalGesture) schedule(); };
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) return;
      touching = true; start(touch.clientX, touch.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (touch) move(touch.clientX, touch.clientY);
    };
    const onTouchEnd = (event: TouchEvent) => { touching = event.touches.length > 0; if (!touching) end(); };
    const onPointerDown = (event: PointerEvent) => { if (event.pointerType !== 'touch') { pointing = true; start(event.clientX, event.clientY); } };
    const onPointerMove = (event: PointerEvent) => { if (pointing) move(event.clientX, event.clientY); };
    const onPointerEnd = () => { pointing = false; end(); };
    const onWheel = (event: WheelEvent) => {
      tree.removeAttribute('data-minimap-navigating');
      cancel();
      verticalGesture = Math.abs(event.deltaY) > Math.abs(event.deltaX);
      if (verticalGesture) vertical();
    };
    const onKey = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) { cancel(); verticalGesture = true; vertical(); }
      else if (['ArrowLeft', 'ArrowRight'].includes(event.key)) verticalGesture = false;
    };
    tree.addEventListener('scroll', onScroll, { passive: true });
    tree.addEventListener('scrollend', settle);
    tree.addEventListener('touchstart', onTouchStart, { passive: true });
    tree.addEventListener('touchmove', onTouchMove, { passive: true });
    tree.addEventListener('touchend', onTouchEnd, { passive: true });
    tree.addEventListener('touchcancel', onTouchEnd, { passive: true });
    tree.addEventListener('pointerdown', onPointerDown, { passive: true });
    tree.addEventListener('pointermove', onPointerMove, { passive: true });
    tree.addEventListener('wheel', onWheel, { passive: true });
    tree.addEventListener('keydown', onKey);
    window.addEventListener('pointerup', onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onPointerEnd, { passive: true });
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    window.addEventListener('scrollend', onWindowEnd);
    return () => {
      cancel();
      tree.removeEventListener('scroll', onScroll);
      tree.removeEventListener('scrollend', settle);
      tree.removeEventListener('touchstart', onTouchStart);
      tree.removeEventListener('touchmove', onTouchMove);
      tree.removeEventListener('touchend', onTouchEnd);
      tree.removeEventListener('touchcancel', onTouchEnd);
      tree.removeEventListener('pointerdown', onPointerDown);
      tree.removeEventListener('pointermove', onPointerMove);
      tree.removeEventListener('wheel', onWheel);
      tree.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('scroll', onWindowScroll);
      window.removeEventListener('scrollend', onWindowEnd);
    };
  }, [ref, enabled, reset]);
}
