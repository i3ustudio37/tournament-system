// @vitest-environment jsdom
import { act, createElement } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { scoreFeedback } from './score-feedback';
import type { BoardData } from './model';
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn() }));
vi.mock('@/lib/ui/server-clock', () => ({ observeServerTime: vi.fn(), getServerNow: () => null }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: vi.fn(), setCourtDisabled: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTab', () => ({ OpsTab: () => null }));
vi.mock('@/app/(board)/board/[id]/InfoTab', () => ({ InfoTab: () => null }));
vi.mock('@/app/(board)/board/[id]/Announcements', () => ({ Announcements: () => null }));
import { Board } from '@/app/(board)/board/[id]/Board';
let host: HTMLDivElement; let root: Root;
const base = boardFixture(16);
const live = base.matches.find((m) => m.boardStatus === 'lv')!;
const entry = scoreFeedback(live, 13, 7, fixtureNow, base.revision);
const saved = { ...base, matches: base.matches.map((m) => m.id === live.id ? entry.match : m) };
async function render(data: BoardData | null) {
  await act(async () => root.render(createElement(Board, { data, tournamentId: base.tournamentId, features: { announce: false, courtDisable: false }, previewOnly: true, initialUi: { feedback: [entry], freezeFeedback: true } })));
}
async function clickUndo() { await act(async () => (host.querySelector('[data-undo]') as HTMLButtonElement).click()); }
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.refresh.mockReset(); mocks.save.mockReset().mockResolvedValue({ error: null, savedAt: 1, reopenRevision: 91 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await render(saved);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
it.each(['wt', 'lv'] as const)('blocks a fresh %s conflict despite the clear old snapshot and displays the notice', async (boardStatus) => {
  await clickUndo(); expect(mocks.refresh).toHaveBeenCalledOnce(); expect(mocks.save).not.toHaveBeenCalled();
  expect((host.querySelector('[data-undo]') as HTMLButtonElement).disabled).toBe(true);
  await render({ ...saved, revision: base.revision + 2, matches: [...saved.matches, { ...live, id: 'new-match', boardStatus }] });
  expect(mocks.save).not.toHaveBeenCalled();
  expect(host.querySelector('[role=status]')?.textContent).toBe('場地已有其他場次，請用「更正」。');
  expect(host.querySelector('[data-feedback]')).toBeNull();
});
it('refreshes first, prevents double clicks, and dispatches once with the fresh revision', async () => {
  await clickUndo(); await clickUndo(); expect(mocks.save).not.toHaveBeenCalled();
  expect(host.querySelector('[data-undo]')?.textContent).toBe('復原中');
  expect(host.querySelector('[data-feedback]')?.getAttribute('aria-disabled')).toBe('true');
  await render({ ...saved, revision: 89 });
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.save.mock.calls[0][1].get('expectedRevision')).toBe('89');
});
it('handles failed reads through offline state without dispatch', async () => {
  await clickUndo(); await render(null);
  expect(mocks.save).not.toHaveBeenCalled(); expect(host.querySelector('[data-connection]')?.textContent).toContain('離線');
  expect(host.querySelector('[data-feedback]')).toBeNull();
});
it('accepts clicks before the deadline even when the data arrives after it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  try {
    await act(async () => vi.advanceTimersByTime(4000)); await clickUndo();
    await act(async () => vi.advanceTimersByTime(2000));
    expect(host.querySelector('[data-feedback] [data-undo]')?.textContent).toBe('復原中');
    await render({ ...saved, revision: 90 }); expect(mocks.save).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it('quietly replaces feedback when polling discovers a new court match first', async () => {
  await render({ ...saved, matches: [...saved.matches, { ...live, id: 'new-match', boardStatus: 'wt' }] });
  expect(host.querySelector('[data-feedback]')).toBeNull(); expect(host.querySelector('[role=status]')).toBeNull(); expect(mocks.save).not.toHaveBeenCalled();
});
it('times out an offline refresh that never returns a payload without dispatch', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  try {
    await clickUndo(); expect(mocks.refresh).toHaveBeenCalledOnce(); await act(async () => vi.advanceTimersByTime(5000));
    expect(mocks.save).not.toHaveBeenCalled(); expect(host.querySelector('[data-connection]')?.textContent).toContain('離線');
  } finally { vi.useRealTimers(); }
});

it('preselects the successful undo score when the reopened court panel opens', async () => {
  await clickUndo();
  await render({ ...saved, revision: 90 });
  const court = host.querySelector(`[data-court="${live.court}"]`)!;
  expect(court.getAttribute('data-state')).toBe('lv');
  expect(court.hasAttribute('data-feedback')).toBe(false);
  await render({ ...saved, revision: 90 });
  expect(court.getAttribute('data-state')).toBe('lv');
  await render({ ...base, revision: 91, matches: base.matches.map((match) => match.id === live.id ? { ...live, scoreA: 13, scoreB: 7 } : match) });
  await act(async () => (host.querySelector(`[data-court="${live.court}"]`) as HTMLButtonElement).click());
  expect([...document.querySelectorAll('[role=group]')].map((group) => [...group.querySelectorAll('[aria-pressed=true]')].map((key) => key.textContent))).toEqual([['13'], ['7']]);
});

it('provides both direct navigation links in the event menu', () => {
  const trigger = host.querySelector('button[popoverTarget="board-entrances"]');
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(trigger?.getAttribute('aria-controls')).toBe('board-entrances');
  expect(host.querySelector('h1')?.textContent).toBe(base.name);
  expect(host.querySelector('h1 button')).toBeNull();
  const links = [...host.querySelectorAll<HTMLAnchorElement>('#board-entrances a')];
  expect(links.map(link => link.textContent)).toEqual(['回到賽事設定', '回賽事列表']);
  expect(links.map(link => link.getAttribute('href'))).toEqual([`/t/${base.tournamentId}`, '/']);
  expect(host.textContent).not.toContain('比分還沒儲存');
});

it('clears the pending green card and restores the authoritative court on a failed write', async () => {
  mocks.save.mockResolvedValueOnce({ error: '儲存未完成。', savedAt: null });
  await clickUndo();
  await render({ ...saved, revision: 90 });
  expect(host.querySelector('[data-feedback]')).toBeNull();
  expect(host.querySelector('[role=status]')?.textContent).toBe('儲存未完成。');
});

it('clears a timed-out write and ignores its late response', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  let finish!: (value: unknown) => void;
  mocks.save.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  try {
    await clickUndo();
    await render({ ...saved, revision: 90 });
    await act(async () => vi.advanceTimersByTime(5000));
    expect(host.querySelector('[data-feedback]')).toBeNull();
    expect(host.querySelector('[data-connection]')?.textContent).toContain('離線');
    await act(async () => finish({ error: null, savedAt: 1, reopenRevision: 91 }));
    expect(host.querySelector(`[data-court="${live.court}"]`)?.getAttribute('data-state')).toBe('gy');
  } finally { vi.useRealTimers(); }
});

it('clears a write waiting for a response when the browser goes offline', async () => {
  mocks.save.mockImplementationOnce(() => new Promise(() => {}));
  await clickUndo();
  await render({ ...saved, revision: 90 });
  expect(host.querySelector('[data-undo]')?.textContent).toBe('復原中');
  await act(async () => window.dispatchEvent(new Event('offline')));
  expect(host.querySelector('[data-feedback]')).toBeNull();
  expect(host.querySelector('[data-connection]')?.textContent).toContain('離線');
});

it('renders board notices using the shared light Toast pill without an inline undo button', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ revision: saved.revision }) })));
  try {
    await act(async () => window.dispatchEvent(new Event('offline')));
    await act(async () => window.dispatchEvent(new Event('online')));
    const status = host.querySelector<HTMLElement>('[role=status]')!;
    expect(status).not.toBeNull();
    expect(status.textContent).toBe('已重新連線');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.querySelector('button')).toBeNull();
    expect(status.style.display).toBe('inline-flex');
    expect(status.style.alignItems).toBe('center');
    expect(status.style.borderRadius).toBe('var(--radius-pill)');
    expect(status.style.boxShadow).toBe('var(--shadow-surface-md)');
    expect(status.style.padding).toBe(`${10}px ${16}px`);
    expect(status.querySelector('span')?.textContent).toBe('已重新連線');

    await act(async () => {
      status.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[role=status]')?.textContent).toBe('已重新連線');

    const css = readFileSync('src/app/(board)/board/[id]/board.module.css', 'utf8');
    const toastRule = css.match(/\.toast\s*\{[^}]*\}/)?.[0] ?? '';
    expect(toastRule).toContain('bottom: var(--space-6)');
    expect(toastRule).toContain('z-index: 100');
    expect(toastRule).not.toContain('background:');
    expect(toastRule).not.toContain('border-radius:');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('auto-dismisses blocked undo notices after 5s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ revision: saved.revision }) })));
  try {
    mocks.save.mockResolvedValueOnce({ error: 'raw', code: 'blocked_dependency', savedAt: null });
    await clickUndo();
    await render({ ...saved, revision: 90 });
    expect(host.querySelector('[role=status]')?.textContent).toBe('後續場次已開始，無法復原，請用「更正」。');

    await act(async () => vi.advanceTimersByTime(4999));
    expect(host.querySelector('[role=status]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(1));
    expect(host.querySelector('[role=status]')).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('replaces the active notice and resets the 5s auto-dismiss timer when a second notice arrives', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ revision: saved.revision }) })));
  try {
    await clickUndo();
    await render({ ...saved, revision: base.revision + 2, matches: [...saved.matches, { ...live, id: 'new-match', boardStatus: 'wt' }] });
    expect(host.querySelector('[role=status]')?.textContent).toBe('場地已有其他場次，請用「更正」。');

    await act(async () => vi.advanceTimersByTime(3000));
    await act(async () => window.dispatchEvent(new Event('offline')));
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(host.querySelectorAll('[role=status]')).toHaveLength(1);
    expect(host.querySelector('[role=status]')?.textContent).toBe('已重新連線');

    await act(async () => vi.advanceTimersByTime(3000));
    expect(host.querySelector('[role=status]')?.textContent).toBe('已重新連線');
    await act(async () => vi.advanceTimersByTime(2000));
    expect(host.querySelector('[role=status]')).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
