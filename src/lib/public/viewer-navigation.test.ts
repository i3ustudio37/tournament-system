/* eslint-disable no-restricted-syntax -- Assertions verify approved pixel breakpoints and measured CSS values. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installViewerNavigation } from '@/app/_viewer/ViewerNavigation';
import { viewerKeyboardOpen } from './viewer-keyboard';

class FakeElement extends EventTarget {
  hidden = false;
  inert = false;
  height = 80;
  width = 0;
  left = 0;
  clientWidth = 1905;
  editable = false;
  dataset: Record<string, string> = {};
  properties = new Map<string, string>();
  style = { scrollPaddingBottom: '12px', setProperty: (k: string, v: string) => this.properties.set(k, v), removeProperty: (k: string) => this.properties.delete(k) };
  board: FakeElement | null = null;
  closest() { return this.board; }
  matches() { return this.editable; }
  contains() { return false; }
  getBoundingClientRect() { return { height: this.hidden ? 0 : this.height, width: this.width, left: this.left, right: this.left + this.width }; }
}
function environment(hasViewport = true) {
  const viewport = Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, scale: 1 });
  const win = Object.assign(new EventTarget(), { innerWidth: 390, innerHeight: 844, visualViewport: hasViewport ? viewport : null });
  const page = new FakeElement(), input = new FakeElement(), board = new FakeElement(), nav = new FakeElement();
  input.editable = true; nav.board = board;
  const content = new FakeElement(); content.width = 1048; content.left = 600; board.board = content;
  const doc = Object.assign(new EventTarget(), { activeElement: page, documentElement: page });
  const disconnect = vi.fn();
  let onMeasure!: () => void;
  vi.stubGlobal('ResizeObserver', class { constructor(fn: () => void) { onMeasure = fn; } observe() {} disconnect = disconnect; });
  vi.stubGlobal('window', win); vi.stubGlobal('document', doc); vi.stubGlobal('HTMLElement', FakeElement);
  const cleanup = installViewerNavigation(nav as unknown as HTMLElement);
  return { viewport, win, doc, page, input, board, content, nav, cleanup, disconnect, measure: () => onMeasure() };
}
afterEach(() => vi.unstubAllGlobals());
describe('S6 viewport and navigation lifetime', () => {
  it('hides during a confirmed keyboard resize and restores navigation and clearance', () => {
    const e = environment();
    expect(e.board.properties.get('--viewer-tab-height')).toBe('80px');
    expect(e.page.style.scrollPaddingBottom).toBe('96px');
    e.doc.activeElement = e.input; e.viewport.height = 470; e.viewport.offsetTop = 180;
    e.viewport.dispatchEvent(new Event('resize'));
    expect(e.nav.hidden).toBe(true); expect(e.nav.inert).toBe(true);
    expect(e.board.dataset.viewerKeyboard).toBe('open');
    expect(e.page.style.scrollPaddingBottom).toBe('12px');
    e.viewport.height = 844; e.viewport.offsetTop = 0; e.viewport.dispatchEvent(new Event('resize'));
    expect(e.nav.hidden).toBe(false); expect(e.nav.inert).toBe(false);
    expect(e.page.style.scrollPaddingBottom).toBe('96px');
    e.nav.height = 110; e.measure();
    expect(e.board.properties.get('--viewer-tab-height')).toBe('110px');
    e.cleanup?.(); expect(e.disconnect).toHaveBeenCalledOnce();
    expect(e.page.style.scrollPaddingBottom).toBe('12px');
    expect(e.board.properties.has('--viewer-tab-height')).toBe(false);
    e.viewport.height = 400; e.viewport.dispatchEvent(new Event('resize'));
    expect(e.board.dataset.viewerKeyboard).toBeUndefined();
  });
  it('tracks the actual pane after collapse or resize, accounting for a desktop scrollbar', () => {
    const e = environment();
    expect(e.board.properties.get('--viewer-nav-left')).toBe('600px');
    expect(e.board.properties.get('--viewer-nav-right')).toBe('257px');
    e.content.left = 24; e.content.width = 976; e.page.clientWidth = 1024; e.measure();
    expect(e.board.properties.get('--viewer-nav-left')).toBe('24px');
    expect(e.board.properties.get('--viewer-nav-right')).toBe('24px');
    e.cleanup?.(); expect(e.board.properties.has('--viewer-nav-left')).toBe(false);
  });
  it('preserves the bar for hardware focus, toolbar motion, zoom, rotation and missing viewport', () => {
    const base = { width: 390, height: 844 };
    expect(viewerKeyboardOpen(true, base, { width: 390, height: 844, scale: 1, offsetTop: 0 })).toBe(false);
    expect(viewerKeyboardOpen(true, base, { width: 390, height: 744, scale: 1, offsetTop: 0 })).toBe(false);
    expect(viewerKeyboardOpen(true, base, { width: 195, height: 422, scale: 2, offsetTop: 0 })).toBe(false);
    expect(viewerKeyboardOpen(true, base, { width: 844, height: 390, scale: 1, offsetTop: 0 })).toBe(false);
    expect(viewerKeyboardOpen(false, base, { width: 390, height: 400, scale: 1, offsetTop: 0 })).toBe(false);
    const e = environment(false); e.doc.activeElement = e.input; e.win.innerHeight = 400; e.win.dispatchEvent(new Event('resize'));
    expect(e.nav.hidden).toBe(false); e.cleanup?.();
  });
  it('resets the orientation baseline and cancels queued focus work on unmount', async () => {
    const e = environment(); e.doc.activeElement = e.input;
    e.win.innerWidth = 844; e.win.innerHeight = 390; e.viewport.width = 844; e.viewport.height = 390;
    e.win.dispatchEvent(new Event('resize')); expect(e.nav.hidden).toBe(false);
    e.doc.dispatchEvent(new Event('focusin')); e.cleanup?.(); await Promise.resolve();
    expect(e.board.dataset.viewerKeyboard).toBeUndefined();
  });
});
