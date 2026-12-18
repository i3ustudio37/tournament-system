export const PULL_THRESHOLD = 72;
const PULL_RESISTANCE = 0.5;
const EXCLUDED = '[data-refresh-exclude], [data-region-scroll], [data-tab-bar], .data-table, .bracket-scroll, table, input, textarea, select, button, a, [role="dialog"]';

/** Scoped viewer pulls; undefined preserves the existing controls on other pages. */
export function installPullRefresh(scope: string | false | undefined, onPull: (value: number) => void, refresh: () => void) {
  if (scope === false) return;
  let startY: number | null = null;
  let startX = 0;
  let distance = 0;
  const cancel = () => { startY = null; distance = 0; onPull(0); };
  const start = (event: TouchEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const allowed = scope === undefined || (target?.closest(scope) && !target.closest(EXCLUDED));
    distance = 0;
    startX = event.touches[0]?.clientX ?? 0;
    startY = allowed && window.scrollY <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null;
  };
  const move = (event: TouchEvent) => {
    if (startY === null) return;
    if (event.touches.length !== 1) { cancel(); return; }
    const delta = event.touches[0].clientY - startY;
    if (Math.abs(event.touches[0].clientX - startX) > Math.abs(delta) || delta <= 0 || window.scrollY > 0) { cancel(); return; }
    distance = Math.min(delta * PULL_RESISTANCE, PULL_THRESHOLD * 1.5);
    onPull(distance);
  };
  const end = () => { if (startY !== null && distance >= PULL_THRESHOLD) refresh(); cancel(); };
  document.addEventListener('touchstart', start, { passive: true });
  document.addEventListener('touchmove', move, { passive: true });
  document.addEventListener('touchend', end);
  document.addEventListener('touchcancel', cancel);
  return () => {
    document.removeEventListener('touchstart', start);
    document.removeEventListener('touchmove', move);
    document.removeEventListener('touchend', end);
    document.removeEventListener('touchcancel', cancel);
  };
}
