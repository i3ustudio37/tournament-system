'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { viewerKeyboardOpen } from '@/lib/public/viewer-keyboard';

/** Installs one observer set for the viewer nav; cleanup restores the prior page styles. */
export function installViewerNavigation(nav: HTMLElement) {
  const board = nav.closest<HTMLElement>('main');
  if (!nav || !board) return;
  const content = board.closest<HTMLElement>('[data-viewer-content]');
  const viewport = window.visualViewport;
  const page = document.documentElement;
  const previousPadding = page.style.scrollPaddingBottom;
  let height = nav.getBoundingClientRect().height;
  let baseline = { width: window.innerWidth, height: Math.max(window.innerHeight, viewport?.height ?? 0) };
  let disposed = false;
  const editing = () => document.activeElement instanceof HTMLElement && document.activeElement.matches('input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]');
  const update = () => {
    if (disposed) return;
    const focused = editing();
    // Width changes invalidate the old orientation's height. Toolbar motion alone is insufficient.
    if (Math.abs(window.innerWidth - baseline.width) > 32 || !focused) {
      baseline = { width: window.innerWidth, height: Math.max(window.innerHeight, viewport?.height ?? 0) };
    }
    const hidden = viewerKeyboardOpen(focused, baseline, viewport);
    if (hidden && nav.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    nav.hidden = hidden;
    nav.inert = hidden;
    board.dataset.viewerKeyboard = hidden ? 'open' : 'closed';
    const bounds = content?.getBoundingClientRect();
    if (bounds && bounds.width > 0) {
      // clientWidth excludes a desktop scrollbar; 100vw alone would drift from the actual pane.
      board.style.setProperty('--viewer-nav-left', `${bounds.left}px`);
      board.style.setProperty('--viewer-nav-right', `${page.clientWidth - bounds.right}px`);
    }
    const measured = nav.getBoundingClientRect().height;
    if (measured > 0) height = measured;
    board.style.setProperty('--viewer-tab-height', `${height}px`);
    page.style.scrollPaddingBottom = hidden ? previousPadding : `${height + 16}px`;
  };
  const onFocus = () => queueMicrotask(update);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  observer?.observe(nav);
  if (content) observer?.observe(content);
  window.addEventListener('resize', update);
  document.addEventListener('focusin', onFocus);
  document.addEventListener('focusout', onFocus);
  viewport?.addEventListener('resize', update);
  viewport?.addEventListener('scroll', update);
  update();
  return () => {
    disposed = true;
    observer?.disconnect();
    window.removeEventListener('resize', update);
    document.removeEventListener('focusin', onFocus);
    document.removeEventListener('focusout', onFocus);
    viewport?.removeEventListener('resize', update);
    viewport?.removeEventListener('scroll', update);
    nav.hidden = false; nav.inert = false;
    delete board.dataset.viewerKeyboard;
    board.style.removeProperty('--viewer-tab-height');
    board.style.removeProperty('--viewer-nav-left');
    board.style.removeProperty('--viewer-nav-right');
    page.style.scrollPaddingBottom = previousPadding;
  };
}

/** Browser enhancement only; URL tabs and the server data tree stay mounted. */
export function ViewerNavigation({ children, className, enabled }: { children: ReactNode; className: string; enabled: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (enabled && ref.current) return installViewerNavigation(ref.current);
  }, [enabled]);
  return <nav ref={ref} className={className} aria-label="公開賽況分頁" data-tab-bar>{children}</nav>;
}
