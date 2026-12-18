'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { segmentClipKeyframes, segmentKeyframes, SEGMENT_DURATION, type SegmentGeometry } from '@/lib/motion/segment-spring';

const ITEMS = '[aria-pressed], [aria-selected]';
const SELECTED = '[aria-pressed="true"], [aria-selected="true"]';

/** Layout coordinates of `el` inside the track's padding box, whatever transform scales the track. */
function geometryOf(track: HTMLElement, el: HTMLElement): SegmentGeometry {
  const rect = el.getBoundingClientRect();
  if (!rect.width) return { left: el.offsetLeft, width: el.offsetWidth, top: el.offsetTop, height: el.offsetHeight };
  // offset* rounds fractional flex widths; rects keep subpixel paint alignment but include ancestor scale (collapsing tab bar).
  const origin = track.getBoundingClientRect(), style = getComputedStyle(track);
  const sx = origin.width && track.offsetWidth ? origin.width / track.offsetWidth : 1;
  const sy = origin.height && track.offsetHeight ? origin.height / track.offsetHeight : 1;
  return {
    left: (rect.left - origin.left) / sx - (parseFloat(style.borderLeftWidth) || 0) + track.scrollLeft, width: rect.width / sx,
    top: (rect.top - origin.top) / sy - (parseFloat(style.borderTopWidth) || 0) + track.scrollTop, height: rect.height / sy,
  };
}

const clipOf = (g: SegmentGeometry, size: { width: number; height: number }, radius: string) =>
  `inset(${g.top}px ${size.width - g.left - g.width}px ${size.height - g.top - g.height}px ${g.left}px round ${radius})`;

/**
 * The semantic selection updates immediately. Labels stay muted underneath; a selected-colour copy of every
 * label sits in a layer clipped (clip-path) to the moving pill, so text colour follows the pill pixel by pixel.
 * Callers show the original selected paint (`data-visual-selected`) only while `ready` is false.
 */
