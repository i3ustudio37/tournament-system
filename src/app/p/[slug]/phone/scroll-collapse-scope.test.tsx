// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScrollCollapse } from './useScrollCollapse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  useScrollCollapse('schedule', false);
  return null;
}

describe('scroll collapse writes chrome variables', () => {
  let root: Root;
  let mount: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('40rem'), addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(performance.now()); return 1; });
    document.body.innerHTML = `
      <div data-phone-shell>
        <header data-phone-header></header>
        <main><div data-phone-division-row></div><div data-chrome-follow></div><p data-row></p></main>
        <div data-phone-dock></div>
      </div>`;
    mount = document.createElement('div');
    document.body.append(mount);
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 5000 });
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('only on the elements that read them, never on the shell (a shell-wide variable restyles the whole page each frame)', () => {
    root = createRoot(mount);
    act(() => root.render(createElement(Probe)));
    act(() => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 30 });
      window.dispatchEvent(new Event('scroll'));
    });

    const shell = document.querySelector<HTMLElement>('[data-phone-shell]')!;
    expect(shell.style.getPropertyValue('--chrome-offset')).toBe('');
    const offset = `${30}px`;
    for (const selector of ['[data-phone-header]', '[data-phone-division-row]', '[data-chrome-follow]', '[data-phone-dock]']) {
      expect(document.querySelector<HTMLElement>(selector)!.style.getPropertyValue('--chrome-offset'), selector).toBe(offset);
    }
    expect(document.querySelector<HTMLElement>('[data-row]')!.style.getPropertyValue('--chrome-offset')).toBe('');
  });
});
