// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { completeSheetClose } from '../test-helpers';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { roundRobinFullLayout } from './RoundRobinTable';
import { all, board, full, harness, press, pressText, q, roundRobin } from './test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => '/p/2026-open-k3m9px' }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

function viewport(initial = { width: 390, height: 844, areaWidth: 374, areaHeight: 775 }) {
  let size = initial;
  const listeners = new Set<() => void>();
  vi.spyOn(window, 'innerWidth', 'get').mockImplementation(() => size.width);
  vi.spyOn(window, 'innerHeight', 'get').mockImplementation(() => size.height);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-full-area') ? size.areaWidth : size.width - 32; });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-full-area') ? size.areaHeight : 400; });
  vi.stubGlobal('matchMedia', (query: string) => ({ get matches() { return query === '(min-width: 40rem)' ? size.width >= 640 : query.includes('40rem') || query.includes('39.999rem') ? size.width < 640 : false; },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener), removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener) }));
  return (next: typeof initial) => act(async () => { size = next; listeners.forEach((listener) => listener()); window.dispatchEvent(new Event('resize')); });
}
async function open(count = 12) {
  await h.mount(board(roundRobin([count])));
  const trigger = all('button').find((button) => button.textContent === '全螢幕')!;
  trigger.focus();
  await press(trigger);
  return trigger;
}

describe('fullscreen round-robin table layout', () => {
  it.each([[374, 775, 6], [374, 775, 12], [344, 671, 12]])('fits %s by %s with %s teams in portrait at no more than 56 per row', (width, height, count) => {
    const layout = roundRobinFullLayout(width, height, count);
    expect(layout.rowHeight).toBeLessThanOrEqual(56);
    expect(layout.nameWidth).toBe(96);
    expect(layout.headerHeight).toBe(28);
    expect(layout.tableWidth).toBeLessThanOrEqual(height);
    expect(layout.tableHeight).toBeLessThanOrEqual(width);
    expect(layout.nameWidth + count * layout.cellWidth).toBe(layout.tableWidth);
    expect(layout.headerHeight + count * layout.rowHeight).toBe(layout.tableHeight);
    expect(layout.scroll).toBe(false);
  });

  it('caps six-team rows at 56 and permits scrolling only when the App minimum sizes no longer fit', () => {
    expect(roundRobinFullLayout(374, 700, 6).rowHeight).toBe(56);
    expect(roundRobinFullLayout(359, 542, 20).scroll).toBe(true);
    const landscape = roundRobinFullLayout(828, 321, 12, false);
    expect(landscape.tableWidth).toBe(828);
    expect(landscape.tableHeight).toBe(321);
    expect(landscape.scroll).toBe(false);
  });

  it('rotates only the table in portrait and keeps the header and close button upright', async () => {
    viewport();
    await open();
    const frame = q('[data-full-rotated]', full()!)!;
    expect(frame.style.transform).toBe('rotate(90deg)');
    expect(Number.parseFloat(frame.style.width)).toBe(775);
    expect(Number.parseFloat(frame.style.height)).toBe(374);
    expect(Number.parseFloat(frame.style.left)).toBe(374);
    expect(frame.contains(q('h2', full()!))).toBe(false);
    expect(all('button', frame).some((button) => button.textContent === '關閉')).toBe(false);
    expect(q('[data-full-scroll]', full()!)).toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('keeps an opened mobile panel mounted across 40rem, unrotates in landscape and closes to the current wide page', async () => {
    const resize = viewport();
    await open();
    const original = full();
    await resize({ width: 844, height: 390, areaWidth: 828, areaHeight: 321 });
    expect(full()).toBe(original);
    expect(q('[data-full-rotated]')).toBeNull();
    const table = q('[data-fit]', full()!)!;
    expect(Number.parseFloat(table.style.width)).toBe(828);
    expect(Number.parseFloat(table.style.height)).toBe(321);
    expect(q('[data-rr-groups]')).not.toBeNull();
    await pressText('關閉', full()!);
    expect(full()).toBeNull();
    expect(document.body.style.overflow).toBe('');
    expect(q('[data-rr-groups]')).not.toBeNull();
  });

  it('restores focus after rotating back and Esc returns to the original page position', async () => {
    const resize = viewport();
    await open(6);
    await resize({ width: 844, height: 390, areaWidth: 828, areaHeight: 321 });
    await resize({ width: 390, height: 844, areaWidth: 374, areaHeight: 775 });
    expect(q('[data-full-rotated]')).not.toBeNull();
    const current = all('button', q('[data-rr-pages]')!).find((button) => button.textContent === '全螢幕')!;
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(90);
    await act(async () => { full()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await completeSheetClose();
    expect(full()).toBeNull();
    expect(document.activeElement).toBe(current);
    expect(scroll).toHaveBeenCalledWith({ left: 0, top: 0, behavior: 'instant' });
    expect(document.body.style.overflow).toBe('');
  });

  it('keeps the diagram mode and its fullscreen picture upright as the final App does', async () => {
    viewport();
    await open(4);
    expect(q('[data-full-rotated]')).toBeNull();
    expect(q('[data-fit]')).toBeNull();
    expect(q('svg', full()!)).not.toBeNull();
    expect(q('[data-rr-diagram]')).toBeNull();
  });

  it('uses one grid for the name and first data column and 0.5 token lines without sticky overlap', async () => {
    viewport();
    await open();
    const table = q('[data-fit]', full()!)!;
    const row = q('[role="row"] + [role="row"]', table)!;
    expect(row.children[0].getAttribute('role')).toBe('rowheader');
    expect(row.children[1].getAttribute('role')).toBe('cell');
    expect(Number.parseFloat(table.style.getPropertyValue('--rr-name-width'))).toBe(96);
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/bracket/bracket.module.css'), 'utf8');
    expect(css).toMatch(/\.table\[data-fit\] \.corner, \.table\[data-fit\] \.nameCell\s*\{ position: relative; flex: 0 0 var\(--rr-name-width\)/);
    expect(css).toMatch(/\.table\[data-fit\] \.cell::before\s*\{[^}]*height: var\(--capsule-hairline\)/);
    expect(css).toMatch(/\.table\[data-fit\] \.cell::after\s*\{[^}]*width: var\(--capsule-hairline\)/);
  });
});