export function useSegmentIndicator<T>(value: T, selectedColor?: string, staticIndicator = false) {
  const trackRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);
  const previous = useRef(value);
  const animations = useRef<Animation[]>([]);
  const placed = useRef(false);
  const signature = useRef('');
  const pairs = useRef<[HTMLElement, HTMLElement][]>([]);
  const syncLabels = useRef<(force: boolean) => void>(null);
  // Static controls unmount the layers and discard their measurement.
  if (staticIndicator && ready) setReady(false);
  // Measured browser geometry must be committed before paint.
  useLayoutEffect(() => {
    const cancel = () => { for (const animation of animations.current) animation.cancel(); animations.current = []; };
    if (staticIndicator) {
      cancel();
      placed.current = false;
      return;
    }
    const track = trackRef.current, indicator = indicatorRef.current;
    const labels = track?.querySelector<HTMLElement>('[data-segment-labels]');
    if (!track || !indicator || !labels) return;
    let disposed = false;
    const items = () => Array.from(track.querySelectorAll<HTMLElement>(ITEMS)).filter(item => !labels.contains(item));
    const measure = (): SegmentGeometry | null => {
      const button = track.querySelector<HTMLElement>(SELECTED);
      return button ? geometryOf(track, button) : null;
    };
    const radius = () => getComputedStyle(indicator).borderTopLeftRadius || '0';
    const size = () => ({ width: track.clientWidth, height: track.clientHeight });
    const focusRing = () => {
      for (const [item, copy] of pairs.current) {
        let focused = false;
        try { focused = item.matches(':focus-visible'); } catch { /* selector unsupported */ }
        const style = focused ? getComputedStyle(item) : null;
        copy.style.outline = style ? style.outline : ''; copy.style.outlineOffset = style ? style.outlineOffset : '';
      }
    };
    syncLabels.current = (force: boolean) => {
      const list = items();
      const next = list.map(item => `${item.className}|${item.innerHTML}`).join('¦');
      if (!force && next === signature.current) return;
      signature.current = next;
      pairs.current = list.map(item => {
        // A plain div, not a cloned button/link: tests, scripts and tab order only ever see the real controls.
        const g = geometryOf(track, item), copy = document.createElement('div'), computed = getComputedStyle(item);
        copy.className = item.className; copy.style.cssText = item.style.cssText;
        copy.append(...Array.from(item.childNodes, node => node.cloneNode(true)));
        for (const node of copy.querySelectorAll('[id]')) node.removeAttribute('id');
        copy.setAttribute('data-segment-copy', ''); copy.setAttribute('data-visual-selected', 'true');
        // Buttons centre their content; keep that for the div.
        if (!/flex|grid/.test(computed.display)) Object.assign(copy.style, { display: 'flex', alignItems: 'center', justifyContent: 'center' });
        Object.assign(copy.style, { position: 'absolute', margin: '0', flex: 'none', boxSizing: 'border-box', pointerEvents: 'none', transition: 'none',
          background: 'transparent', boxShadow: 'none', left: `${g.left}px`, top: `${g.top}px`, width: `${g.width}px`, height: `${g.height}px` });
        if (selectedColor) copy.style.color = selectedColor;
        return [item, copy];
      });
      labels.replaceChildren(...pairs.current.map(([, copy]) => copy));
      focusRing();
    };
    const place = (geometry: SegmentGeometry) => {
      for (const key of ['left', 'width', 'top', 'height'] as const) indicator.style[key] = `${geometry[key]}px`;
      indicator.style.visibility = 'visible'; indicator.style.transform = 'none';
      labels.style.clipPath = clipOf(geometry, size(), radius()); labels.style.visibility = 'visible';
      setReady(true);
    };
    syncLabels.current(true);
    const target = measure();
    if (target) {
      const changed = previous.current !== value;
      const computed = getComputedStyle(indicator);
      const from = { left: parseFloat(computed.left) || 0, width: parseFloat(computed.width) || 0,
        top: parseFloat(computed.top) || 0, height: parseFloat(computed.height) || 0 };
      const matrix = computed.transform.match(/^matrix\(([^)]+)\)$/)?.[1].split(',').map(Number);
      cancel(); place(target);
      if (placed.current && changed && typeof indicator.animate === 'function') {
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          animations.current = [indicator, labels].map(layer => layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' }));
        } else {
          const scale = { x: matrix?.[0] ?? 1, y: matrix?.[3] ?? 1 };
          animations.current = [
            indicator.animate(segmentKeyframes(from, target, SEGMENT_DURATION, 0.55, 0.12, scale), { duration: SEGMENT_DURATION, easing: 'linear' }),
            labels.animate(segmentClipKeyframes(from, target, size(), radius(), SEGMENT_DURATION, 0.55, 0.12, scale), { duration: SEGMENT_DURATION, easing: 'linear' }),
          ];
        }
      }
      placed.current = true;
    }
    previous.current = value;
    const reposition = () => {
      if (disposed) return;
      const geometry = measure();
      if (geometry) { cancel(); syncLabels.current?.(true); place(geometry); }
    };
    // Ignore ResizeObserver's initial delivery; subsequent geometry changes snap.
    const sizes = new Map<Element, string>();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const size = `${entry.contentRect.width}:${entry.contentRect.height}`;
        if (sizes.has(entry.target) && sizes.get(entry.target) !== size) changed = true;
        sizes.set(entry.target, size);
      }
      if (changed) reposition();
    });
    observer?.observe(track);
    items().forEach(item => observer?.observe(item));
    if (document.fonts?.status === 'loading') document.fonts.ready.then(reposition);
    track.addEventListener('focusin', focusRing); track.addEventListener('focusout', focusRing);
    return () => {
      disposed = true; observer?.disconnect(); syncLabels.current = null;
      track.removeEventListener('focusin', focusRing); track.removeEventListener('focusout', focusRing);
      /* Preserve current animation until the next measurement. */
    };
  }, [value, selectedColor, staticIndicator]);
  // Text or class changes without a selection change refresh the label copies.
  useLayoutEffect(() => { syncLabels.current?.(false); });
  useLayoutEffect(() => () => { for (const animation of animations.current) animation.cancel(); }, []);
  return { trackRef, indicatorRef, ready };
}

export function SegmentIndicator({ indicatorRef, style, className }: {
  indicatorRef: React.RefObject<HTMLSpanElement | null>; style?: CSSProperties; className?: string;
}) {
  return <>
    <span ref={indicatorRef} aria-hidden="true" data-segment-indicator className={className} style={{
      position: 'absolute', pointerEvents: 'none', visibility: 'hidden', transformOrigin: 'center', zIndex: 1, ...style,
    }} />
    <span aria-hidden="true" inert data-segment-labels style={{ position: 'absolute', inset: 0, pointerEvents: 'none', visibility: 'hidden', zIndex: 2 }} />
  </>;
}
