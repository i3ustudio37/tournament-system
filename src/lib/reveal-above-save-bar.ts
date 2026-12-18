import { useCallback, useLayoutEffect, useRef } from 'react';

type Edges = Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>;

export function revealAboveSaveBar(
  target: Edges,
  bar: Edges | null,
  view: Pick<Edges, 'top' | 'bottom'>,
  remaining: number,
): number {
  if (!bar || target.bottom <= view.top || target.right <= bar.left || target.left >= bar.right) return 0;
  const need = target.bottom - Math.min(view.bottom, bar.top);
  return need <= 1 ? 0 : Math.min(need, Math.max(0, remaining), Math.max(0, target.top - view.top));
}

type RevealTarget = { workspace: HTMLElement; targets: HTMLElement[] };

export function saveBarTarget(row: HTMLElement | null | undefined): RevealTarget | null {
  const workspace = row?.closest<HTMLElement>('[data-f6-workspace]');
  return row && workspace ? { workspace, targets: [row] } : null;
}

const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', ' ']);

export function scheduleSaveBarReveal(resolve: () => RevealTarget | null): () => void {
  let frame: number;
  const options = { capture: true, passive: true };

  function cancel() {
    window.cancelAnimationFrame(frame);
    window.removeEventListener('wheel', cancel, options);
    window.removeEventListener('touchmove', cancel, options);
    window.removeEventListener('keydown', onKey);
  }

  function onKey(event: KeyboardEvent) {
    if (!scrollKeys.has(event.key) || event.defaultPrevented) return;
    const target = event.target;
    const pageKey = event.key === 'PageUp' || event.key === 'PageDown';
    if (target instanceof HTMLElement && (
      target.isContentEditable || target.matches('textarea, select')
      || (!pageKey && target.matches('input'))
      || (event.key === ' ' && target.closest('button, [role="button"]'))
    )) return;
    cancel();
  }

  function sample() {
    const resolved = resolve();
    const bar = resolved?.workspace.querySelector<HTMLElement>('[data-f6-save-bar]');
    if (!resolved || !bar?.isConnected || bar.closest('[inert]')) return null;
    const targets = resolved.targets.filter((target) =>
      target.isConnected && resolved.workspace.contains(target) && !target.closest('[inert]'));
    return targets.length === 0 ? null : { targets, bar, focus: document.activeElement, y: window.scrollY };
  }

  window.addEventListener('wheel', cancel, options);
  window.addEventListener('touchmove', cancel, options);
  window.addEventListener('keydown', onKey);
  frame = window.requestAnimationFrame(() => {
    const first = sample();
    if (!first) return cancel();

    frame = window.requestAnimationFrame(() => {
      cancel();
      const second = sample();
      if (!second || first.bar !== second.bar || first.focus !== second.focus || first.y !== second.y
        || first.targets.length !== second.targets.length
        || first.targets.some((target, index) => target !== second.targets[index])) return;

      const top = window.visualViewport?.offsetTop ?? 0;
      const view = { top, bottom: top + (window.visualViewport?.height ?? window.innerHeight) };
      const scroller = document.scrollingElement ?? document.documentElement;
      const remaining = scroller.scrollHeight - (scroller.clientHeight || window.innerHeight) - second.y;
      const bar = second.bar.getBoundingClientRect();
      let delta = Infinity;
      for (const target of second.targets) {
        const need = revealAboveSaveBar(target.getBoundingClientRect(), bar, view, remaining);
        if (need > 0 && need < delta) delta = need;
      }
      if (delta < Infinity) window.scrollBy({ top: delta, behavior: 'instant' });
    });
  });
  return cancel;
}

/** A handler can leave a request for its next commit, or report an already settled commit. */
export function useSaveBarReveal<T>(resolve: (request: T) => RevealTarget | null) {
  const latest = useRef(resolve);
  const pending = useRef<{ request: T } | null>(null);
  const stop = useRef<(() => void) | null>(null);

  const schedule = useCallback((request: T) => {
    stop.current?.();
    stop.current = scheduleSaveBarReveal(() => latest.current(request));
  }, []);

  useLayoutEffect(() => {
    latest.current = resolve;
    const next = pending.current;
    if (next) {
      pending.current = null;
      schedule(next.request);
    }
  });

  useLayoutEffect(() => () => {
    pending.current = null;
    stop.current?.();
  }, []);

  return useCallback((request: T, settled = false) => {
    if (settled) schedule(request);
    else pending.current = { request };
  }, [schedule]);
}
