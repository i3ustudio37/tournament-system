'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';

const COLOR = 'background-color var(--dur-fast) var(--ease-standard)';
const REDUCED_COLOR = 'background-color var(--dur-fade-fast) var(--ease-standard)';
/** `slide` animates to the selected tab, `instant` jumps there, `keep` re-aligns without touching a running slide. */
type Mode = 'slide' | 'instant' | 'keep';

/** Measure the existing buttons without changing their layout or hit targets. */
export function SlidingIndicator({ value, className, underline = false }: { value: string; className: string; underline?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const mounted = useRef(false);
  const measure = useCallback((mode: Mode) => {
    const indicator = ref.current!;
    const nav = indicator.parentElement!;
    const button = nav.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"]');
    if (!button) return;
    // `keep` only preserves a slide that is still running; once it has ended, re-align instantly.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const sliding = !reduced && mode === 'keep' && (indicator.getAnimations?.() ?? []).some((animation) => (animation as CSSTransition).transitionProperty === 'transform' && animation.playState === 'running');
    if (reduced) indicator.style.transition = REDUCED_COLOR;
    else if (!sliding) indicator.style.transition = mode === 'slide' ? `transform var(--dur-base) var(--ease-standard), ${COLOR}` : COLOR;
    indicator.style.width = `${button.offsetWidth - (underline ? 16 : 0)}px`;
    indicator.style.height = underline ? '' : `${button.offsetHeight}px`;
    indicator.style.transform = `translateX(${button.offsetLeft + (underline ? 8 : 0)}px)`;
    nav.dataset.ready = 'true';
  }, [underline]);
  useLayoutEffect(() => {
    measure(mounted.current ? 'slide' : 'instant');
    mounted.current = true;
  }, [value, measure]);
  useLayoutEffect(() => {
    const nav = ref.current!.parentElement!;
    if (typeof ResizeObserver === 'undefined') return;
    // Watch the nav and every tab: a tab can grow or shrink (e.g. the 待處理 dot) while the full-width nav keeps its size.
    const sizes = new Map<Element, string>();
    const size = (el: Element) => `${(el as HTMLElement).offsetWidth}x${(el as HTMLElement).offsetHeight}`;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const { target } of entries) {
        const next = size(target);
        if (sizes.get(target) !== next) { sizes.set(target, next); changed = true; }
      }
      if (changed) measure('keep');
    });
    const observeAll = () => {
      for (const el of sizes.keys()) if (el !== nav && el.parentElement !== nav) { observer.unobserve(el); sizes.delete(el); }
      for (const el of [nav, ...nav.children]) {
        if (el === ref.current || sizes.has(el)) continue;
        sizes.set(el, size(el));
        observer.observe(el);
      }
    };
    observeAll();
    // Tabs can be added or removed (e.g. 抽下一輪 for Swiss stages).
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { observeAll(); measure('keep'); });
    mutations?.observe(nav, { childList: true });
    return () => { observer.disconnect(); mutations?.disconnect(); };
  }, [measure]);
  return <span ref={ref} className={className} aria-hidden="true" />;
}
