// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('server-only', () => ({}));
import { CallMode } from '@/app/(board)/board/[id]/CallMode';
import { ProductDialog } from '@/components/ProductDialog';
import dialogStyles from '@/components/ProductDialog.module.css';
import styles from '@/app/(board)/board/[id]/board.module.css';
import { boardFixture } from '@/app/style-check/board/fixture';
import { emptyCallMode, sortedCallEntries, type CallModeState } from './call-mode';
const data = boardFixture(16);
const matches = data.matches.filter((match) => match.boardStatus === 'no').slice(0, 2);
const entries = matches.map((match) => ({ matchId: match.id, courtNo: match.court, originalCourtNo: match.court, kind: 'call' as const }));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
async function render(state: CallModeState) {
  await act(async () => root.render(createElement(CallMode, { data, groupOrder: data.matches, state, dispatch: vi.fn(), day: data.days[0], pending: false, offline: false, error: null, submit: vi.fn() })));
}
it('skips initial rows, animates additions once, keeps keyed rows on sort and court edits, removes immediately', async () => {
  const initial = { ...emptyCallMode, active: true, entries: entries.slice(0, 1) };
  await render(initial); expect(host.querySelector(`.${styles.callRowEntering}`)).toBeNull();
  const added = { ...initial, entries };
  await render(added);
  const row = host.querySelector(`[data-call-entry="${entries[1].matchId}"]`)!;
  const slot = row.parentElement!.parentElement!;
  expect(slot.classList.contains(styles.callRowEntering)).toBe(true);
  const button = [...host.querySelectorAll('button')].find((button) => button.textContent === '場次')!;
  await act(async () => button.click());
  expect(localStorage.getItem('board.callSort')).toBe('match');
  expect(host.querySelector(`[data-call-entry="${entries[1].matchId}"]`)).toBe(row);
  await render({ ...added, entries: entries.map((entry) => ({ ...entry, courtNo: 12 })) });
  expect(host.querySelector(`[data-call-entry="${entries[1].matchId}"]`)).toBe(row);
  const ended = new Event('animationend', { bubbles: true });
  Object.defineProperty(ended, 'animationName', { value: 'callRowHighlight' });
  await act(async () => slot.dispatchEvent(ended));
  expect(host.querySelector(`.${styles.callRowEntering}`)).toBeNull();
  await render(initial); expect(host.querySelector(`[data-call-entry="${entries[1].matchId}"]`)).toBeNull();
});
it('reads the device preference after mount', async () => {
  localStorage.setItem('board.callSort', 'group');
  const read = vi.spyOn(Storage.prototype, 'getItem');
  const state = { ...emptyCallMode, active: true, entries };
  await render(state);
  expect(read).toHaveBeenCalledWith('board.callSort');
  expect([...host.querySelectorAll('[data-call-entry]')].map((row) => row.getAttribute('data-call-entry'))).toEqual(sortedCallEntries(state, 'group', data.matches).map((entry) => entry.matchId));
});
it('preserves default ProductDialog DOM and styling when animateWidth is omitted', () => {
  const props = { open: true, title: '面板', width: 600, children: '內容' };
  const normalize = (html: string) => html.replace(/_R_[^" ]*/g, 'ID');
  const original = renderToStaticMarkup(createElement(ProductDialog, props));
  expect(normalize(renderToStaticMarkup(createElement(ProductDialog, { ...props, animateWidth: false })))).toBe(normalize(original));
  expect(original).not.toContain(dialogStyles.animateWidth);
  host.innerHTML = original;
  expect(host.querySelector<HTMLElement>('[role="dialog"]')!.style.maxWidth).toBe(`${props.width}${'px'}`);
  host.innerHTML = '';
  expect(renderToStaticMarkup(createElement(ProductDialog, { ...props, animateWidth: true }))).toContain(dialogStyles.animateWidth);
});

it.each([false, true])('fades only opacity when enabled and the panel width changes (reduce=%s)', async (reduce) => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  vi.stubGlobal('matchMedia', () => ({ matches: reduce }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  try {
    const renderDialog = async (width: number, animateWidth: boolean) => {
      await act(async () => root.render(createElement(ProductDialog, { open: true, title: '面板', width, animateWidth }, '內容')));
    };
    await renderDialog(600, false); await renderDialog(784, false);
    expect(animate).not.toHaveBeenCalled();
    await renderDialog(784, true);
    expect(animate).not.toHaveBeenCalled();
    await renderDialog(600, true);
    expect(animate).toHaveBeenCalledExactlyOnceWith([{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ duration: 120 }));
  } finally {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    vi.unstubAllGlobals();
  }
});
