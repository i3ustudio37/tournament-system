// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revealAboveSaveBar, scheduleSaveBarReveal, useSaveBarReveal } from './reveal-above-save-bar';

function rect(top: number, bottom: number, left = 0, right = 200) {
  return { top, bottom, left, right };
}

describe('revealAboveSaveBar', () => {
  const view = { top: 0, bottom: 800 };
  const bar = rect(720, 800);

  it.each([
    ['one-pixel tolerance', rect(700, 721), bar, 300, 0],
    ['visible', rect(700, 720), bar, 300, 0],
    ['occluded', rect(700, 750), bar, 300, 30],
    ['above viewport', rect(-40, 0), bar, 300, 0],
    ['taller than available space', rect(20, 780), bar, 300, 20],
    ['remaining scroll', rect(700, 750), bar, 10, 10],
    ['at scroll bottom', rect(700, 750), bar, 0, 0],
    ['without a save bar', rect(700, 850), null, 300, 0],
    ['horizontal edges only touch', rect(700, 750, 200, 300), bar, 300, 0],
    ['below viewport with lower bar', rect(790, 830), rect(840, 900), 300, 30],
  ] as const)('%s', (_label, target, saveBar, remaining, delta) => {
    expect(revealAboveSaveBar(target, saveBar, view, remaining)).toBe(delta);
  });

  it('uses the visible viewport top to cap the correction', () => {
    expect(revealAboveSaveBar(rect(50, 790), bar, { top: 45, bottom: 800 }, 300)).toBe(5);
  });
});

describe('save bar reveal scheduling', () => {
  let workspace: HTMLDivElement;
  let target: HTMLElement;
  let measure: ReturnType<typeof vi.fn<() => DOMRect>>;
  let scroll: ReturnType<typeof vi.spyOn>;
  let cancel: (() => void) | undefined;
  let scrollY: number;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    workspace = document.createElement('div');
    workspace.dataset.f6Workspace = '';
    workspace.innerHTML = '<button>Restore focus</button><p>Target</p><div data-f6-save-bar></div>';
    document.body.append(workspace);
    target = workspace.querySelector('p')!;
    measure = vi.fn<() => DOMRect>().mockReturnValue(rect(700, 750) as DOMRect);
    target.getBoundingClientRect = measure;
    workspace.querySelector<HTMLElement>('[data-f6-save-bar]')!.getBoundingClientRect = () => rect(720, 800) as DOMRect;
    scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    scrollY = 0;
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1500);
  });

  afterEach(() => {
    cancel?.();
    cancel = undefined;
    workspace.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const frame = () => vi.advanceTimersToNextFrame();
  const frames = () => { frame(); frame(); frame(); };
  const request = () => scheduleSaveBarReveal(() => ({ workspace, targets: [target] }));

  it('samples after focus restoration and corrects the viewport once without moving focus', () => {
    cancel = request();
    const trigger = workspace.querySelector('button')!;
    trigger.focus();
    scrollY = 12;
    frame();
    expect(measure).not.toHaveBeenCalled();
    frames();
    expect(measure).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 30, behavior: 'instant' });
    expect(document.activeElement).toBe(trigger);
  });

  it('uses the smallest positive correction and measures equal candidates in DOM order', () => {
    const first = document.createElement('p');
    const second = document.createElement('p');
    target.before(first, second);
    const order: HTMLElement[] = [];
    for (const row of [first, second]) {
      row.getBoundingClientRect = () => {
        order.push(row);
        return rect(700, 740) as DOMRect;
      };
    }
    cancel = scheduleSaveBarReveal(() => ({ workspace, targets: [first, second, target] }));
    frames();
    expect(order).toEqual([first, second]);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 20, behavior: 'instant' });
  });

  it.each(['wheel', 'touchmove', 'PageDown', 'scroll position', 'focus', 'inert', 'cancel'])(
    'cancels permanently on %s', (reason) => {
      cancel = request();
      frame();
      if (reason === 'PageDown') window.dispatchEvent(new KeyboardEvent('keydown', { key: reason }));
      else if (reason === 'scroll position') scrollY = 10;
      else if (reason === 'focus') workspace.querySelector('button')!.focus();
      else if (reason === 'inert') workspace.setAttribute('inert', '');
      else if (reason === 'cancel') cancel();
      else window.dispatchEvent(new Event(reason));
      frames();
      expect(measure).not.toHaveBeenCalled();
      expect(scroll).not.toHaveBeenCalled();
    },
  );

  it('cancels when the component unmounts before either frame', () => {
    const root = createRoot(workspace.appendChild(document.createElement('div')));
    let requestAfterCommit!: () => void;
    function Probe({ commit }: { commit: number }) {
      const requestReveal = useSaveBarReveal(() => ({ workspace, targets: [target] }));
      requestAfterCommit = () => requestReveal(commit);
      return null;
    }
    act(() => root.render(createElement(Probe, { commit: 0 })));
    act(() => {
      requestAfterCommit();
      root.render(createElement(Probe, { commit: 1 }));
    });
    act(() => root.unmount());
    frames();
    expect(measure).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
  });
});
