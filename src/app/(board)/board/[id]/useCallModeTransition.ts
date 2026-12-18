'use client';

import { flushSync } from 'react-dom';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { callTransitionReducer, CALL_TRANSITION_MS, type CallTransitionState } from '@/lib/board/call-mode-transition';
import { callOverlay, captureCallCourts, freezeCallElement, morphCallCourts, type AnimateCallPart, type CourtSnapshot } from './callModeMorph';
import styles from './board.module.css';

/** Only the visual handoff is delayed. Selection, validation and submit locks stay in Board. */
export function useCallModeTransition(active: boolean) {
  const boardRef = useRef<HTMLElement>(null);
  const state = useRef<CallTransitionState>({ phase: active ? 'active' : 'idle', generation: 0 });
  const currentActive = useRef(active);
  const animations = useRef<Animation[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const overlays = useRef<HTMLElement[]>([]);
  const before = useRef<CourtSnapshot[] | null>(null);
  const quickPaint = useRef<{ backgroundColor: string; borderBottomColor: string } | null>(null);
  const focusCourt = useRef<string | null>(null);
  const focusBatch = useRef(false);

  function clear() {
    clearTimeout(timer.current);
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
    overlays.current.forEach((overlay) => overlay.remove());
    overlays.current = [];
    const root = boardRef.current;
    if (root) { delete root.dataset.callTransition; delete root.dataset.callMorphing; }
  }
  function finish() {
    clear();
    state.current = callTransitionReducer(state.current, { type: 'finish', generation: state.current.generation });
    restoreFocus();
  }
  const animate: AnimateCallPart = (element, frames, duration) => {
    const easing = getComputedStyle(boardRef.current!).getPropertyValue('--ease-out').trim() || 'cubic-bezier(0.16, 1, 0.3, 1)';
    animations.current.push(element.animate(frames, { duration, easing, fill: 'both' }));
  };
  function snapshotLayer(root: HTMLElement) {
    const overlay = callOverlay(root);
    overlays.current.push(overlay);
    return overlay;
  }
  function slide(panel: Element, width: number, entering: boolean) {
    // The moving right edge stays clipped at the edge of the schedule.
    const frames = [
      { transform: `translateX(${width}px)`, clipPath: 'inset(0 100% 0 0)' },
      { transform: 'translateX(0)', clipPath: 'inset(0 0% 0 0)' },
    ];
    animate(panel, entering ? frames : frames.reverse(), CALL_TRANSITION_MS);
  }
  function fade(element: Element, entering: boolean, opacity: number, duration: number) {
    animate(element, [{ opacity: entering ? 0 : opacity }, { opacity: entering ? opacity : 0 }], duration);
  }
  function restoreFocus() {
    const root = boardRef.current;
    if (!root || document.activeElement !== document.body) return;
    const target = focusCourt.current
      ? root.querySelector<HTMLElement>(`[data-courts] [data-court="${focusCourt.current}"]`)
      : focusBatch.current ? root.querySelector<HTMLElement>(currentActive.current ? `.${styles.callMiddle} button:not(:disabled)` : `.${styles.batchButton}`) : null;
    target?.focus({ preventScroll: true });
  }

  function transition(next: boolean, change: () => void) {
    clear();
    before.current = null;
    const root = boardRef.current;
    const animated = Boolean(root && typeof Element.prototype.animate === 'function' && typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const shouldAnimate = animated && next !== currentActive.current;
    state.current = callTransitionReducer(state.current, { type: 'request', active: next, animated: shouldAnimate });
    const focused = document.activeElement;
    if (next && focused instanceof Element && root?.contains(focused)) {
      focusCourt.current = focused.closest('[data-court]')?.getAttribute('data-court') ?? null;
      focusBatch.current = focused.classList.contains(styles.batchButton);
    }
    currentActive.current = next;
    if (!root || !shouldAnimate) { flushSync(change); restoreFocus(); return; }

    root.dataset.callTransition = next ? 'entering' : 'leaving';
    const end = CALL_TRANSITION_MS;
    const overlay = snapshotLayer(root);
    const outgoing = root.querySelectorAll<HTMLElement>(next
      ? `.${styles.quick}`
      : `.${styles.quick}, .${styles.callCourts}, .${styles.callMiddle}`);
    for (const element of outgoing) {
      const { left, top, width, height } = element.getBoundingClientRect();
      const isStrip = element.classList.contains(styles.callCourts);
      const isPanel = element.classList.contains(styles.callMiddle);
      const frozen = isStrip ? document.createElement('span') : freezeCallElement(element);
      const paint = getComputedStyle(element);
      Object.assign(frozen.style, {
        position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
        background: isStrip ? paint.backgroundColor : isPanel ? paint.background : 'transparent',
      });
      if (isStrip) frozen.style.borderRight = paint.borderRight;
      else if (!isPanel) {
        quickPaint.current = { backgroundColor: paint.backgroundColor, borderBottomColor: paint.borderBottomColor };
        frozen.style.borderBottomColor = 'transparent';
      }
      overlay.append(frozen);
      if (isPanel) slide(frozen, width, false);
      else fade(frozen, false, 1, end);
    }
    before.current = captureCallCourts(root, !next);
    flushSync(change);
  }

  useLayoutEffect(() => {
    const root = boardRef.current;
    const snapshots = before.current;
    if (!root || !snapshots) return;
    before.current = null;
    const entering = state.current.phase === 'entering';
    const end = CALL_TRANSITION_MS;
    const quick = root.querySelector<HTMLElement>(`.${styles.quick}`);
    if (quick && quickPaint.current) {
      const paint = getComputedStyle(quick);
      animate(quick, [quickPaint.current, { backgroundColor: paint.backgroundColor, borderBottomColor: paint.borderBottomColor }], end);
      quickPaint.current = null;
    }
    const after = captureCallCourts(root, entering);
    const overlay = snapshotLayer(root);
    root.dataset.callMorphing = 'true';
    morphCallCourts(overlay, entering ? snapshots : after, entering ? after : snapshots, entering, end, animate);

    root.querySelectorAll<HTMLElement>(`.${styles.subgroup}`).forEach((element) => {
      const frames = [{ height: `${0}${'px'}`, borderBottomWidth: '0' }, { height: 'var(--tap-min)', borderBottomWidth: 'var(--border-w)' }];
      animate(element, entering ? frames : frames.reverse(), end);
    });
    root.querySelectorAll<HTMLElement>(`.${styles.quick} > *`).forEach((element) => fade(element, true, 1, end));
    if (entering) {
      const panel = root.querySelector<HTMLElement>(`.${styles.callMiddle}`);
      if (panel) slide(panel, panel.getBoundingClientRect().width, true);
      const strip = root.querySelector<HTMLElement>(`.${styles.callCourts}`);
      if (strip) animate(strip, [
        { backgroundColor: 'transparent', borderRightColor: 'transparent' },
        { backgroundColor: getComputedStyle(strip).backgroundColor, borderRightColor: getComputedStyle(strip).borderRightColor },
      ], end);
      root.querySelectorAll<HTMLElement>(`.${styles.subgroup} > *, .${styles.scheduleRow} > .${styles.check}, .${styles.reason}`).forEach((element) => fade(element, true, Number(getComputedStyle(element).opacity), end));
    } else {
      // The restored live card is already painted by the morph.
      root.querySelectorAll<HTMLElement>(`.${styles.courtSweep}`).forEach((element) => { element.style.animation = 'none'; });
      root.querySelectorAll<HTMLElement>(`.${styles.subgroup} > *`).forEach((element) => fade(element, false, 1, end));
    }
    const generation = state.current.generation;
    timer.current = setTimeout(() => {
      if (generation === state.current.generation) finish();
    }, end);
    // The snapshots belong to this layout handoff, not subsequent data updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const stop = () => { if (boardRef.current?.dataset.callTransition) finish(); };
    const preference = () => { if (reduce?.matches) stop(); };
    reduce?.addEventListener?.('change', preference);
    window.addEventListener('resize', stop);
    return () => {
      reduce?.removeEventListener?.('change', preference);
      window.removeEventListener('resize', stop);
      clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { boardRef, transition };
}
