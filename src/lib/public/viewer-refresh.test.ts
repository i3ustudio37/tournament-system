import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPullRefresh } from '@/lib/ui/pull-refresh';
class Target extends EventTarget {
  inScope = true;
  exclude = false;
  closest(selector: string) { return (selector === '[data-viewer-content]' ? this.inScope : this.exclude) ? this : null; }
}
function setup(scope: string | false | undefined = '[data-viewer-content]') {
  const doc = new EventTarget(), win = { scrollY: 0 }, target = new Target();
  vi.stubGlobal('document', doc); vi.stubGlobal('window', win); vi.stubGlobal('Element', Target);
  const refresh = vi.fn(), pull = vi.fn();
  const cleanup = installPullRefresh(scope, pull, refresh);
  const touch = (type: string, x = 0, y = 0, count = 1) => {
    const event = new Event(type);
    Object.defineProperty(event, 'target', { value: target });
    Object.defineProperty(event, 'touches', { value: Array.from({ length: count }, () => ({ clientX: x, clientY: y })) });
    doc.dispatchEvent(event);
  };
  return { target, win, refresh, pull, cleanup, touch };
}
afterEach(() => vi.unstubAllGlobals());
describe('S2/S6 scoped pull refresh', () => {
  it('refreshes a content pull once, and removes listeners', () => {
    const e = setup(); e.touch('touchstart'); e.touch('touchmove', 0, 160); e.touch('touchend');
    expect(e.refresh).toHaveBeenCalledOnce(); e.cleanup?.();
    e.touch('touchstart'); e.touch('touchmove', 0, 160); e.touch('touchend');
    expect(e.refresh).toHaveBeenCalledOnce();
  });
  it.each(['excluded', 'outside', 'scrolling', 'horizontal', 'multiple', 'cancel', 'button-only'])('rejects %s gestures', (kind) => {
    const e = setup(kind === 'button-only' ? false : '[data-viewer-content]');
    if (kind === 'excluded') e.target.exclude = true;
    if (kind === 'outside') e.target.inScope = false;
    if (kind === 'scrolling') e.win.scrollY = 30;
    e.touch('touchstart');
    e.touch('touchmove', kind === 'horizontal' ? 200 : 0, 160, kind === 'multiple' ? 2 : 1);
    e.touch(kind === 'cancel' ? 'touchcancel' : 'touchend');
    expect(e.refresh).not.toHaveBeenCalled(); e.cleanup?.();
  });
  it('preserves default unscoped controls for other routes', () => {
    const e = setup(undefined); e.target.inScope = false;
    // Explicit undefined would take the setup default, so install the legacy listener separately.
    e.cleanup?.(); const cleanup = installPullRefresh(undefined, e.pull, e.refresh);
    e.touch('touchstart'); e.touch('touchmove', 0, 160); e.touch('touchend');
    expect(e.refresh).toHaveBeenCalledOnce(); cleanup?.();
  });
});
